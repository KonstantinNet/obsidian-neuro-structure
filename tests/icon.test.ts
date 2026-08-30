/**
 * Иконка узла: уровень задаёт умолчание, узел его перекрывает (§4.5).
 *
 * Это единственное свойство узла, которое нельзя восстановить из файловой
 * системы, поэтому оно живёт во frontmatter (`ns-icon`), а у канвасов —
 * в sidecar, рядом с `ns-uid` (§4.2).
 */
import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost } from '../src/model/index-store';
import { MutationLock } from '../src/guard/mutation-lock';
import { DEFAULT_SETTINGS, type NsSettings } from '../src/settings';
import { MetaRegistry } from '../src/model/meta-registry';
import type { OpsContext } from '../src/ops/context';
import { normalizeIconId, patchFolder, patchNode, setNodeIcon } from '../src/ops/meta';
import { createChild, createRoot, createStorageFolder, noteBody } from '../src/ops/create';
import { convertFolderToNode, convertNodeToStorage, promote } from '../src/ops/promote';
import type { LevelDef } from '../src/model/schema';
import { CURATED_ICONS, allIconIds, defaultIconLabel } from '../src/ui/icon-picker';
import { QUICK_ICONS } from '../src/ui/create-modal';
import { FakeApp, splitFrontmatter } from './stubs/fake-app';
import { TFolder } from './stubs/obsidian';
import { config, FakeVault, space } from './fixtures';

function harness(levels?: LevelDef[]) {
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
  const index = new HierarchyIndex(host, config([space('K', levels ? { levels } : {})]));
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

describe('чтение иконки индексом', () => {
  it('ns-icon из frontmatter попадает в узел', () => {
    const vault = new FakeVault().file('K/Книга/_index.md', { 'ns-uid': 'B', 'ns-icon': 'library' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.rebuild();
    expect(index.get('B')!.icon).toBe('library');
  });

  it('без ns-icon поле пустое — дерево возьмёт иконку уровня', () => {
    const vault = new FakeVault().file('K/Книга/_index.md', { 'ns-uid': 'B' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.rebuild();
    expect(index.get('B')!.icon).toBeUndefined();
  });

  it('префикс lucide- снимается: в настройках Obsidian id приходит с ним', () => {
    const vault = new FakeVault().file('K/Книга/_index.md', { 'ns-uid': 'B', 'ns-icon': 'lucide-book-open' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.rebuild();
    expect(index.get('B')!.icon).toBe('book-open');
  });

  it('пустая строка равносильна отсутствию', () => {
    const vault = new FakeVault().file('K/Книга/_index.md', { 'ns-uid': 'B', 'ns-icon': '  ' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.rebuild();
    expect(index.get('B')!.icon).toBeUndefined();
  });

  it('у канваса иконка читается из sidecar', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .canvasNode('K/Книга/схема.canvas', { uid: 'C', icon: 'workflow' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.rebuild();
    expect(index.get('C')!.icon).toBe('workflow');
  });
});

describe('setNodeIcon', () => {
  it('пишет ns-icon в заметку', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await setNodeIcon(h.ctx, book, 'library');
    expect(splitFrontmatter(h.app.files.get(book.path)!).frontmatter['ns-icon']).toBe('library');
    expect(h.index.get(book.uid)!.icon).toBe('library');
  });

  it('null снимает переопределение — возвращается иконка уровня', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга', icon: 'library' });
    expect(h.index.get(book.uid)!.icon).toBe('library');

    await setNodeIcon(h.ctx, h.index.get(book.uid)!, null);
    expect(splitFrontmatter(h.app.files.get(book.path)!).frontmatter['ns-icon']).toBeUndefined();
    expect(h.index.get(book.uid)!.icon).toBeUndefined();
  });

  it('у канваса иконка уходит в sidecar, а не во frontmatter', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const canvas = await createChild(h.ctx, book, { kind: 'canvas', title: 'Схема' });
    await setNodeIcon(h.ctx, h.index.get(canvas.uid)!, 'workflow');

    expect(h.ctx.meta.get(canvas.path)!.icon).toBe('workflow');
    // Файл канваса остаётся валидным JSONCanvas: мы в него ничего не дописали.
    expect(JSON.parse(h.app.files.get(canvas.path)!)).toEqual({ nodes: [], edges: [] });
  });

  it('normalizeIconId чистит префикс и пробелы', () => {
    expect(normalizeIconId('  lucide-book ')).toBe('book');
    expect(normalizeIconId('book')).toBe('book');
  });
});

describe('иконка при создании', () => {
  it('createRoot записывает выбранную иконку', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга', icon: 'notebook' });
    expect(splitFrontmatter(h.app.files.get(book.path)!).frontmatter['ns-icon']).toBe('notebook');
  });

  it('createChild записывает выбранную иконку', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава', icon: 'code' });
    expect(h.index.get(chapter.uid)!.icon).toBe('code');
  });

  it('без выбора поле ns-icon в файл не пишется', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    expect(h.app.files.get(book.path)).not.toContain('ns-icon');
  });

  it('noteBody не создаёт пустое поле', () => {
    const body = noteBody({ uid: 'U', type: 'book', order: 10, parentUid: null, title: 'X', icon: null });
    expect(body).not.toContain('ns-icon');
  });
});

describe('createStorageFolder — §4.3', () => {
  it('создаёт папку без _index.md: она хранилище, а не узел', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const path = await createStorageFolder(h.ctx, book.folderPath!, 'изображения');

    expect(path).toBe('K/10 Книга/изображения');
    expect(h.app.exists('K/10 Книга/изображения/_index.md')).toBe(false);
    expect(h.index.storageAt(path)).not.toBe(null);
    expect(h.index.byFilePath(path)).toBe(null);
  });

  it('санирует имя и не затирает существующую папку', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const first = await createStorageFolder(h.ctx, book.folderPath!, 'Схемы: часть 1');
    const second = await createStorageFolder(h.ctx, book.folderPath!, 'Схемы: часть 1');
    expect(first).toBe('K/10 Книга/Схемы часть 1');
    expect(second).toBe('K/10 Книга/Схемы часть 1 2');
  });

  it('содержимое созданной папки схеме не подчиняется, пока в нём нет узлов', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const path = await createStorageFolder(h.ctx, book.folderPath!, 'repo');
    h.app.seed(path + '/README.md', '# repo');
    h.app.seed(path + '/src/notes.md', 'просто файл');
    h.index.rebuild();

    // Ни одного `ns-uid` внутри — папка остаётся обычной, вглубь не идём.
    expect(h.index.byFilePath(path + '/README.md')).toBe(null);
    expect(h.index.byFilePath(path + '/src/notes.md')).toBe(null);
    expect(h.index.storages(h.index.roots()[0].uid).map((s) => s.name)).toEqual(['repo']);
  });
});

describe('список иконок', () => {
  it('курированный список без дублей и без префиксов', () => {
    expect(new Set(CURATED_ICONS).size).toBe(CURATED_ICONS.length);
    expect(CURATED_ICONS.every((id) => !id.startsWith('lucide-'))).toBe(true);
  });

  it('быстрый ряд разнороден, а не «двенадцать видов документа»', () => {
    expect(QUICK_ICONS).toHaveLength(12);
    expect(new Set(QUICK_ICONS).size).toBe(QUICK_ICONS.length);
    // Каждая иконка быстрого ряда должна быть и в общем каталоге.
    expect(QUICK_ICONS.every((id) => CURATED_ICONS.includes(id))).toBe(true);
    // Ряд покрывает разные группы, а не одну.
    for (const id of ['book', 'folder', 'code', 'layout-dashboard', 'brain']) {
      expect(QUICK_ICONS).toContain(id);
    }
  });

  it('allIconIds снимает префиксы и сортирует', () => {
    expect(allIconIds()).toEqual(['book', 'book-open', 'code', 'folder']);
  });

  it('подпись умолчания говорит про тип, а не про уровень схемы', () => {
    expect(defaultIconLabel({ what: 'document', form: 'plain' })).toBe('документа');
    expect(defaultIconLabel({ what: 'document', form: 'note' })).toBe('документа');
    expect(defaultIconLabel({ what: 'document', form: 'checklist' })).toBe('типа «Чек-лист»');
    expect(defaultIconLabel({ what: 'canvas' })).toBe('канваса');
    expect(defaultIconLabel({ what: 'folder' })).toBe('папки');
  });
});

describe('форма и описание при создании', () => {
  it('чек-лист получает ns-form, свою иконку и готовый пункт', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const child = await createChild(h.ctx, book, { kind: 'note', title: 'Задачи', form: 'checklist' });

    const text = h.app.files.get(child.path)!;
    expect(splitFrontmatter(text).frontmatter['ns-form']).toBe('checklist');
    expect(text).toContain('- [ ] ');
    expect(h.index.get(child.uid)!.form).toBe('checklist');
  });

  it('нетипизированный документ поля ns-form не получает: он и так по умолчанию', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга', form: 'plain' });
    expect(h.app.files.get(book.path)).not.toContain('ns-form');
    expect(h.index.get(book.uid)!.form).toBeUndefined();
  });

  it('описание пишется в ns-description и читается индексом', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', {
      kind: 'note',
      title: 'Книга',
      description: 'всё про сети Docker',
    });
    expect(splitFrontmatter(h.app.files.get(book.path)!).frontmatter['ns-description']).toBe(
      'всё про сети Docker',
    );
    expect(h.index.get(book.uid)!.description).toBe('всё про сети Docker');
  });

  it('пустое описание поля не создаёт', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга', description: '   ' });
    expect(h.app.files.get(book.path)).not.toContain('ns-description');
  });

  it('у канваса описание уходит в sidecar, файл остаётся чистым JSONCanvas', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const canvas = await createChild(h.ctx, book, {
      kind: 'canvas',
      title: 'Схема',
      description: 'карта связей',
    });
    expect(h.ctx.meta.get(canvas.path)!.description).toBe('карта связей');
    expect(JSON.parse(h.app.files.get(canvas.path)!)).toEqual({ nodes: [], edges: [] });
    expect(h.index.get(canvas.uid)!.description).toBe('карта связей');
  });

  it('форма для канваса игнорируется: канвас — не документ', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const canvas = await createChild(h.ctx, book, { kind: 'canvas', title: 'Схема', form: 'checklist' });
    expect(h.index.get(canvas.uid)!.form).toBeUndefined();
  });
});

describe('patchNode / patchFolder', () => {
  it('меняет форму, не трогая уровень', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const child = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const before = h.index.get(child.uid)!.typeName;

    await patchNode(h.ctx, h.index.get(child.uid)!, { form: 'reference' });
    expect(h.index.get(child.uid)!.form).toBe('reference');
    expect(h.index.get(child.uid)!.typeName).toBe(before);
  });

  it('null убирает поле, а не пишет пустую строку', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', {
      kind: 'note',
      title: 'Книга',
      icon: 'gem',
      description: 'что-то',
    });
    await patchNode(h.ctx, h.index.get(book.uid)!, { icon: null, description: null });
    const text = h.app.files.get(book.path)!;
    expect(text).not.toContain('ns-icon');
    expect(text).not.toContain('ns-description');
  });

  it('пробельное описание считается пустым', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга', description: 'было' });
    await patchNode(h.ctx, h.index.get(book.uid)!, { description: '   ' });
    expect(h.app.files.get(book.path)).not.toContain('ns-description');
  });

  it('иконка и описание папки живут в sidecar', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const path = await createStorageFolder(h.ctx, book.folderPath!, 'изображения', {
      icon: 'image',
      description: 'скриншоты',
    });

    expect(h.ctx.meta.get(path)).toEqual({ icon: 'image', description: 'скриншоты' });
    const storage = h.index.storageAt(path)!;
    expect(storage.icon).toBe('image');
    expect(storage.description).toBe('скриншоты');
    // Приёмочное свойство §15.10: в самой папке ничего не появилось.
    expect(h.app.exists(path + '/_index.md')).toBe(false);
  });

  it('пустой sidecar папки удаляется целиком, а не остаётся мусором', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const path = await createStorageFolder(h.ctx, book.folderPath!, 'папка', { icon: 'image' });
    await patchFolder(h.ctx, path, { icon: null });
    expect(h.ctx.meta.get(path)).toBeNull();
  });
});

describe('папки в корне пространства', () => {
  it('видны в индексе, хотя узла-владельца у них нет', async () => {
    const h = harness();
    await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    await createStorageFolder(h.ctx, 'K', 'Архив', { icon: 'archive' });

    const roots = h.index.rootStorages('K');
    expect(roots.map((s) => s.name)).toEqual(['Архив']);
    expect(roots[0].parentUid).toBe('');
    expect(roots[0].icon).toBe('archive');
    // Узлом не стала, содержимое схеме не подчиняется.
    expect(h.index.byFilePath('K/Архив')).toBe(null);
  });
});

describe('§4.3 + ADR-9 — превращение папки в узел', () => {
  const body = ({ typeName, title, uid }: { typeName: string; title: string; uid: string }) =>
    noteBody({ uid, type: typeName, order: 10, parentUid: null, title });

  it('папка прямо под узлом превращается сразу', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const folder = await createStorageFolder(h.ctx, book.folderPath!, 'папка');

    const created = await convertFolderToNode(h.ctx, folder, body);
    expect(created).toBe(folder + '/_index.md');
    expect(h.index.byFilePath(created)).not.toBe(null);
    expect(h.index.storageAt(folder)).toBe(null);
  });

  it('папка внутри папки становится узлом сама, не трогая папку над собой', async () => {
    /*
     * Раньше это был отказ CHAIN_BROKEN: цепочка узлов от корня обязана была
     * быть непрерывной. Теперь обычная папка прозрачна — «склад» остаётся
     * обычной папкой, лишней заметки в нём не появляется.
     */
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const outer = await createStorageFolder(h.ctx, book.folderPath!, 'склад');
    const inner = await createStorageFolder(h.ctx, outer, 'папка');

    await convertFolderToNode(h.ctx, inner, body);

    expect(h.app.exists(outer + '/_index.md')).toBe(false);
    const innerNode = h.index.byFilePath(inner + '/_index.md');
    expect(innerNode).not.toBe(null);
    // Родитель — книга: она ближайший узел сверху, «склад» уровня не добавляет.
    expect(innerNode!.parentUid).toBe(book.uid);
    expect(innerNode!.typeName).toBe('chapter');
  });

  it('уже существующий узел повторно не создаётся', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const folder = await createStorageFolder(h.ctx, book.folderPath!, 'папка');
    await convertFolderToNode(h.ctx, folder, body);
    await expect(convertFolderToNode(h.ctx, folder, body)).rejects.toThrow('ALREADY_NODE');
  });

  it('папка вне управляемого пространства отвергается', async () => {
    const h = harness();
    h.app.seedFolder('Работа/папка');
    h.index.rebuild();
    await expect(convertFolderToNode(h.ctx, 'Работа/папка', body)).rejects.toThrow('NOT_MANAGED');
  });

  it('глубже схемы превратить нельзя, и файл не создаётся', async () => {
    const flat: LevelDef[] = [
      { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note'], container: true },
      { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: [], allowedKinds: ['note'], container: true },
    ];
    const h = harness(flat);
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const folder = await createStorageFolder(h.ctx, (await promote(h.ctx, chapter)).folderPath!, 'глубоко');

    await expect(convertFolderToNode(h.ctx, folder, body)).rejects.toThrow('DEPTH_EXCEEDED');
    expect(h.app.exists(folder + '/_index.md')).toBe(false);
  });
});

describe('containerPlan', () => {
  it('пустой список — папку можно превращать прямо сейчас', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const folder = await createStorageFolder(h.ctx, book.folderPath!, 'папка');
    expect(h.index.containerPlan(folder)).toEqual({ missing: [], depth: 1 });
  });

  it('достраивать нечего: обычные папки уровня не добавляют', async () => {
    const h = harness();
    h.app.seedFolder('K/A/B/C');
    h.index.rebuild();
    // Ни A, ни B узлами не являются, поэтому C станет узлом верхнего уровня.
    expect(h.index.containerPlan('K/A/B/C')).toEqual({ missing: [], depth: 0 });
  });

  it('вне пространства плана нет', () => {
    const h = harness();
    expect(h.index.containerPlan('Работа/что-то')).toBe(null);
  });
});

describe('круг «узел → папка → узел»', () => {
  const body = ({ typeName, title, uid }: { typeName: string; title: string; uid: string }) =>
    noteBody({ uid, type: typeName, order: 10, parentUid: null, title });

  it('uid сохраняется, и дети не получают ложного PARENT_MISMATCH', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    const topic = await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'note', title: 'Тема' });

    const chapterUid = h.index.get(chapter.uid)!.uid;
    const folder = h.index.get(chapter.uid)!.folderPath!;

    await convertNodeToStorage(h.ctx, h.index.get(chapter.uid)!);
    expect(h.index.byFilePath(folder + '/_index.md')).toBe(null);
    // uid запомнен, чтобы вернуть его при обратном превращении.
    expect(h.ctx.meta.get(folder)!.uid).toBe(chapterUid);

    await convertFolderToNode(h.ctx, folder, body);
    const back = h.index.byFilePath(folder + '/_index.md')!;
    expect(back.uid).toBe(chapterUid);
    expect(h.index.get(topic.uid)!.violations).toEqual([]);
    // Память о прежнем uid больше не нужна: папка снова узел.
    expect(h.ctx.meta.get(folder)?.uid).toBeUndefined();
  });

  it('несколько кругов подряд ничего не ломают', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const chapter = await createChild(h.ctx, book, { kind: 'note', title: 'Глава' });
    await createChild(h.ctx, h.index.get(chapter.uid)!, { kind: 'note', title: 'Тема' });
    const folder = h.index.get(chapter.uid)!.folderPath!;
    const uid = h.index.get(chapter.uid)!.uid;

    for (let i = 0; i < 3; i++) {
      await convertNodeToStorage(h.ctx, h.index.byFilePath(folder + '/_index.md')!);
      await convertFolderToNode(h.ctx, folder, body);
    }

    expect(h.index.byFilePath(folder + '/_index.md')!.uid).toBe(uid);
    expect(h.index.snapshot().nodes.flatMap((n) => n.violations)).toEqual([]);
  });

  it('иконка и описание папки переживают превращение в узел', async () => {
    const h = harness();
    const book = await createRoot(h.ctx, 'K', { kind: 'note', title: 'Книга' });
    const folder = await createStorageFolder(h.ctx, book.folderPath!, 'папка', {
      icon: 'archive',
      description: 'старое',
    });
    await convertFolderToNode(h.ctx, folder, body);
    // Иконка и описание — свойства содержимого, а не формы: остаются в sidecar.
    expect(h.ctx.meta.get(folder)).toEqual({ icon: 'archive', description: 'старое' });
  });
});
