import { DEFAULT_SCHEMA } from '../src/model/schema';
/**
 * §15 — построение индекса на тестовом vault со всеми крайними случаями,
 * включая кодовый проект внутри узла.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { HierarchyIndex } from '../src/model/index-store';
import { config, FakeVault, space } from './fixtures';

/** Раскладка из §4.1 плюс папки-хранилища из §4.3. */
function knowledgeVault(): FakeVault {
  return new FakeVault()
    .file('Knowledge/Книга X/_index.md', { 'ns-uid': 'BOOK', 'ns-type': 'book', 'ns-order': 10 })
    .file('Knowledge/Книга X/01 Глава A/_index.md', { 'ns-uid': 'CH_A', 'ns-type': 'chapter', 'ns-order': 10, 'ns-parent': 'BOOK' })
    .file('Knowledge/Книга X/01 Глава A/01 Тема 1.md', { 'ns-uid': 'T1', 'ns-order': 10, 'ns-parent': 'CH_A' })
    .file('Knowledge/Книга X/01 Глава A/02 Тема 2/_index.md', { 'ns-uid': 'T2', 'ns-order': 20, 'ns-parent': 'CH_A' })
    .canvasNode('Knowledge/Книга X/01 Глава A/02 Тема 2/схема.canvas', { uid: 'CANVAS_T2', order: 10 })
    .file('Knowledge/Книга X/02 Глава B/_index.md', { 'ns-uid': 'CH_B', 'ns-order': 20, 'ns-parent': 'BOOK' })
    .canvasNode('Knowledge/Книга X/02 Глава B/Обзор.canvas', { uid: 'CANVAS_B', order: 10 })
    .canvasNode('Knowledge/Книга X/Приложение.canvas', { uid: 'CANVAS_APP', order: 30 })
    .file('Inbox/случайная.md');
}

function build(vault: FakeVault, spaces = [space('Knowledge')]): HierarchyIndex {
  const index = new HierarchyIndex(vault, config(spaces));
  index.rebuild();
  return index;
}

describe('раскладка из §4.1', () => {
  let index: HierarchyIndex;
  beforeEach(() => {
    index = build(knowledgeVault());
  });

  it('прямые дети пространства становятся узлами верхнего уровня', () => {
    expect(index.roots().map((r) => r.uid)).toEqual(['BOOK']);
    expect(index.get('BOOK')!.depth).toBe(0);
    expect(index.get('BOOK')!.typeName).toBe('book');
  });

  it('вложенность отражает файловую систему', () => {
    expect(index.children('BOOK').map((n) => n.uid)).toEqual(['CH_A', 'CH_B', 'CANVAS_APP']);
    expect(index.children('CH_A').map((n) => n.uid)).toEqual(['T1', 'T2']);
    expect(index.children('T2').map((n) => n.uid)).toEqual(['CANVAS_T2']);
  });

  it('канвас-ребёнок заметки — узел под ней, а не сосед в плоском списке', () => {
    const canvas = index.get('CANVAS_T2')!;
    expect(canvas.parentUid).toBe('T2');
    expect(canvas.depth).toBe(3);
    expect(canvas.kind).toBe('canvas');
  });

  it('контейнер владеет папкой, лист — нет (инвариант контейнера §4.1)', () => {
    expect(index.get('CH_A')!.folderPath).toBe('Knowledge/Книга X/01 Глава A');
    expect(index.get('T1')!.folderPath).toBe(null);
  });

  it('заголовок узла — имя без числового префикса', () => {
    expect(index.get('CH_A')!.title).toBe('Глава A');
    expect(index.get('T1')!.title).toBe('Тема 1');
  });

  it('порядок берётся из ns-order, а не из алфавита', () => {
    expect(index.children('BOOK').map((n) => n.order)).toEqual([10, 20, 30]);
  });

  it('вне пространства узлов нет — остальной vault обычный Obsidian', () => {
    expect(index.byFilePath('Inbox/случайная.md')).toBe(null);
    expect(index.inManagedRoot('Inbox/случайная.md')).toBe(false);
  });

  it('хлебные крошки — «Книга → Глава → Тема» (§16.6)', () => {
    expect(index.breadcrumbs('CANVAS_T2').map((n) => n.title)).toEqual([
      'Книга X',
      'Глава A',
      'Тема 2',
      'схема',
    ]);
  });

  it('ancestors идёт от родителя к корню', () => {
    expect(index.ancestors('T2').map((n) => n.uid)).toEqual(['CH_A', 'BOOK']);
  });

  it('siblings не включает сам узел', () => {
    expect(index.siblings('CH_A').map((n) => n.uid)).toEqual(['CH_B', 'CANVAS_APP']);
  });

  it('isAncestorOf работает по путям, без обхода графа', () => {
    expect(index.isAncestorOf('BOOK', 'CANVAS_T2')).toBe(true);
    expect(index.isAncestorOf('CANVAS_T2', 'BOOK')).toBe(false);
    expect(index.isAncestorOf('CH_A', 'CH_B')).toBe(false);
    expect(index.isAncestorOf('T2', 'T2')).toBe(false);
  });

  it('owningNode находит ближайший контейнер для произвольного пути', () => {
    expect(index.owningNode('Knowledge/Книга X/01 Глава A/картинка.png')!.uid).toBe('CH_A');
    expect(index.owningNode('Knowledge/Книга X/01 Глава A/01 Тема 1.md')!.uid).toBe('T1');
  });
});

describe('§4.3 — классификация папок: узел или хранилище', () => {
  function dockerVault(): FakeVault {
    return new FakeVault()
      .file('Знания/Docker/_index.md', { 'ns-uid': 'DOCKER' })
      .file('Знания/Docker/01 Сети.md', { 'ns-uid': 'NET' })
      .file('Знания/Docker/02 Тома/_index.md', { 'ns-uid': 'VOL' })
      .canvasNode('Знания/Docker/02 Тома/схема.canvas', { uid: 'VOL_CANVAS' })
      .file('Знания/Docker/02 Тома/изображения/volumes-diagram.png')
      .file('Знания/Docker/02 Тома/изображения/bind-vs-volume.png')
      .file('Знания/Docker/compose-примеры/docker-compose.yml')
      .file('Знания/Docker/compose-примеры/README.md')
      .file('Знания/Docker/compose-примеры/nginx/default.conf');
  }

  it('папка без _index.md — хранилище, не узел', () => {
    const index = build(dockerVault(), [space('Знания')]);
    expect(index.storageAt('Знания/Docker/02 Тома/изображения')).not.toBe(null);
    expect(index.byFilePath('Знания/Docker/compose-примеры/README.md')).toBe(null);
  });

  it('хранилище рисуется под своим родительским узлом', () => {
    const index = build(dockerVault(), [space('Знания')]);
    expect(index.storages('VOL').map((s) => s.name)).toEqual(['изображения']);
    expect(index.storages('DOCKER').map((s) => s.name)).toEqual(['compose-примеры']);
  });

  it('содержимое хранилища не индексируется вглубь, но доступно лениво', () => {
    const index = build(dockerVault(), [space('Знания')]);
    // .md внутри хранилища узлом не стал
    expect(index.snapshot().nodes.map((n) => n.uid).sort()).toEqual(['DOCKER', 'NET', 'VOL', 'VOL_CANVAS']);
    // но раскрыть папку можно
    const contents = index.listStorageChildren('Знания/Docker/compose-примеры');
    expect(contents.map((e) => e.path)).toEqual([
      'Знания/Docker/compose-примеры/docker-compose.yml',
      'Знания/Docker/compose-примеры/nginx',
      'Знания/Docker/compose-примеры/README.md',
    ]);
  });

  it('обычная папка прозрачна: узел под ней виден и держит свой уровень', () => {
    /*
     * Прежнее правило (ADR-9) требовало непрерывной цепочки узлов от корня и
     * такой узел просто выбрасывало. Теперь обычная папка иерархию не рвёт:
     * `изображения/` остаётся папкой, а `подпапка/` становится узлом с тем же
     * уровнем, как если бы лежала прямо в «02 Тома».
     */
    const vault = dockerVault().file('Знания/Docker/02 Тома/изображения/подпапка/_index.md', {
      'ns-uid': 'FAKE2',
    });
    const index = build(vault, [space('Знания')]);
    const node = index.get('FAKE2');
    expect(node).not.toBe(null);
    expect(index.storageAt('Знания/Docker/02 Тома/изображения')).not.toBe(null);

    // Родитель — ближайший узел сверху, а не сама папка.
    const tom = index.byFilePath('Знания/Docker/02 Тома/_index.md');
    expect(node!.parentUid).toBe(tom!.uid);
    expect(node!.depth).toBe(tom!.depth + 1);
  });

  it('ADR-8: положили _index.md в саму папку-хранилище ⇒ она стала узлом', () => {
    // Это ровно то, что делает команда «Превратить в узел» (§4.3).
    const vault = dockerVault().file('Знания/Docker/02 Тома/изображения/_index.md', {
      'ns-uid': 'NOW_NODE',
    });
    const index = build(vault, [space('Знания')]);
    expect(index.get('NOW_NODE')).not.toBe(null);
    expect(index.storageAt('Знания/Docker/02 Тома/изображения')).toBe(null);
    expect(index.children('VOL').map((n) => n.uid)).toContain('NOW_NODE');
  });

  it('мягкая подсказка: в хранилище лежат .md с ns-uid', () => {
    const vault = new FakeVault()
      .file('Знания/Docker/_index.md', { 'ns-uid': 'DOCKER' })
      .file('Знания/Docker/03 Сборка образов/заметка.md', { 'ns-uid': 'ORPHAN' })
      .file('Знания/Docker/картинки/a.png');
    const index = build(vault, [space('Знания')]);
    expect(index.storageAt('Знания/Docker/03 Сборка образов')!.looksLikeNode).toBe(true);
    expect(index.storageAt('Знания/Docker/картинки')!.looksLikeNode).toBe(false);
  });

  it('файлы не-узлы внутри контейнера показываются, но узлами не являются', () => {
    const vault = new FakeVault()
      .file('Знания/Docker/_index.md', { 'ns-uid': 'DOCKER' })
      .file('Знания/Docker/схема.png');
    const index = build(vault, [space('Знания')]);
    expect(index.attachments('DOCKER').map((a) => a.name)).toEqual(['схема.png']);
    expect(index.byFilePath('Знания/Docker/схема.png')).toBe(null);
  });

  it('скрытые папки не показываются и не обходятся', () => {
    const vault = new FakeVault()
      .file('Знания/Docker/_index.md', { 'ns-uid': 'DOCKER' })
      .file('Знания/Docker/.git/config')
      .file('Знания/Docker/.obsidian/workspace.json')
      .file('Знания/.neuro/index/hierarchy.json');
    const index = build(vault, [space('Знания')]);
    expect(index.storages('DOCKER')).toEqual([]);
    expect(index.snapshot().attachments).toEqual([]);
  });

  it('§15.15 — кодовый проект с node_modules не обходится', () => {
    const vault = new FakeVault().file('Знания/Тема/_index.md', { 'ns-uid': 'TOPIC' });
    // 5000 файлов внутри хранилища
    for (let i = 0; i < 5000; i++) {
      vault.file(`Знания/Тема/проект/node_modules/pkg${i}/index.js`);
      vault.file(`Знания/Тема/проект/node_modules/pkg${i}/README.md`);
    }
    const index = new HierarchyIndex(vault, config([space('Знания')]));
    const started = Date.now();
    index.rebuild();
    const elapsed = Date.now() - started;

    expect(index.snapshot().nodes.map((n) => n.uid)).toEqual(['TOPIC']);
    expect(index.storages('TOPIC').map((s) => s.name)).toEqual(['проект']);
    // Хранилище — лист: его содержимое в индекс не попало.
    expect(index.snapshot().attachments).toEqual([]);
    expect(elapsed).toBeLessThan(2000);
  });
});

describe('нарушения', () => {
  it('рекурсивный хвост схемы: темы вкладываются в темы без нарушений', () => {
    // DEFAULT_SCHEMA: topic.allowedChildren = ['topic'] ⇒ глубина не ограничена.
    const vault = new FakeVault()
      .file('K/A/_index.md', { 'ns-uid': 'A' })
      .file('K/A/B/_index.md', { 'ns-uid': 'B' })
      .file('K/A/B/C/_index.md', { 'ns-uid': 'C' })
      .file('K/A/B/C/D/_index.md', { 'ns-uid': 'D' });
    const index = build(vault, [space('K')]);
    expect(index.get('D')!.violations).toEqual([]);
    expect(index.get('D')!.typeName).toBe('topic');
  });

  it('DEPTH_EXCEEDED, когда последний уровень не рекурсивен', () => {
    const flat = [
      { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note' as const], container: true },
      { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: [], allowedKinds: ['note' as const], container: true },
    ];
    const vault = new FakeVault()
      .file('K/A/_index.md', { 'ns-uid': 'A' })
      .file('K/A/B/_index.md', { 'ns-uid': 'B' })
      .file('K/A/B/C/_index.md', { 'ns-uid': 'C' });
    const index = build(vault, [space('K', { levels: flat })]);
    expect(index.get('B')!.violations.map((v) => v.code)).toContain('PARENT_IS_LEAF_TYPE');
    expect(index.get('C')!.violations.map((v) => v.code)).toContain('DEPTH_EXCEEDED');
  });

  it('KIND_NOT_ALLOWED: канвас там, где схема разрешает только заметки', () => {
    // Схема по умолчанию канвас на верхнем уровне разрешает, поэтому уровень
    // сужаем явно — проверяем механизм, а не конкретную раскладку уровней.
    const vault = new FakeVault().canvasNode('K/Схема.canvas', { uid: 'X' });
    const levels = [{ ...DEFAULT_SCHEMA[0], allowedKinds: ['note' as const] }, ...DEFAULT_SCHEMA.slice(1)];
    const index = build(vault, [space('K', { levels })]);
    expect(index.get('X')!.violations.map((v) => v.code)).toContain('KIND_NOT_ALLOWED');
  });

  it('канвас на верхнем уровне по умолчанию нарушением не считается', () => {
    const vault = new FakeVault().canvasNode('K/Схема.canvas', { uid: 'X' });
    const index = build(vault, [space('K')]);
    expect(index.get('X')!.violations.map((v) => v.code)).not.toContain('KIND_NOT_ALLOWED');
  });

  it('канвас не может быть контейнером, пока настройка выключена (§7.1)', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH' })
      // «канвас-контейнер»: папка Тема с _index.md, который сам канвас — так нельзя
      .file('K/Книга/Глава/Тема/_index.md', { 'ns-uid': 'T' });
    const index = build(vault, [space('K')]);
    expect(index.get('T')!.violations).toEqual([]);
  });

  it('PARENT_MISMATCH: ns-parent не совпадает с положением файла (§4.2)', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'BOOK' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH', 'ns-parent': 'ЧУЖОЙ' });
    const index = build(vault, [space('K')]);
    expect(index.get('CH')!.violations.map((v) => v.code)).toContain('PARENT_MISMATCH');
  });

  it('совпадающий ns-parent нарушением не является', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'BOOK' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH', 'ns-parent': 'BOOK' });
    const index = build(vault, [space('K')]);
    expect(index.get('CH')!.violations).toEqual([]);
  });

  it('исключения гасят нарушения (§12)', () => {
    const vault = new FakeVault().canvasNode('K/Схема.canvas', { uid: 'X' });
    const index = new HierarchyIndex(vault, config([space('K')], { exceptions: ['X'] }));
    index.rebuild();
    expect(index.get('X')!.violations).toEqual([]);
  });
});

describe('режимы и пространства', () => {
  it('пространство с mode:off не строит дерево', () => {
    const index = build(knowledgeVault(), [space('Knowledge', { mode: 'off' })]);
    expect(index.roots()).toEqual([]);
    expect(index.modeFor('Knowledge/Книга X/_index.md')).toBe('off');
  });

  it('§16.2 — 00_Inbox никогда не строгий, захардкожено', () => {
    const vault = new FakeVault().file('00_Inbox/Книга/_index.md', { 'ns-uid': 'B' });
    const index = build(vault, [space('00_Inbox', { mode: 'hard' })]);
    expect(index.modeFor('00_Inbox/Книга/_index.md')).toBe('off');
    // И дерево там тоже не строится: плоская точка входа остаётся плоской.
    expect(index.roots()).toEqual([]);
    expect(index.getConfig().spaces[0].mode).toBe('off');
  });

  it('вложенные пространства: побеждает самое específное', () => {
    const index = build(knowledgeVault(), [
      space('Knowledge', { mode: 'soft' }),
      space('Knowledge/Книга X', { mode: 'hard' }),
    ]);
    expect(index.modeFor('Knowledge/Книга X/01 Глава A/_index.md')).toBe('hard');
    expect(index.modeFor('Knowledge/Другое/файл.md')).toBe('soft');
  });

  it('без пространств плагин ничего не ограничивает', () => {
    const index = build(knowledgeVault(), []);
    expect(index.roots()).toEqual([]);
    expect(index.modeFor('Knowledge/Книга X/_index.md')).toBe('off');
    expect(index.inManagedRoot('Knowledge/Книга X/_index.md')).toBe(false);
  });
});

describe('uid без frontmatter', () => {
  it('узел без ns-uid получает стабильный синтетический uid и в файл ничего не пишется', () => {
    const vault = new FakeVault().file('K/Книга/_index.md');
    const index = build(vault, [space('K')]);
    const first = index.roots()[0].uid;
    index.rebuild();
    expect(index.roots()[0].uid).toBe(first);
    expect(first).toBe('p:K/Книга/_index.md');
  });

  it('порядок берётся из числового префикса, если ns-order нет', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/20 Второе.md')
      .file('K/Книга/10 Первое.md');
    const index = build(vault, [space('K')]);
    expect(index.children('B').map((n) => n.title)).toEqual(['Первое', 'Второе']);
  });

  it('узлы без порядка сортируются по алфавиту в конце', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/Яблоко.md')
      .file('K/Книга/Арбуз.md')
      .file('K/Книга/01 Первое.md');
    const index = build(vault, [space('K')]);
    expect(index.children('B').map((n) => n.title)).toEqual(['Первое', 'Арбуз', 'Яблоко']);
  });
});

describe('инкрементальный touch (§6)', () => {
  it('видит новый лист в существующем контейнере', () => {
    const vault = knowledgeVault();
    const index = build(vault);
    expect(index.children('CH_B').length).toBe(1);

    vault.file('Knowledge/Книга X/02 Глава B/03 Новая тема.md', { 'ns-uid': 'NEW', 'ns-order': 30 });
    index.touch('Knowledge/Книга X/02 Глава B/03 Новая тема.md');

    expect(index.children('CH_B').map((n) => n.uid)).toEqual(['CANVAS_B', 'NEW']);
    expect(index.get('NEW')!.depth).toBe(2);
    expect(index.get('NEW')!.parentUid).toBe('CH_B');
  });

  it('видит удаление и чистит родителя', () => {
    const vault = knowledgeVault();
    const index = build(vault);
    vault.remove('Knowledge/Книга X/01 Глава A/01 Тема 1.md');
    index.touch('Knowledge/Книга X/01 Глава A/01 Тема 1.md');
    expect(index.get('T1')).toBe(null);
    expect(index.children('CH_A').map((n) => n.uid)).toEqual(['T2']);
  });

  it('видит появление нового контейнера', () => {
    const vault = knowledgeVault();
    const index = build(vault);
    vault.file('Knowledge/Книга X/03 Глава C/_index.md', { 'ns-uid': 'CH_C', 'ns-order': 30 });
    index.touch('Knowledge/Книга X/03 Глава C/_index.md');
    expect(index.children('BOOK').map((n) => n.uid)).toContain('CH_C');
    expect(index.get('CH_C')!.depth).toBe(1);
  });

  it('порядок детей не расползается после touch', () => {
    const vault = knowledgeVault();
    const index = build(vault);
    const expected = index.children('BOOK').map((n) => n.uid);
    expect(expected).toEqual(['CH_A', 'CH_B', 'CANVAS_APP']);

    // Трогаем узлы в произвольном порядке — как это делают vault-события.
    index.touch('Knowledge/Книга X/02 Глава B/_index.md');
    index.touch('Knowledge/Книга X/01 Глава A/_index.md');
    index.touch('Knowledge/Книга X/Приложение.canvas');

    expect(index.children('BOOK').map((n) => n.uid)).toEqual(expected);
    expect(index.children('BOOK').map((n) => n.order)).toEqual([10, 20, 30]);
  });

  it('порядок корней не расползается после touch', () => {
    const vault = knowledgeVault()
      .file('Knowledge/Книга A/_index.md', { 'ns-uid': 'BOOK_A', 'ns-order': 5 });
    const index = build(vault);
    expect(index.roots().map((n) => n.uid)).toEqual(['BOOK_A', 'BOOK']);
    index.touch('Knowledge/Книга X/_index.md');
    expect(index.roots().map((n) => n.uid)).toEqual(['BOOK_A', 'BOOK']);
  });

  it('не трогает соседние ветки', () => {
    const vault = knowledgeVault();
    const index = build(vault);
    const before = index.get('CH_B')!;
    vault.file('Knowledge/Книга X/01 Глава A/03 Тема 3.md', { 'ns-uid': 'T3', 'ns-order': 30 });
    index.touch('Knowledge/Книга X/01 Глава A/03 Тема 3.md');
    expect(index.get('CH_B')).toBe(before);
  });

  it('touch внутри хранилища не создаёт узлов', () => {
    const vault = knowledgeVault().file('Knowledge/Книга X/картинки/a.png');
    const index = build(vault);
    const countBefore = index.size;
    index.touch('Knowledge/Книга X/картинки/a.png');
    expect(index.size).toBe(countBefore);
    expect(index.storageAt('Knowledge/Книга X/картинки')).not.toBe(null);
  });

  it('promote: файл превратился в папку с _index.md', () => {
    const vault = knowledgeVault();
    const index = build(vault);
    vault
      .remove('Knowledge/Книга X/01 Глава A/01 Тема 1.md')
      .file('Knowledge/Книга X/01 Глава A/01 Тема 1/_index.md', { 'ns-uid': 'T1', 'ns-order': 10 })
      .file('Knowledge/Книга X/01 Глава A/01 Тема 1/новая.md', { 'ns-uid': 'T1_CHILD' });
    index.touch('Knowledge/Книга X/01 Глава A/01 Тема 1/_index.md');

    const t1 = index.get('T1')!;
    expect(t1.folderPath).toBe('Knowledge/Книга X/01 Глава A/01 Тема 1');
    expect(index.children('T1').map((n) => n.uid)).toEqual(['T1_CHILD']);
  });
});

describe('§16 — API для смежных слоёв', () => {
  it('suggestParents отдаёт только законные места (§16.4)', () => {
    const index = build(knowledgeVault());
    const parents = index.suggestParents('canvas').map((n) => n.uid);
    // §4.1: `Приложение.canvas` — законный ребёнок книги (уровень chapter принимает canvas).
    expect(parents).toEqual(expect.arrayContaining(['BOOK', 'CH_A', 'T2']));
    // Лист-канвас родителем быть не может: у него нет папки-контейнера.
    expect(parents).not.toContain('CANVAS_APP');
  });

  it('suggestParents уважает allowedKinds уровня', () => {
    const notesOnly = [
      { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note' as const], container: true },
      { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: ['topic'], allowedKinds: ['note' as const], container: true },
      { name: 'topic', label: 'Тема', icon: 'file-text', allowedChildren: ['topic'], allowedKinds: ['note' as const, 'canvas' as const], container: true },
    ];
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH' });
    const index = build(vault, [space('K', { levels: notesOnly })]);
    const parents = index.suggestParents('canvas').map((n) => n.uid);
    // На уровне «Глава» канвас запрещён ⇒ книга родителем канваса быть не может.
    expect(parents).not.toContain('B');
    expect(parents).toContain('CH');
  });

  it('suggestParents фильтрует по typeHint', () => {
    const index = build(knowledgeVault());
    expect(index.suggestParents('note', 'chapter').map((n) => n.uid)).toEqual(['BOOK']);
  });

  it('publishTree: local-ребёнок изначально снят (§16.5.2)', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B', zone: 'shared' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH', zone: 'shared' })
      .file('K/Книга/Личное/_index.md', { 'ns-uid': 'P', zone: 'local' });
    const index = build(vault, [space('K')]);
    const tree = index.publishTree(index.get('B')!);
    const byUid = Object.fromEntries(tree.map((t) => [t.node.uid, t]));
    expect(byUid['B'].preselected).toBe(true);
    expect(byUid['CH'].preselected).toBe(true);
    expect(byUid['P'].preselected).toBe(false);
    expect(byUid['P'].reason).toContain('local');
  });

  it('зона наследуется из пространства, frontmatter её перекрывает (§16.7)', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH', zone: 'public', freshness: 'stale' });
    const index = build(vault, [space('K', { zone: 'sync' })]);
    expect(index.get('B')!.zone).toBe('sync');
    expect(index.get('CH')!.zone).toBe('public');
    expect(index.get('CH')!.freshness).toBe('stale');
  });
});

describe('uid только что созданного файла', () => {
  // В живом Obsidian metadataCache обновляется асинхронно: сразу после записи
  // frontmatter ещё не разобран. Без подсказки узел получал бы временный uid,
  // следующий ребёнок записывал бы его в ns-parent, и после разбора кэша
  // вылезало бы ложное PARENT_MISMATCH со сбитым порядком.
  it('подсказка работает, пока frontmatter не разобран', () => {
    const vault = new FakeVault().file('K/Книга/_index.md'); // без frontmatter
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.hintUid('K/Книга/_index.md', 'REAL_UID');
    index.rebuild();

    expect(index.roots()[0].uid).toBe('REAL_UID');
  });

  it('разобранный frontmatter главнее подсказки', () => {
    const vault = new FakeVault().file('K/Книга/_index.md', { 'ns-uid': 'FROM_FILE' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.hintUid('K/Книга/_index.md', 'HINT');
    index.rebuild();

    expect(index.roots()[0].uid).toBe('FROM_FILE');
  });

  it('дети, созданные подряд, ссылаются на настоящий uid родителя', () => {
    const vault = new FakeVault()
      .file('K/Книга/_index.md')
      .file('K/Книга/10 A.md', { 'ns-parent': 'REAL_UID' })
      .file('K/Книга/20 B.md', { 'ns-parent': 'REAL_UID' });
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.hintUid('K/Книга/_index.md', 'REAL_UID');
    index.rebuild();

    // Никаких ложных нарушений: зеркало сходится с вычисленным родителем.
    expect(index.snapshot().nodes.flatMap((n) => n.violations)).toEqual([]);
  });

  it('подсказка переезжает вместе с файлом', () => {
    const vault = new FakeVault().file('K/Книга/_index.md');
    const index = new HierarchyIndex(vault, config([space('K')]));
    index.hintUid('K/Тема.md', 'REAL_UID');
    index.moveUidHint('K/Тема.md', 'K/Книга/Тема.md');

    vault.file('K/Книга/Тема.md');
    index.rebuild();
    expect(index.byFilePath('K/Книга/Тема.md')!.uid).toBe('REAL_UID');
  });
})

/**
 * Регрессия: правка порядка в корне зовёт `touch('')`, а корень пространством
 * не был — путь уходил в ветку «вне управляемого» и ронял индекс целиком,
 * потому что `isInside('', x)` истинно для любого пути. В дереве это выглядело
 * так, будто узлы превратились в обычные папки.
 */
describe('touch корня vault', () => {
  const vault = () =>
    new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/Глава/_index.md', { 'ns-uid': 'CH', 'ns-parent': 'B' });

  it('не вычищает индекс', () => {
    const index = build(vault(), [space('K')]);
    expect(index.snapshot().nodes.length).toBe(2);
    index.touch('');
    expect(index.snapshot().nodes.length).toBe(2);
    expect(index.get('CH')).not.toBeNull();
  });

  it('обычный путь вне пространства по-прежнему роняет только своё поддерево', () => {
    const index = build(vault(), [space('K')]);
    index.touch('Другое');
    expect(index.snapshot().nodes.length).toBe(2);
  });
});

/**
 * Прозрачные папки — замена ADR-9.
 *
 * Обычная папка группирует файлы, но иерархию не образует и не разрывает:
 * узел под ней присоединяется к ближайшему узлу сверху и получает тот же
 * уровень, как если бы лежал прямо в нём. Раньше такой узел просто выпадал
 * из индекса, и обойти это можно было лишь вложенным пространством.
 */
describe('прозрачные папки', () => {
  // Ровно тот случай, на котором это и всплыло: группирующие папки между
  // корнем пространства и деревом узлов.
  const vault = () =>
    new FakeVault()
      .file('K/Ai/Claude/Skills/_index.md', { 'ns-uid': 'S' })
      .file('K/Ai/Claude/Skills/Дизайн/_index.md', { 'ns-uid': 'D', 'ns-parent': 'S' });

  it('узел под двумя обычными папками виден и стоит на верхнем уровне', () => {
    const index = build(vault(), [space('K')]);
    const skills = index.get('S');
    expect(skills).not.toBe(null);
    expect(skills!.parentUid).toBe(null);
    expect(skills!.depth).toBe(0);
    expect(index.roots().map((n) => n.uid)).toContain('S');
  });

  it('сами папки остаются обычными — лишних заметок в них не появляется', () => {
    const index = build(vault(), [space('K')]);
    expect(index.storageAt('K/Ai')).not.toBe(null);
    expect(index.storageAt('K/Ai/Claude')).not.toBe(null);
    expect(index.containerFile('K/Ai')).toBe(null);
  });

  it('уровень считается по узлам, а не по глубине пути', () => {
    const index = build(vault(), [space('K')]);
    expect(index.get('D')!.depth).toBe(1);
    expect(index.get('D')!.typeName).toBe('chapter');
  });

  it('папка без узлов внутри прозрачной не становится', () => {
    const v = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/repo/a.js')
      .file('K/Книга/repo/src/b.js');
    const index = build(v, [space('K')]);
    expect(index.storageAt('K/Книга/repo')).not.toBe(null);
    expect(index.snapshot().nodes.map((n) => n.uid)).toEqual(['B']);
  });

  it('обычный markdown без ns-uid узлом папку не делает', () => {
    const v = new FakeVault()
      .file('K/Книга/_index.md', { 'ns-uid': 'B' })
      .file('K/Книга/склад/заметка.md');
    const index = build(v, [space('K')]);
    expect(index.storageAt('K/Книга/склад')).not.toBe(null);
    expect(index.byFilePath('K/Книга/склад/заметка.md')).toBe(null);
  });
});
