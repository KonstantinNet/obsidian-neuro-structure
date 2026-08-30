/**
 * §1, не-цель: «обычные папки с файлами живут внутри иерархии, не будучи её частью».
 *
 * Значит внутри такой папки должен работать обычный Obsidian: файлы без `ns-*`,
 * без порядка, без промоутов и без проверки схемы. Строгий и свободный режимы
 * сосуществуют, и граница между ними — ровно наличие `_index.md` (ADR-8).
 */
import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost } from '../src/model/index-store';
import { MutationLock } from '../src/guard/mutation-lock';
import { DEFAULT_SETTINGS, type NsSettings } from '../src/settings';
import { MetaRegistry } from '../src/model/meta-registry';
import type { OpsContext } from '../src/ops/context';
import { createPlainFile, createRoot, createStorageFolder } from '../src/ops/create';
import { patchFile } from '../src/ops/meta';
import { FakeApp, splitFrontmatter } from './stubs/fake-app';
import { TFolder } from './stubs/obsidian';
import { config, space } from './fixtures';

function harness() {
  const app = new FakeApp();
  // Эти наборы проверяют механику операций, поэтому имя файла-узла берём
  // фиксированное — пути в проверках так читаются короче. Соглашение «по имени
  // папки» покрыто отдельно, в tests/container-naming.test.ts.
  const settings: NsSettings = { ...structuredClone(DEFAULT_SETTINGS), indexNaming: 'fixed' };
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
  const index = new HierarchyIndex(host, config([space('K')]));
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

async function folderInsideBook(h: ReturnType<typeof harness>) {
  const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
  return createStorageFolder(h.ctx, book.folderPath!, 'материалы');
}

describe('createPlainFile', () => {
  it('заметка создаётся без единого поля ns-*', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const path = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Просто файл' });

    expect(path).toBe('K/10 Книга/материалы/Просто файл.md');
    const text = h.app.files.get(path)!;
    expect(text).not.toContain('ns-');
    expect(splitFrontmatter(text).hasBlock).toBe(false);
  });

  it('пустой тип даёт действительно пустой файл', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const path = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Пусто', form: 'plain' });
    expect(h.app.files.get(path)).toBe('');
  });

  it('заготовка типа работает и здесь: она про содержимое, а не про иерархию', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const path = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Задачи', form: 'checklist' });
    expect(h.app.files.get(path)).toContain('- [ ] ');
    expect(h.app.files.get(path)).not.toContain('ns-form');
  });

  it('канвас остаётся валидным JSONCanvas и без sidecar-записи', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const path = await createPlainFile(h.ctx, folder, { kind: 'canvas', title: 'Схема' });
    expect(JSON.parse(h.app.files.get(path)!)).toEqual({ nodes: [], edges: [] });
    expect(h.ctx.meta.get(path)).toBeNull();
  });

  it('созданное узлом не становится и схему не нарушает', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const md = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Файл' });
    const canvas = await createPlainFile(h.ctx, folder, { kind: 'canvas', title: 'Схема' });
    h.index.rebuild();

    expect(h.index.byFilePath(md)).toBe(null);
    expect(h.index.byFilePath(canvas)).toBe(null);
    // Ни одного нарушения: свободная папка схеме не подчиняется.
    expect(h.index.snapshot().nodes.flatMap((n) => n.violations)).toEqual([]);
  });

  it('номера файлам не назначаются: порядка в свободной папке нет', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const first = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Первый' });
    const second = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Второй' });
    expect(first).toBe('K/10 Книга/материалы/Первый.md');
    expect(second).toBe('K/10 Книга/материалы/Второй.md');
  });

  it('занятое имя получает номер, а не затирает файл', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Файл' });
    const second = await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Файл' });
    expect(second).toBe('K/10 Книга/материалы/Файл 2.md');
  });

  it('файлы видны в дереве через ленивое раскрытие папки', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    await createPlainFile(h.ctx, folder, { kind: 'note', title: 'Файл' });
    h.index.rebuild();
    expect(h.index.listStorageChildren(folder).map((e) => e.path)).toEqual([
      'K/10 Книга/материалы/Файл.md',
    ]);
  });

  it('вложенная папка внутри свободной папки тоже свободна', async () => {
    const h = harness();
    const folder = await folderInsideBook(h);
    const nested = await createStorageFolder(h.ctx, folder, 'вложенная');
    await createPlainFile(h.ctx, nested, { kind: 'note', title: 'Глубоко' });
    h.index.rebuild();

    expect(h.index.byFilePath(nested + '/Глубоко.md')).toBe(null);
    // ADR-9: цепочка узлов прервана на «материалы», глубже узлов не бывает.
    expect(h.index.storageAt(nested)).toBe(null);
    expect(h.index.listStorageChildren(folder).map((e) => e.path)).toContain(nested);
  });
});


/**
 * Регрессия: в свободном режиме окно создания прятало «Описание» и «Иконку»
 * у файла и канваса — считалось, что хранить их негде. Sidecar `fileMeta`
 * появился раньше, ограничение осталось, и пользователь потерял поля.
 */
describe('обычный файл несёт иконку, описание и метку', () => {
  it('всё уходит в sidecar, а сам файл остаётся без единого ns-*', async () => {
    const { app, ctx } = harness();
    await createStorageFolder(ctx, '', 'Материалы');
    const path = await createPlainFile(ctx, 'Материалы', { kind: 'note', title: 'схема' });

    await patchFile(ctx, path, { icon: 'image', description: 'схема стенда', label: 'red' });

    expect(ctx.meta.get(path)).toMatchObject({
      icon: 'image',
      description: 'схема стенда',
      label: 'red',
    });
    const text = await app.vault.read(app.vault.getFileByPath(path)!);
    expect(splitFrontmatter(text).hasBlock).toBe(false);
  });

  it('пустые значения убирают запись целиком, а не оставляют мусор', async () => {
    const { ctx } = harness();
    await createStorageFolder(ctx, '', 'Материалы');
    const path = await createPlainFile(ctx, 'Материалы', { kind: 'note', title: 'схема' });

    await patchFile(ctx, path, { icon: 'image', description: 'было' });
    await patchFile(ctx, path, { icon: null, description: null });

    expect(ctx.meta.get(path)).toBeNull();
  });
});
