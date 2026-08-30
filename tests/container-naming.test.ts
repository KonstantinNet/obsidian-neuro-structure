/**
 * Имя файла-узла внутри папки.
 *
 * Ради графа Obsidian узел называется по своей папке (`Глава A/Глава A.md`):
 * иначе в графе, поиске и переключателе все контейнеры выглядят как `_index`.
 * Плата — связанность: имя папки и имя файла обязаны совпадать, и за этим
 * следит `syncContainerName`.
 */
import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost } from '../src/model/index-store';
import { MutationLock } from '../src/guard/mutation-lock';
import { DEFAULT_SETTINGS, type NsSettings } from '../src/settings';
import { MetaRegistry } from '../src/model/meta-registry';
import type { OpsContext } from '../src/ops/context';
import { createChild, createRoot } from '../src/ops/create';
import { moveNode } from '../src/ops/move';
import { applyOrder } from '../src/ops/reorder';
import { syncAllContainerNames, syncContainerName } from '../src/ops/container-name';
import { containerCandidates, nodeScopeFolder } from '../src/util/paths';
import { FakeApp } from './stubs/fake-app';
import { TFolder } from './stubs/obsidian';
import { config, FakeVault, space } from './fixtures';

function harness(naming: 'folder' | 'fixed' = 'folder') {
  const app = new FakeApp();
  const settings: NsSettings = { ...structuredClone(DEFAULT_SETTINGS), indexNaming: naming };
  const meta = new MetaRegistry();
  const host: IndexHost = {
    listAll: () => app.vault.getAllLoadedFiles().map((f) => ({ path: f.path, isFolder: f instanceof TFolder })),
    frontmatter: (path) => {
      const file = app.vault.getFileByPath(path);
      return file ? (app.metadataCache.getFileCache(file)?.frontmatter ?? null) : null;
    },
    canvasMeta: (path) => meta.get(path),
    folderMeta: (path) => meta.get(path),
  };
  const index = new HierarchyIndex(host, config([space('K')], { indexNaming: naming }));
  index.rebuild();
  const ctx: OpsContext = {
    app: app as unknown as App,
    index,
    lock: new MutationLock(),
    settings,
    meta,
    persist: async () => undefined,
  };
  return { app, index, ctx, settings };
}

describe('nodeScopeFolder признаёт оба имени', () => {
  it('файл, названный по папке, — контейнер', () => {
    expect(nodeScopeFolder('A/B/B.md')).toBe('A/B');
  });

  it('_index.md — тоже контейнер', () => {
    expect(nodeScopeFolder('A/B/_index.md')).toBe('A/B');
  });

  it('обычный лист контейнером не считается', () => {
    expect(nodeScopeFolder('A/B/тема.md')).toBe(null);
  });

  it('канвас с именем папки контейнером не делает: контейнер всегда markdown', () => {
    expect(nodeScopeFolder('A/B/B.canvas')).toBe(null);
  });

  it('кандидаты идут в порядке выбранного соглашения', () => {
    expect(containerCandidates('A/B', 'folder', '_index.md')).toEqual(['A/B/B.md', 'A/B/_index.md']);
    expect(containerCandidates('A/B', 'fixed', '_index.md')).toEqual(['A/B/_index.md', 'A/B/B.md']);
  });
});

describe('индекс понимает оба соглашения', () => {
  it('узел с файлом по имени папки', () => {
    const vault = new FakeVault().file('K/Книга/Книга.md', { 'ns-uid': 'B' });
    const index = new HierarchyIndex(vault, config([space('K')], { indexNaming: 'folder' }));
    index.rebuild();
    expect(index.roots().map((n) => n.title)).toEqual(['Книга']);
    expect(index.roots()[0].folderPath).toBe('K/Книга');
  });

  it('старый `_index.md` продолжает работать и в режиме «по папке»', () => {
    const vault = new FakeVault().file('K/Книга/_index.md', { 'ns-uid': 'B' });
    const index = new HierarchyIndex(vault, config([space('K')], { indexNaming: 'folder' }));
    index.rebuild();
    expect(index.roots().map((n) => n.title)).toEqual(['Книга']);
  });

  it('файл-контейнер не попадает в собственные дети', () => {
    const vault = new FakeVault()
      .file('K/Книга/Книга.md', { 'ns-uid': 'B' })
      .file('K/Книга/Глава.md', { 'ns-uid': 'CH' });
    const index = new HierarchyIndex(vault, config([space('K')], { indexNaming: 'folder' }));
    index.rebuild();
    expect(index.children('B').map((n) => n.title)).toEqual(['Глава']);
  });

  it('оба имени сразу: побеждает выбранное соглашение', () => {
    const vault = new FakeVault()
      .file('K/Книга/Книга.md', { 'ns-uid': 'BY_FOLDER' })
      .file('K/Книга/_index.md', { 'ns-uid': 'FIXED' });
    const byFolder = new HierarchyIndex(vault, config([space('K')], { indexNaming: 'folder' }));
    byFolder.rebuild();
    expect(byFolder.roots()[0].uid).toBe('BY_FOLDER');

    const fixed = new HierarchyIndex(vault, config([space('K')], { indexNaming: 'fixed' }));
    fixed.rebuild();
    expect(fixed.roots()[0].uid).toBe('FIXED');
  });
});

describe('создание в режиме «по имени папки»', () => {
  it('корень получает файл по имени папки, а не _index', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    expect(book.path).toBe('K/10 Книга/10 Книга.md');
    expect(h.app.exists('K/10 Книга/_index.md')).toBe(false);
  });

  it('промоут листа даёт то же соглашение', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'note', title: 'Тема' });
    expect(h.index.get(chapter.uid)!.path).toBe('K/10 Книга/10 Глава/10 Глава.md');
  });
});

describe('имя файла едет за папкой', () => {
  it('перемещение переименовывает и файл внутри', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const a = await createChild(h.ctx, book, { kind: 'note', title: 'Глава A' });
    await createChild(h.ctx, h.index.get(a.uid)!, { kind: 'note', title: 'Тема' });
    const b = await createChild(h.ctx, h.index.get(book.uid)!, { kind: 'note', title: 'Глава B' });

    await moveNode(h.ctx, h.index.get(a.uid)!, h.index.get(b.uid)!);

    const moved = h.index.get(a.uid)!;
    // Папка получила новый номер — файл внутри повторил её имя.
    expect(moved.folderPath).toBe('K/10 Книга/20 Глава B/10 Глава A');
    expect(moved.path).toBe('K/10 Книга/20 Глава B/10 Глава A/10 Глава A.md');
    expect(h.index.byFilePath(moved.path)).not.toBe(null);
  });

  it('перенумерация тоже тянет за собой имя файла', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const a = await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });
    await createChild(h.ctx, h.index.get(a.uid)!, { kind: 'note', title: 'Тема' });
    const b = await createChild(h.ctx, h.index.get(book.uid)!, { kind: 'note', title: 'Вторая' });

    await applyOrder(h.ctx, h.index.get(book.uid)!, [b.uid, a.uid]);

    const first = h.index.get(a.uid)!;
    expect(first.folderPath).toBe('K/10 Книга/20 Первая');
    expect(first.path).toBe('K/10 Книга/20 Первая/20 Первая.md');
  });

  it('чужой файл с нужным именем не затирается', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'note', title: 'Тема' });

    const folder = h.index.get(chapter.uid)!.folderPath!;
    h.app.seed(folder + '/_index.md', 'старый файл');
    // Пытаемся привести к `_index.md`, но место занято — оставляем как есть.
    h.settings.indexNaming = 'fixed';
    h.index.setConfig({ ...h.index.getConfig(), indexNaming: 'fixed' });
    h.index.rebuild();
    const before = h.app.files.get(folder + '/_index.md');
    await syncContainerName(h.ctx, folder);
    expect(h.app.files.get(folder + '/_index.md')).toBe(before);
  });
});

describe('миграция всего vault', () => {
  it('переводит `_index.md` в имена папок', async () => {
    const h = harness('fixed');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'note', title: 'Тема' });
    expect(h.app.exists('K/10 Книга/_index.md')).toBe(true);

    h.settings.indexNaming = 'folder';
    h.index.setConfig({ ...h.index.getConfig(), indexNaming: 'folder' });
    h.index.rebuild();
    const { renamed } = await syncAllContainerNames(h.ctx);

    expect(renamed).toBe(2); // книга и глава
    expect(h.app.exists('K/10 Книга/10 Книга.md')).toBe(true);
    expect(h.app.exists('K/10 Книга/_index.md')).toBe(false);
    expect(h.index.snapshot().nodes.flatMap((n) => n.violations)).toEqual([]);
  });

  it('и обратно, без потери узлов', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'note', title: 'Тема' });
    const uids = h.index.snapshot().nodes.map((n) => n.uid).sort();

    h.settings.indexNaming = 'fixed';
    h.index.setConfig({ ...h.index.getConfig(), indexNaming: 'fixed' });
    h.index.rebuild();
    await syncAllContainerNames(h.ctx);

    expect(h.app.exists('K/10 Книга/_index.md')).toBe(true);
    expect(h.index.snapshot().nodes.map((n) => n.uid).sort()).toEqual(uids);
  });

  it('повторный прогон ничего не меняет', async () => {
    const h = harness('folder');
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    expect((await syncAllContainerNames(h.ctx)).renamed).toBe(0);
  });
});
