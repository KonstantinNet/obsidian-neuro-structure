import { DEFAULT_SCHEMA } from '../src/model/schema';
import { basename } from '../src/util/paths';
/**
 * §7 — операции на in-memory vault.
 * Автоматизирует пункты 1, 2, 8, 9, 16 ручного чек-листа §15.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost, VaultEntry } from '../src/model/index-store';
import { MutationLock } from '../src/guard/mutation-lock';
import { DEFAULT_SETTINGS, type NsSettings } from '../src/settings';
import { MetaRegistry } from '../src/model/meta-registry';
import type { OpsContext } from '../src/ops/context';
import { createChild, createRoot, createStorageFolder } from '../src/ops/create';
import { adoptNode } from '../src/ops/meta';
import { convertFolderToNode, convertNodeToStorage, demote, promote } from '../src/ops/promote';
import { checkMove, moveNode, revertMove, syncMirror } from '../src/ops/move';
import { applyOrder, nudge, stripNumberPrefixes } from '../src/ops/reorder';
import { regenerateChildrenBlock } from '../src/ops/children-block';
import { noteBody } from '../src/ops/create';
import { FakeApp, splitFrontmatter } from './stubs/fake-app';
import { config, space } from './fixtures';
import { TFolder } from './stubs/obsidian';

interface Harness {
  app: FakeApp;
  index: HierarchyIndex;
  ctx: OpsContext;
  settings: NsSettings;
  reindex(): void;
}

function harness(
  spaces = [space('K')],
  over: Partial<NsSettings> = {},
  naming: 'fixed' | 'folder' = 'fixed',
): Harness {
  const app = new FakeApp();
  const settings: NsSettings = { ...structuredClone(DEFAULT_SETTINGS), indexNaming: naming, ...over };

  const meta = new MetaRegistry();

  const host: IndexHost = {
    listAll: (): VaultEntry[] =>
      app.vault.getAllLoadedFiles().map((f) => ({ path: f.path, isFolder: f instanceof TFolder })),
    frontmatter: (path) => {
      const file = app.vault.getFileByPath(path);
      return file ? (app.metadataCache.getFileCache(file)?.frontmatter ?? null) : null;
    },
    canvasMeta: (path) => meta.get(path),
    folderMeta: (path) => meta.get(path),
  };

  const index = new HierarchyIndex(host, config(spaces, { exceptions: settings.exceptions, indexNaming: naming }));
  const ctx: OpsContext = {
    app: app as unknown as App,
    index,
    lock: new MutationLock(),
    settings,
    meta,
    persist: async () => undefined,
  };
  return { app, index, ctx, settings, reindex: () => index.rebuild() };
}

describe('§15.1 — создать книгу → главу → тему', () => {
  it('глава автоматически стала папкой с _index.md', async () => {
    const h = harness();
    h.reindex();

    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга X' });
    expect(book.path).toBe('K/10 Книга X/_index.md');
    expect(book.folderPath).toBe('K/10 Книга X');
    expect(book.typeName).toBe('book');

    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава A' });
    // Пока детей нет — глава обычный файл (инвариант контейнера §4.1).
    expect(chapter.path).toBe('K/10 Книга X/10 Глава A.md');
    expect(chapter.folderPath).toBe(null);

    const topic = await createChild(h.ctx, chapter, { kind: 'note', title: 'Тема 1' });
    // Появился ребёнок ⇒ глава сама стала папкой с _index.md. Пользователь этого не видит.
    const chapterAfter = h.index.get(chapter.uid)!;
    expect(chapterAfter.path).toBe('K/10 Книга X/10 Глава A/_index.md');
    expect(chapterAfter.folderPath).toBe('K/10 Книга X/10 Глава A');
    expect(topic.path).toBe('K/10 Книга X/10 Глава A/10 Тема 1.md');
    expect(h.index.children(chapterAfter.uid).map((n) => n.title)).toEqual(['Тема 1']);
  });

  it('frontmatter — зеркало пути, а не источник правды', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const fm = splitFrontmatter(h.app.files.get(chapter.path)!).frontmatter;
    expect(fm['ns-type']).toBe('chapter');
    expect(fm['ns-parent']).toBe(book.uid);
    expect(fm['ns-order']).toBe(10);
    expect(String(fm['ns-uid'])).toHaveLength(26);
  });

  it('канвас создаётся с валидным JSONCanvas и uid в sidecar (§4.2)', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'canvas', title: 'Обзор' });
    expect(chapter.path).toBe('K/10 Книга/10 Обзор.canvas');
    expect(JSON.parse(h.app.files.get(chapter.path)!)).toEqual({ nodes: [], edges: [] });
    expect(h.ctx.meta.get(chapter.path)!.uid).toBe(chapter.uid);
  });

  it('номера растут: 10, 20, 30', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Вторая' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Третья' });
    expect(h.index.children(book.uid).map((n) => n.path)).toEqual([
      'K/10 Книга/10 Первая.md',
      'K/10 Книга/20 Вторая.md',
      'K/10 Книга/30 Третья.md',
    ]);
  });

  it('без числовых префиксов имена чистые', async () => {
    const h = harness([space('K', { numberPrefix: false })]);
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    expect(book.path).toBe('K/Книга/_index.md');
  });

  it('схема запрещает создавать канвас там, где он не разрешён', async () => {
    const levels = [{ ...DEFAULT_SCHEMA[0], allowedKinds: ['note' as const] }, ...DEFAULT_SCHEMA.slice(1)];
    const h = harness([space('K', { levels })]);
    h.reindex();
    await expect(createRoot(h.ctx, 'K', { kind: 'canvas', title: 'Схема' })).rejects.toThrow('KIND_NOT_ALLOWED');
  });

  it('а по умолчанию канвас верхнего уровня создаётся — он просто лист', async () => {
    const h = harness();
    h.reindex();
    const canvas = await createRoot(h.ctx, 'K', { kind: 'canvas', title: 'Схема' });
    expect(canvas.kind).toBe('canvas');
    expect(canvas.folderPath).toBeFalsy();
  });
});

describe('§7.1 — promote / demote', () => {
  it('promote переносит файл в папку через renameFile (ссылки чинятся)', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/Тема 2.md', '---\nns-uid: T2\n---\n# Тема 2\n');
    h.app.seed('Другое/заметка.md', 'см. [[Тема 2]]');
    h.reindex();

    const node = h.index.get('T2')!;
    const promoted = await promote(h.ctx, node);

    expect(promoted.path).toBe('K/Книга/Тема 2/_index.md');
    expect(h.app.exists('K/Книга/Тема 2.md')).toBe(false);
    // §15.9 — использован fileManager.renameFile, значит ссылки во всём vault починены.
    expect(h.app.renames).toContainEqual({ from: 'K/Книга/Тема 2.md', to: 'K/Книга/Тема 2/_index.md' });
  });

  it('promote отказывает, если папка занята, и не оставляет мусора (§13)', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/Тема.md', '---\nns-uid: T\n---\n');
    h.app.seedFolder('K/Книга/Тема');
    h.reindex();

    await expect(promote(h.ctx, h.index.get('T')!)).rejects.toThrow('FOLDER_EXISTS');
    expect(h.app.exists('K/Книга/Тема.md')).toBe(true);
  });

  it('канвас контейнером не становится (§7.1)', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/схема.canvas', '{"nodes":[],"edges":[]}');
    h.ctx.meta.set('K/Книга/схема.canvas', { uid: 'C' });
    h.reindex();
    await expect(promote(h.ctx, h.index.get('C')!)).rejects.toThrow('CANVAS_CANNOT_BE_CONTAINER');
  });

  it('§15.8 — удалили последнего ребёнка при autoDemote:false: папка остаётся, ошибок нет', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const topic = await createChild(h.ctx, chapter, { kind: 'note', title: 'Тема' });

    h.app.files.delete(topic.path);
    h.index.touch(topic.path);

    const chapterAfter = h.index.get(chapter.uid)!;
    expect(chapterAfter.folderPath).toBe('K/10 Книга/10 Глава');
    expect(h.index.children(chapterAfter.uid)).toEqual([]);
    expect(h.settings.autoDemote).toBe(false);
  });

  it('demote сворачивает пустой контейнер обратно в файл', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const topic = await createChild(h.ctx, chapter, { kind: 'note', title: 'Тема' });
    h.app.files.delete(topic.path);
    h.index.touch(topic.path);

    const back = await demote(h.ctx, h.index.get(chapter.uid)!);
    expect(back.path).toBe('K/10 Книга/10 Глава.md');
    expect(back.folderPath).toBe(null);
    expect(h.app.exists('K/10 Книга/10 Глава')).toBe(false);
  });

  it('demote отказывается, пока внутри есть дети', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, chapter, { kind: 'note', title: 'Тема' });
    await expect(demote(h.ctx, h.index.get(chapter.uid)!)).rejects.toThrow('FOLDER_NOT_EMPTY');
  });
});

describe('§15.16 — превратить в узел и обратно', () => {
  it('«Превратить в узел» создаёт _index.md с корректным ns-type', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/03 Сборка образов/заметка.md', 'текст');
    h.reindex();
    expect(h.index.storageAt('K/Книга/03 Сборка образов')).not.toBe(null);

    await convertFolderToNode(h.ctx, 'K/Книга/03 Сборка образов', ({ typeName, title, uid }) =>
      noteBody({ uid, type: typeName, order: 10, parentUid: null, title }),
    );

    const node = h.index.byFilePath('K/Книга/03 Сборка образов/_index.md')!;
    expect(node.typeName).toBe('chapter');
    expect(node.parentUid).toBe('B');
    expect(h.index.storageAt('K/Книга/03 Сборка образов')).toBe(null);
  });

  it('обратная операция возвращает как было и файл уходит в корзину, а не в никуда', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/Глава/_index.md', '---\nns-uid: CH\n---\n');
    h.app.seed('K/Книга/Глава/картинка.png', '');
    h.reindex();

    await convertNodeToStorage(h.ctx, h.index.get('CH')!);

    expect(h.index.get('CH')).toBe(null);
    expect(h.index.storageAt('K/Книга/Глава')).not.toBe(null);
    // §8.3 — контент не пропадает: дети на месте, файл-узел в корзине.
    expect(h.app.exists('K/Книга/Глава/картинка.png')).toBe(true);
    expect(h.app.trashed).toContain('K/Книга/Глава/_index.md');
  });
});

describe('§7.4 / §15.2 — перемещение', () => {
  async function tree() {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const topic = await createChild(h.ctx, chapter, { kind: 'note', title: 'Тема' });
    return { h, book, chapter: h.index.get(chapter.uid)!, topic: h.index.get(topic.uid)! };
  }

  it('переместить главу внутрь её собственной темы → MOVE_INTO_DESCENDANT', async () => {
    const { h, chapter, topic } = await tree();
    const verdict = await moveNode(h.ctx, chapter, topic);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.violation.code).toBe('MOVE_INTO_DESCENDANT');
    // Файлы не тронуты.
    expect(h.app.exists('K/10 Книга/10 Глава/_index.md')).toBe(true);
  });

  it('переместить узел в самого себя → SELF_PARENT', async () => {
    const { h, chapter } = await tree();
    const verdict = await moveNode(h.ctx, chapter, chapter);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.violation.code).toBe('SELF_PARENT');
  });

  it('законное перемещение переносит всё поддерево', async () => {
    const { h, book, chapter } = await tree();
    const chapter2 = await createChild(h.ctx, book, { kind: 'note', title: 'Глава Б' });
    const verdict = await moveNode(h.ctx, chapter, h.index.get(chapter2.uid)!);
    expect(verdict.ok).toBe(true);

    expect(h.app.paths()).toContain('K/10 Книга/20 Глава Б/10 Глава/_index.md');
    expect(h.app.paths()).toContain('K/10 Книга/20 Глава Б/10 Глава/10 Тема.md');
    expect(h.app.exists('K/10 Книга/10 Глава')).toBe(false);
  });

  it('перемещение чинит зеркало ns-parent', async () => {
    const { h, book, chapter } = await tree();
    const chapter2 = await createChild(h.ctx, book, { kind: 'note', title: 'Глава Б' });
    await moveNode(h.ctx, chapter, h.index.get(chapter2.uid)!);
    const moved = h.app.files.get('K/10 Книга/20 Глава Б/10 Глава/_index.md')!;
    expect(splitFrontmatter(moved).frontmatter['ns-parent']).toBe(chapter2.uid);
  });

  it('перемещение листа-канваса переносит sidecar-метаданные', async () => {
    const { h, book, chapter } = await tree();
    const canvas = await createChild(h.ctx, chapter, { kind: 'canvas', title: 'Схема' });
    const oldPath = canvas.path;
    const verdict = await moveNode(h.ctx, h.index.get(canvas.uid)!, book);
    expect(verdict.ok).toBe(true);

    const moved = h.index.get(canvas.uid)!;
    expect(moved.parentUid).toBe(book.uid);
    expect(h.ctx.meta.get(oldPath)).toBeNull();
    expect(h.ctx.meta.get(moved.path)!.uid).toBe(canvas.uid);
  });

  it('checkMove не трогает файлы — MoveModal показывает только законное', async () => {
    const { h, chapter, topic } = await tree();
    expect(checkMove(h.ctx, chapter, topic).ok).toBe(false);
    // Единственный rename за всё построение — промоут главы при появлении темы.
    expect(h.app.renames).toEqual([
      { from: 'K/10 Книга/10 Глава.md', to: 'K/10 Книга/10 Глава/_index.md' },
    ]);
  });

  it('revertMove возвращает файл на прежнее место (режим hard)', async () => {
    const { h, book, chapter } = await tree();
    const chapter2 = await createChild(h.ctx, book, { kind: 'note', title: 'Глава Б' });
    await moveNode(h.ctx, chapter, h.index.get(chapter2.uid)!);

    await revertMove(h.ctx, 'K/10 Книга/20 Глава Б/10 Глава', 'K/10 Книга/10 Глава');
    expect(h.app.exists('K/10 Книга/10 Глава/_index.md')).toBe(true);
    expect(h.app.exists('K/10 Книга/20 Глава Б/10 Глава')).toBe(false);
  });

  it('revertMove не затирает занятый прежний путь', async () => {
    const { h } = await tree();
    await expect(
      revertMove(h.ctx, 'K/10 Книга/10 Глава', 'K/10 Книга/10 Глава'),
    ).rejects.toThrow();
  });
});

describe('§7 — порядок', () => {
  it('applyOrder переставляет и переименовывает с новыми префиксами', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const a = await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });
    const b = await createChild(h.ctx, book, { kind: 'note', title: 'Вторая' });

    await applyOrder(h.ctx, h.index.get(book.uid)!, [b.uid, a.uid]);

    expect(h.app.paths()).toContain('K/10 Книга/10 Вторая.md');
    expect(h.app.paths()).toContain('K/10 Книга/20 Первая.md');
    expect(h.index.children(book.uid).map((n) => n.title)).toEqual(['Вторая', 'Первая']);
  });

  it('nudge двигает узел среди соседей', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });
    const second = await createChild(h.ctx, book, { kind: 'note', title: 'Вторая' });

    await nudge(h.ctx, h.index.get(second.uid)!, -1);
    expect(h.index.children(book.uid).map((n) => n.title)).toEqual(['Вторая', 'Первая']);
  });
});

describe('§10.5 — блок оглавления', () => {
  it('генерируется, когда настройка включена', async () => {
    const h = harness([space('K')], { generateChildrenBlock: true });
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Глава A' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Глава B' });

    await regenerateChildrenBlock(h.ctx, h.index.get(book.uid)!);
    const text = h.app.files.get(book.path)!;
    expect(text).toContain('%% ns:children %%');
    expect(text).toContain('[[10 Глава A|Глава A]]');
    expect(text).toContain('[[20 Глава B|Глава B]]');
    expect(text).toContain('%% /ns:children %%');
  });

  it('убирается, когда настройка выключена', async () => {
    const h = harness([space('K')], { generateChildrenBlock: true });
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Глава A' });
    await regenerateChildrenBlock(h.ctx, h.index.get(book.uid)!);

    h.settings.generateChildrenBlock = false;
    await regenerateChildrenBlock(h.ctx, h.index.get(book.uid)!);
    expect(h.app.files.get(book.path)!).not.toContain('ns:children');
  });
});

describe('§4.2 — синхронизация зеркала', () => {
  it('syncMirror приводит frontmatter в соответствие с путём', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/Глава/_index.md', '---\nns-uid: CH\nns-parent: ЧУЖОЙ\n---\n');
    h.reindex();
    expect(h.index.get('CH')!.violations.map((v) => v.code)).toContain('PARENT_MISMATCH');

    await syncMirror(h.ctx, 'K/Книга/Глава/_index.md', 'B', 10);
    h.reindex();
    expect(h.index.get('CH')!.violations).toEqual([]);
  });
});

describe('§15.10 — приёмочное: vault остаётся валидным без плагина', () => {
  let h: Harness;
  beforeEach(async () => {
    h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, chapter, { kind: 'note', title: 'Тема' });
    await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'canvas', title: 'Схема' });
  });

  it('иерархия целиком выражена файлами и папками', () => {
    expect(h.app.paths()).toEqual([
      'K/10 Книга/10 Глава/10 Тема.md',
      'K/10 Книга/10 Глава/20 Схема.canvas',
      'K/10 Книга/10 Глава/_index.md',
      'K/10 Книга/_index.md',
    ]);
  });

  it('всё содержимое — обычный markdown и обычный JSONCanvas', () => {
    for (const [path, content] of h.app.files) {
      if (path.endsWith('.md')) expect(content.startsWith('---\n')).toBe(true);
      if (path.endsWith('.canvas')) expect(() => JSON.parse(content)).not.toThrow();
    }
  });

  it('индекс восстанавливается из одной только файловой системы', () => {
    h.reindex();
    expect(h.index.roots()).toHaveLength(1);
    expect(h.index.roots()[0].title).toBe('Книга');
  });
});

describe('усыновление файла, попавшего в узел', () => {
  it('получает настоящий uid, тип по глубине, порядок и зеркало родителя', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });

    // Файл появился в папке узла мимо плагина — так бывает после переноса.
    h.app.seed('K/10 Книга/пришлый.md', 'текст без служебных полей');
    h.index.touch('K/10 Книга/пришлый.md');

    const before = h.index.byFilePath('K/10 Книга/пришлый.md')!;
    expect(before.uid.startsWith('p:')).toBe(true); // временный uid из пути

    await adoptNode(h.ctx, 'K/10 Книга/пришлый.md');

    const after = h.index.byFilePath('K/10 Книга/пришлый.md')!;
    expect(after.uid).toHaveLength(26);
    const fm = splitFrontmatter(h.app.files.get(after.path)!).frontmatter;
    expect(fm['ns-type']).toBe('chapter');
    expect(fm['ns-parent']).toBe(book.uid);
    expect(fm['ns-order']).toBe(20); // за уже существующей «Первой»
    expect(after.violations).toEqual([]);
  });

  it('текст файла не трогается', async () => {
    const h = harness();
    h.reindex();
    await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    h.app.seed('K/10 Книга/пришлый.md', '# Заголовок\n\nтело');
    h.index.touch('K/10 Книга/пришлый.md');

    await adoptNode(h.ctx, 'K/10 Книга/пришлый.md');
    expect(h.app.files.get('K/10 Книга/пришлый.md')).toContain('# Заголовок');
    expect(h.app.files.get('K/10 Книга/пришлый.md')).toContain('тело');
  });

  it('уже полноценный узел сохраняет свой uid', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const child = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });

    await adoptNode(h.ctx, child.path);
    expect(h.index.byFilePath(child.path)!.uid).toBe(child.uid);
  });

  it('не-узел не трогается вовсе', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const folder = await createStorageFolder(h.ctx, book.folderPath!, 'папка');
    h.app.seed(folder + '/вольный.md', 'без полей');
    h.index.touch(folder + '/вольный.md');

    await adoptNode(h.ctx, folder + '/вольный.md');
    expect(h.app.files.get(folder + '/вольный.md')).toBe('без полей');
  });
});

/**
 * Числовые префиксы держат порядок в файловой системе, но видны везде, где
 * Obsidian показывает имя файла, — в графе прежде всего. Убрать их можно, не
 * потеряв порядок: он живёт в `ns-order`.
 */
describe('снятие числовых префиксов', () => {
  it('имена чистятся, порядок остаётся', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const one = await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });
    const two = await createChild(h.ctx, h.index.get(book.uid)!, { kind: 'note', title: 'Вторая' });
    const orderBefore = [one.order, two.order];

    const renamed = await stripNumberPrefixes(h.ctx);

    expect(renamed).toBeGreaterThan(0);
    const names = h.index.snapshot().nodes.map((n: { folderPath: string | null; path: string }) => basename(n.folderPath ?? n.path));
    expect(names.every((n) => !/^\d+\s/.test(n))).toBe(true);

    const after = h.index.children(h.index.roots()[0].uid);
    expect(after.map((n) => n.order)).toEqual(orderBefore);
    expect(after.map((n) => n.title)).toEqual(['Первая', 'Вторая']);
  });

  it('второй прогон ничего не делает', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createChild(h.ctx, book, { kind: 'note', title: 'Первая' });
    await stripNumberPrefixes(h.ctx);
    expect(await stripNumberPrefixes(h.ctx)).toBe(0);
  });
});

/*
 * Регрессии ревью: баги, найденные при сверке с умолчанием продакшена
 * (`indexNaming: 'folder'`) и с реальными сценариями отмены.
 */
describe('ревью — регрессии ops', () => {
  it('demote работает при именовании файла-узла по папке (умолчание)', async () => {
    const h = harness([space('K', { numberPrefix: false })], {}, 'folder');
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    expect(book.path).toBe('K/Книга/Книга.md');

    const leaf = await demote(h.ctx, book);
    expect(leaf.folderPath).toBe(null);
    expect(leaf.path).toBe('K/Книга.md');
  });

  it('перестановка корней не затирает sidecar канваса', async () => {
    const h = harness([space('K', { numberPrefix: false })]);
    h.reindex();
    await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const canvas = await createRoot(h.ctx, 'K', {
      kind: 'canvas',
      title: 'Карта',
      icon: 'star',
      description: 'важная',
    });

    await nudge(h.ctx, h.index.get(canvas.uid)!, -1);

    const meta = h.ctx.meta.get(canvas.path);
    expect(meta?.icon).toBe('star');
    expect(meta?.description).toBe('важная');
    expect(meta?.uid).toBe(canvas.uid);
    expect(h.index.roots().map((r) => r.uid)).toEqual([canvas.uid, h.index.roots()[1].uid]);
  });

  it('отмена удаления возвращает записи реестра метаданных', async () => {
    const h = harness();
    h.app.seed('K/Папка/файл.md', 'текст');
    h.reindex();
    h.ctx.meta.set('K/Папка', { label: 'blue' });
    h.ctx.meta.set('K/Папка/файл.md', { icon: 'star' });

    const { trashItems, restoreItems } = await import('../src/ops/trash');
    type Trashable = Parameters<typeof trashItems>[1][number];
    const folder = h.app.vault.getAbstractFileByPath('K/Папка') as unknown as Trashable;
    const moved = await trashItems(h.ctx, [folder]);
    // Как в живом приложении: отложенные delete-события вычищают реестр.
    h.ctx.meta.removeSubtree('K/Папка');
    expect(h.ctx.meta.get('K/Папка')).toBe(null);

    const restored = await restoreItems(h.ctx, moved);
    expect(restored).toBe(1);
    expect(h.app.exists('K/Папка/файл.md')).toBe(true);
    expect(h.ctx.meta.get('K/Папка')?.label).toBe('blue');
    expect(h.ctx.meta.get('K/Папка/файл.md')?.icon).toBe('star');
  });

it('узел → хранилище: файл-узел можно вернуть из корзины', async () => {
    const h = harness();
    h.app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
    h.app.seed('K/Книга/заметка.md', 'текст');
    h.reindex();

    const moved = await convertNodeToStorage(h.ctx, h.index.get('B')!);
    expect(moved.length).toBe(1);
    expect(h.app.exists('K/Книга/_index.md')).toBe(false);

    const { restoreItems } = await import('../src/ops/trash');
    expect(await restoreItems(h.ctx, moved)).toBe(1);
    expect(h.app.exists('K/Книга/_index.md')).toBe(true);
  });

  it('от десяти детей префиксы выравниваются до трёх цифр', async () => {
    const h = harness();
    h.reindex();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    for (let i = 1; i <= 10; i++) {
      await createChild(h.ctx, h.index.get(book.uid)!, { kind: 'note', title: `Глава ${i}` });
    }
    const parent = h.index.get(book.uid)!;
    await applyOrder(h.ctx, parent, h.index.children(parent.uid).map((c) => c.uid));

    const names = h.index.children(parent.uid).map((c) => basename(c.folderPath ?? c.path));
    // '100' лексикографически меньше '20': без общей ширины порядок на диске расползался.
    expect(names[0].startsWith('010 ')).toBe(true);
    expect(names[9].startsWith('100 ')).toBe(true);
  });
});
