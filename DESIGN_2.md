# Neuro Structure — технический дизайн плагина Obsidian

**Имя плагина:** Neuro Structure · `id: neuro-structure` · репозиторий `obsidian-neuro-structure`
**Место в системе:** первый слой «Нейромозга» (§16)
**Платформы:** desktop + mobile (`isDesktopOnly: false`)
**Версия документа:** 1.2 · 2026-08-29

Производные префиксы, зафиксированы вместе с именем: frontmatter — `ns-*`, CSS-классы — `.ns-*`, тип вью — `neuro-structure-tree`, управляемый блок оглавления — `%% ns:children %%`.

---

## 1. Цели и границы

### Цели

1. Иерархия **«Книга ➔ Глава ➔ Тема ➔ …»**, где вложенность узла видна в UI как настоящая вложенность, а не как плоский список файлов в папке.
2. **Циклы структурно невозможны** — не «проверяются валидатором», а не могут быть выражены в модели данных.
3. Канвас не может содержать **сам себя** или **любого своего предка**.
4. Строгость **опциональна и локальна**: применяется только к выбранным корневым папкам. Остальной vault продолжает работать как обычный Obsidian.
5. **Обычные папки с файлами живут внутри иерархии, не будучи её частью**: вложения, картинки, кодовые проекты, архивы. Они видны и доступны, на них ссылаются из заметок — но они не узлы и не подчиняются схеме.
6. Один и тот же код на desktop и mobile.

### Не-цели (сознательно)

- Запрет обычных `[[wikilinks]]`. Ассоциативные ссылки остаются свободными — см. §3.
- Замена графа Obsidian. Мы добавляем типизированный слой поверх, а не отнимаем существующий.
- Поддержка чужих плагинов, которые двигают файлы мимо нас. Мы обнаружим нарушение постфактум и предложим починку, но не гарантируем перехват.

---

## 2. Ключевые решения (ADR)

| # | Решение | Почему | Отвергнутая альтернатива |
|---|---|---|---|
| ADR-1 | Иерархия хранится в **файловой системе**: папка + `_index.md` | В дереве каталогов цикл невыразим. Алгоритм проверки ацикличности не нужен вообще | `parent:` во frontmatter — циклы возможны, нужен рантайм-валидатор, нативный проводник остаётся плоским |
| ADR-2 | Родитель узла **вычисляется из пути**, frontmatter — только зеркало | Один источник правды. Расхождение = сигнал о постороннем вмешательстве, а не о поломке | Хранить `parent` как истину → два источника правды, гонки |
| ADR-3 | Собственный `ItemView` вместо патча нативного проводника | Официального API у проводника нет; патч ломается на апдейтах. Свой view стабилен и одинаков на мобилке | monkey-patch `file-explorer` |
| ADR-4 | Нативный проводник **прячется CSS-классом**, а не отсоединяется | Мгновенно обратимо, ничего не ломает у пользователя | `detachLeavesOfType('file-explorer')` |
| ADR-5 | Canvas-guard: **валидация файла** как основа, live-патч как опциональный ускоритель | Официального Canvas API нет. Файловый уровень не сломается никогда | Только monkey-patch — сломается на ближайшем релизе Obsidian |
| ADR-6 | Структурные и ассоциативные связи разделены | Позволяет быть строгим там, где надо, не воюя с природой Obsidian | Тотальный запрет ссылок «вверх» |
| ADR-7 | Строгость ограничена списком **управляемых корней** (`roots`) | Требование «можно и по-старому» | Строгость на весь vault |
| ADR-8 | Папка **без `_index.md` — не узел, а хранилище**, и её содержимое не обходится | Даёт обычные папки для картинок и кодовых проектов бесплатно, одним правилом. Спасает индекс от `node_modules` | Отдельный маркер-файл `.ns-assets`; список исключений в настройках |
| ADR-9 | Иерархия — **непрерывная цепочка от корня**. Узел, отрезанный папкой-хранилищем, не является узлом | Не нужно решать, что делать с `_index.md`, найденным внутри `assets/`. Он просто файл | Считать узлом любую папку с `_index.md` где угодно |

---

## 3. Две категории связей

Это центральная идея всего плагина.

**Структурная связь** — «этот узел является ребёнком того узла».
Ровно одна на узел. Материализована положением файла в дереве каталогов. Строго валидируется схемой уровней. Циклы невозможны.

**Ассоциативная связь** — обычная `[[wikilink]]`, ребро канваса, embed.
Сколько угодно, куда угодно, в том числе «вверх» и вбок. Не ограничивается.

Единственное пересечение: **file-нода внутри канваса** трактуется как структурная, если ссылается на себя или на предка — потому что визуально это выглядит как вложение и создаёт бесконечную рекурсию при раскрытии. Ссылка на соседа или на потомка — ассоциативная, разрешена (максимум пометка).

Из этого следует: запрещать ввод `[[родитель]]` в тексте **не нужно**. Это ассоциативная связь и она безобидна.

---

## 4. Модель данных

### 4.1 Раскладка в vault

```
Vault/
  Knowledge/                       ← строгое пространство (spaces.yaml, §16.2)
    Книга X/
      _index.md                    ← сам узел «Книга X», type: book
      01 Глава A/
        _index.md                  ← узел «Глава A», type: chapter
        01 Тема 1.md               ← лист, папки нет
        02 Тема 2/
          _index.md
          схема.canvas             ← ребёнок «Темы 2», kind: canvas
      02 Глава B/
        _index.md
        Обзор.canvas               ← лист-канвас
      Приложение.canvas            ← лист-канвас, ребёнок «Книги X»
  Inbox/                           ← НЕ управляемый, обычный Obsidian
```

**Инвариант контейнера:** узел, у которого есть дети, — это папка, содержащая `_index.md`. Узел без детей — обычный файл. Переход между состояниями (promote / demote) выполняет плагин автоматически, пользователь его не видит.

**Инвариант родителя:** родитель узла — это узел, определяемый ближайшей родительской папкой:

```
A/B/_index.md      → родитель: A/_index.md
A/B/тема.md        → родитель: A/B/_index.md
A/B/схема.canvas   → родитель: A/B/_index.md
A/_index.md где A ∈ roots → родитель: null (корень)
```

Никакой другой информации для построения дерева не требуется.

### 4.2 Frontmatter

Только в `.md`. Для `.canvas` метаданные хранятся в sidecar-карте плагина (`data.json`), т.к. JSONCanvas не имеет места под произвольные поля файла.

```yaml
---
ns-uid: 01J9F3KQ7T8VB2ZC4N6MRXA0PD
ns-type: chapter
ns-order: 20
ns-parent: 01J9F3KQ0000000000000000     # зеркало, не источник правды
---
```

- `ns-uid` — ULID. Нужен, чтобы переименования и перемещения не рвали внутренние ссылки плагина.
- `ns-parent` — **денормализация**. Читается только для диагностики: если не совпадает с вычисленным из пути — значит файл двигали в обход плагина. Это триггер валидатора, а не источник данных.
- Префикс `ns-` — чтобы не конфликтовать с чужими плагинами и будущими плагинами пользователя.

### 4.3 Классификация папок: узел или хранилище

Каждая папка внутри управляемого корня относится ровно к одному из двух классов, и признак ровно один:

| Класс | Признак | Роль |
|---|---|---|
| **Контейнер узла** | внутри лежит `_index.md` | Участвует в иерархии. Дети валидируются схемой |
| **Папка-хранилище** | `_index.md` отсутствует | Не узел. Обычная папка файловой системы |

Всё. Никаких маркер-файлов, никаких списков исключений, никаких соглашений об именах. Одно правило закрывает и вложения, и кодовые проекты, и архивы, и «просто картинки».

```
Знания/
  Docker/
    _index.md                    ← КОНТЕЙНЕР УЗЛА (type: chapter)
    01 Сети.md                   ← узел-лист
    02 Тома/
      _index.md                  ← КОНТЕЙНЕР УЗЛА
      схема.canvas               ← узел-лист
      изображения/               ← ХРАНИЛИЩЕ: нет _index.md
        volumes-diagram.png      ← просто файл, не узел
        bind-vs-volume.png
    compose-примеры/             ← ХРАНИЛИЩЕ
      docker-compose.yml
      README.md                  ← .md, но НЕ узел: лежит в хранилище
      nginx/
        default.conf
```

**Свойства папки-хранилища:**

1. **Не индексируется вглубь.** Плагин фиксирует сам факт её существования и на этом останавливается. Содержимое читается лениво — только когда пользователь раскрыл её в дереве. Это не оптимизация, а условие выживания: кодовый проект с `node_modules` — это десятки тысяч файлов, и рекурсивный обход убьёт и индекс, и телефон.
2. **Её содержимое не подчиняется ничему.** Любые файлы, любая вложенность, любые `.md` и `.canvas` внутри. Guard туда не смотрит, схема не применяется, uid не выдаются.
3. **Она — лист с точки зрения иерархии.** В дереве рисуется под своим родительским узлом, отдельной иконкой (папка, а не документ), разворачивается в обычный файловый список.
4. **Внутри неё узлов не бывает** (ADR-9). `_index.md`, оказавшийся в `изображения/подпапка/`, — просто файл с необычным именем. Цепочка узлов от корня прервана, значит поддерева нет.
5. **Ссылки на её файлы свободны.** `![[volumes-diagram.png]]` из любой заметки — обычная ассоциативная связь (§3). Никаких ограничений: картинку из соседней ветки вставлять можно.

**Риск и как с ним живём.** Пользователь создаёт папку `03 Сборка образов/` руками, собираясь сделать из неё главу, но `_index.md` не кладёт — и получает хранилище вместо узла, молча. Смягчение:

- Команда «**Превратить в узел**» в контекстном меню любой папки-хранилища (создаёт `_index.md` с корректным `ns-type` по глубине).
- Обратная — «**Превратить в хранилище**» (убирает `_index.md`, детей не трогает).
- Мягкая подсказка: если в папке-хранилище лежат `.md`-файлы с `ns-uid` во frontmatter, в дереве появляется ненавязчивый маркер «похоже, это должен быть узел» с кнопкой конвертации. Только подсказка, ничего не делаем автоматически.

**Скрытые папки.** Не показываются в дереве и не обходятся вообще: `.obsidian`, `.neuro`, `.git`, `.trash` и всё, начинающееся с точки, плюс настраиваемый список (`attachments` по умолчанию, если он совпадает с папкой вложений в настройках Obsidian).

**Честное ограничение про кодовые проекты.** Если положить реальный репозиторий внутрь vault, `.md`-файлы из него всё равно попадут в `metadataCache` самого Obsidian, в его поиск и в граф — плагин на это влиять не может, «Excluded files» в настройках Obsidian лишь понижает их в выдаче, но не исключает из индексации. Для больших проектов правильнее держать код вне vault и класть в хранилище ссылку или `.canvas` с описанием. Для «нескольких скриптов рядом с темой» проблемы нет.

### 4.4 Типы

```ts
// src/model/types.ts
export type NodeKind = 'note' | 'canvas';

export interface HNode {
  uid: string;
  /** путь до _index.md (контейнер) либо до самого файла (лист) */
  path: string;
  /** путь папки-контейнера; null у листа */
  folderPath: string | null;
  kind: NodeKind;
  title: string;
  /** 0 = корень управляемого дерева */
  depth: number;
  /** имя уровня из схемы: 'book' | 'chapter' | 'topic' | ... */
  typeName: string;
  parentUid: string | null;
  childUids: string[];
  order: number;
  /** зафиксированные нарушения — рисуются бейджем в дереве */
  violations: Violation[];
}
```

### 4.5 Схема уровней (настраиваемая)

```ts
// src/model/schema.ts
export interface LevelDef {
  name: string;               // 'chapter'
  label: string;              // 'Глава'
  icon: string;               // lucide id
  allowedChildren: string[];  // какие типы можно вложить
  allowedKinds: NodeKind[];   // note / canvas
  /** может ли узел этого типа быть контейнером */
  container: boolean;
}

export const DEFAULT_SCHEMA: LevelDef[] = [
  { name: 'book',    label: 'Книга', icon: 'book',       allowedChildren: ['chapter'], allowedKinds: ['note'],           container: true  },
  { name: 'chapter', label: 'Глава', icon: 'book-open',  allowedChildren: ['topic'],   allowedKinds: ['note', 'canvas'], container: true  },
  { name: 'topic',   label: 'Тема',  icon: 'file-text',  allowedChildren: ['topic'],   allowedKinds: ['note', 'canvas'], container: true  },
];
```

Схема лежит в настройках как редактируемый JSON. Это задел под остальные плагины пользователя: другой набор уровней = другая предметная модель без правки кода.

Тип узла определяется **позицией в дереве** (`depth` → `DEFAULT_SCHEMA[depth]`), а `ns-type` во frontmatter — снова зеркало для диагностики.

---

## 5. Структура репозитория

```
obsidian-neuro-structure/
├── manifest.json
├── package.json
├── tsconfig.json
├── esbuild.config.mjs
├── versions.json
├── styles.css
└── src/
    ├── main.ts                  # Plugin: onload/onunload, регистрация
    ├── settings.ts              # интерфейс настроек + SettingTab
    ├── model/
    │   ├── types.ts
    │   ├── schema.ts
    │   └── index-store.ts       # HierarchyIndex: построение и инкрем. апдейт дерева
    ├── ops/
    │   ├── create.ts            # createRoot, createChild
    │   ├── promote.ts           # файл ⇄ папка+_index.md
    │   ├── move.ts              # переподчинение
    │   └── reorder.ts           # ns-order и числовые префиксы
    ├── guard/
    │   ├── mutation-lock.ts     # подавление собственных событий
    │   ├── vault-guard.ts       # create/rename/delete → вердикт → реакция
    │   ├── canvas-guard.ts      # tier-1 файловый, tier-2 live-патч
    │   └── verdict.ts           # типы нарушений и автофиксы
    ├── ui/
    │   ├── tree-view.ts         # HierarchyView extends ItemView
    │   ├── tree-render.ts       # виртуализованный рендер
    │   ├── conflict-modal.ts
    │   └── move-modal.ts        # FuzzySuggestModal — мобильная замена drag&drop
    └── util/
        ├── ulid.ts
        ├── paths.ts             # normalizePath, isAncestor, dirname, basename
        └── debounce.ts
```

---

## 6. Индекс

```ts
// src/model/index-store.ts
export class HierarchyIndex {
  private byUid = new Map<string, HNode>();
  private byPath = new Map<string, string>();   // path -> uid
  private roots: string[] = [];

  /** Полная пересборка. Вызывается на layout-ready и по команде. */
  async rebuild(): Promise<void>;

  /** Инкрементальный апдейт по vault-событию. */
  async touch(path: string): Promise<void>;

  get(uid: string): HNode | null;
  byFilePath(path: string): HNode | null;
  children(uid: string): HNode[];
  ancestors(uid: string): HNode[];          // от родителя к корню
  isAncestorOf(a: string, b: string): boolean;
}
```

**Когда строим.** Не в `onload` — там vault ещё не готов. Правильно:

```ts
this.app.workspace.onLayoutReady(async () => {
  await this.index.rebuild();
  this.registerGuards();          // хуки вешаем ПОСЛЕ первой сборки
  this.view?.requestRender();
});
```

Хуки регистрируются после сборки индекса намеренно: иначе первые события прилетят в пустой индекс и породят ложные нарушения.

**Стоимость.** Обход `vault.getAllLoadedFiles()` — O(n) без чтения дисков. Frontmatter берём из `metadataCache.getFileCache(file)` (уже в памяти), **не** через `vault.read`. На vault 10k файлов это десятки миллисекунд даже на телефоне.

**Инкрементальность.** На `create`/`rename`/`delete` пересобираем только затронутое поддерево (родитель + его дети). Полный rebuild — только по команде «Пересобрать индекс иерархии» и на `metadataCache.on('resolved')` при первом запуске.

---

## 7. Операции

### 7.1 `promote` — файл становится контейнером

Ядро всей схемы. Вызывается автоматически, когда у листа появляется первый ребёнок.

```
Было:  A/B/Тема 2.md
Стало: A/B/Тема 2/_index.md
```

```ts
export async function promote(app: App, node: HNode, lock: MutationLock): Promise<HNode> {
  if (node.folderPath) return node;                       // уже контейнер
  const dir = dirname(node.path);
  const base = basename(node.path, extname(node.path));
  const folder = normalizePath(`${dir}/${base}`);

  if (app.vault.getAbstractFileByPath(folder)) throw new NsError('FOLDER_EXISTS', folder);

  return lock.withSuppressed(async () => {
    await app.vault.createFolder(folder);
    const file = app.vault.getFileByPath(node.path)!;
    // ВАЖНО: fileManager.renameFile, а не vault.rename —
    // первый чинит [[ссылки]] во всём vault, второй нет.
    await app.fileManager.renameFile(file, `${folder}/_index.md`);
    return /* реиндексированный узел */;
  });
}
```

**Каверзы:**
- `.canvas` тоже может стать контейнером: `схема.canvas` → `схема/_index.md` + `схема/схема.canvas`? Нет. Решение проще: **канвас всегда лист**. Если нужен канвас с детьми — родителем становится заметка, канвас лежит рядом с детьми. Это упрощает модель и соответствует реальной работе: канвас — это визуализация, а не контейнер. Настройка `canvasCanBeContainer: false` по умолчанию.
- `renameFile` асинхронен и порождает `rename`-событие. Обязательно внутри `MutationLock`.
- Имя папки может конфликтовать с существующей — отдаём ошибку в UI, не пытаемся угадать.

### 7.2 `demote` — контейнер снова становится листом

Опция `autoDemote` (по умолчанию **выключена**). Когда удалён последний ребёнок, папка `X/` с одним `_index.md` сворачивается обратно в `X.md`. Выключено по умолчанию, потому что пользователь обычно удаляет ребёнка временно, и мигающая структура раздражает.

### 7.3 `createChild`

```ts
export async function createChild(
  app: App, index: HierarchyIndex, parent: HNode,
  kind: NodeKind, title: string, lock: MutationLock
): Promise<HNode> {
  // 1. схема
  const childType = allowedChildType(parent.typeName);
  if (!childType) throw new NsError('LEAF_TYPE', parent.typeName);
  if (!levelDef(childType).allowedKinds.includes(kind)) throw new NsError('KIND_NOT_ALLOWED');

  // 2. родитель должен стать контейнером
  const container = parent.folderPath ? parent : await promote(app, parent, lock);

  // 3. путь
  const order = nextOrder(index.children(container.uid));
  const name  = settings.numberPrefix ? `${pad(order)} ${sanitize(title)}` : sanitize(title);
  const path  = uniquePath(app, `${container.folderPath}/${name}.${kind === 'canvas' ? 'canvas' : 'md'}`);

  // 4. содержимое
  const body = kind === 'canvas'
    ? JSON.stringify({ nodes: [], edges: [] }, null, '\t')
    : frontmatterBlock({ 'ns-uid': ulid(), 'ns-type': childType, 'ns-order': order,
                         'ns-parent': container.uid }) + `\n# ${title}\n`;

  return lock.withSuppressed(async () => {
    const file = await app.vault.create(path, body);
    await index.touch(file.path);
    return index.byFilePath(file.path)!;
  });
}
```

### 7.4 `move` — переподчинение

Единственное место, где вообще возможен разговор про цикл — и проверка занимает одну строку:

```ts
export function canMove(index: HierarchyIndex, node: HNode, newParent: HNode): Verdict {
  if (node.uid === newParent.uid)            return violation('SELF_PARENT');
  if (index.isAncestorOf(node.uid, newParent.uid))
                                             return violation('MOVE_INTO_DESCENDANT');
  const t = allowedChildType(newParent.typeName);
  if (!t)                                    return violation('PARENT_IS_LEAF_TYPE');
  if (!levelDef(t).allowedKinds.includes(node.kind)) return violation('KIND_NOT_ALLOWED');
  return ok();
}
```

`isAncestorOf` — сравнение префиксов пути, O(длины пути). Никаких обходов графа, никакого поиска циклов в глубину. Это и есть выгода от ADR-1.

Само перемещение: `fileManager.renameFile(folderOrFile, newPath)`. Obsidian перенесёт всё поддерево и починит ссылки.

---

## 8. Guard: перехват нарушений

### 8.1 MutationLock

Все наши собственные записи порождают vault-события, которые прилетят обратно в guard. Без подавления получим бесконечный цикл.

```ts
// src/guard/mutation-lock.ts
export class MutationLock {
  private depth = 0;
  get suppressed() { return this.depth > 0; }
  async withSuppressed<T>(fn: () => Promise<T>): Promise<T> {
    this.depth++;
    try { return await fn(); }
    finally { queueMicrotask(() => { this.depth--; }); }  // события приходят на след. тик
  }
}
```

`queueMicrotask` на разблокировке — не косметика: vault-события Obsidian доставляются асинхронно, и снятие флага синхронно в `finally` пропустит их в guard.

### 8.2 Хуки

```ts
private registerGuards() {
  const v = this.app.vault;

  this.registerEvent(v.on('rename', (file, oldPath) => {
    if (this.lock.suppressed) return;
    if (!this.inManagedRoot(file.path) && !this.inManagedRoot(oldPath)) return;
    this.enqueue(() => this.guard.onMoved(file, oldPath));
  }));

  this.registerEvent(v.on('create', (file) => {
    if (this.lock.suppressed) return;
    if (!this.inManagedRoot(file.path)) return;
    this.enqueue(() => this.guard.onCreated(file));
  }));

  this.registerEvent(v.on('delete', (file) => {
    if (this.lock.suppressed) return;
    this.enqueue(() => this.index.touch(dirname(file.path)));
  }));

  this.registerEvent(v.on('modify', (file) => {
    if (this.lock.suppressed) return;
    if (file instanceof TFile && file.extension === 'canvas') this.canvasCheck(file);
  }));
}
```

`enqueue` — последовательная очередь. Массовое перемещение папки порождает лавину событий; параллельная обработка приведёт к гонкам за один и тот же индекс.

### 8.3 Вердикты и реакции

```ts
export type ViolationCode =
  | 'SELF_PARENT' | 'MOVE_INTO_DESCENDANT'
  | 'DEPTH_EXCEEDED' | 'KIND_NOT_ALLOWED' | 'PARENT_IS_LEAF_TYPE'
  | 'ORPHAN_INDEX'            // _index.md без папки-родителя в дереве
  | 'CONTAINER_WITHOUT_INDEX' // папка с детьми, но без _index.md
  | 'CANVAS_SELF_REF' | 'CANVAS_ANCESTOR_REF';
```

Реакция задаётся настройкой `strictness`:

| Режим | Поведение |
|---|---|
| `off` | Guard выключен, работает только UI-дерево |
| `soft` | `Notice` + значок нарушения на узле в дереве (иконка, **не цвет** — см. §10.2). Ничего не двигаем |
| `strict` | Модалка: **[Исправить]** · **[Оставить, пометить исключением]** · **[Отменить действие]** |
| `hard` | Молча откатываем (`renameFile` обратно на `oldPath`) + `Notice` |

**По умолчанию `strict`.** Режим `hard` существует, но он опасен: молчаливый откат пользовательского действия — худший UX, который бывает, и его надо включать осознанно.

**Правило безопасности: guard никогда не удаляет пользовательский контент.** Максимум — перемещает обратно, или в `.neuro/attic/conflicts/` (чердак Нейромозга, §16 — своей второй свалки не заводим). Единственное исключение — удаление file-ноды из канваса (§9), и там удаляется ссылка, а не файл.

### 8.4 Известная дыра

Quick switcher, глобальный поиск, нативный проводник, сторонние плагины и Obsidian Sync могут менять структуру в обход нашего UI. Поэтому guard — не «фильтр на входе», а **страховочная сеть постфактум**. Это принципиальное ограничение платформы: Obsidian не предоставляет pre-commit хуков на файловые операции. Единственный частичный обход — monkey-patch `Vault.prototype.rename`, но он трогает все плагины сразу и не рекомендуется.

---

## 9. Canvas guard

### 9.1 Реальность

Официального Canvas API нет. Есть два входа:

- `.canvas` — открытый формат [JSONCanvas](https://jsoncanvas.org): `{ nodes: [...], edges: [...] }`, нода типа `file` имеет поле `file` с путём.
- Внутренности вью: `app.workspace.getLeavesOfType('canvas')[0].view.canvas` — недокументированно, без гарантий, но именно на этом живут Advanced Canvas и остальные canvas-плагины.

### 9.2 Tier 1 — файловая валидация (основа, всегда включена)

```ts
const check = debounce((f: TFile) => this.validateCanvas(f), 500, true);

async validateCanvas(file: TFile) {
  const removed: string[] = [];

  await this.lock.withSuppressed(() => this.app.vault.process(file, (raw) => {
    let data: CanvasData;
    try { data = JSON.parse(raw); }
    catch { return raw; }                    // битый JSON не трогаем никогда

    const bad = new Set<string>();
    for (const n of data.nodes) {
      if (n.type !== 'file' || !n.file) continue;
      if (n.file === file.path) { bad.add(n.id); removed.push(n.file); continue; }
      if (this.index.isAncestorOfPath(n.file, file.path)) { bad.add(n.id); removed.push(n.file); }
    }
    if (!bad.size) return raw;

    data.nodes = data.nodes.filter(n => !bad.has(n.id));
    data.edges = data.edges.filter(e => !bad.has(e.fromNode) && !bad.has(e.toNode));
    return JSON.stringify(data, null, '\t');
  }));

  if (removed.length) {
    new Notice(`Нарушение иерархии — убрано из канваса:\n${removed.join('\n')}`, 6000);
    await this.reloadOpenCanvas(file);
  }
}
```

`vault.process` вместо `read` + `modify` — атомарный read-modify-write, защищает от потери правок при одновременной записи.

**Критическая каверза.** Если канвас открыт, у его вью в памяти своя копия данных, и следующее действие пользователя перезапишет файл нашей правкой наружу. Отсюда `reloadOpenCanvas`:

```ts
private async reloadOpenCanvas(file: TFile) {
  for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
    const view: any = leaf.view;
    if (view?.file?.path !== file.path) continue;
    // недокументированно; обёрнуто в try — при отсутствии просто просим перезайти
    try { await view.setViewData?.(await this.app.vault.read(file), true); }
    catch { new Notice('Переоткройте канвас, чтобы увидеть исправление'); }
  }
}
```

### 9.3 Tier 2 — live-патч (опционально, `canvasGuard: 'live'`)

Мгновенная блокировка в момент добавления ноды, без мигания.

```ts
import { around } from 'monkey-around';

private tryPatchCanvas(): boolean {
  const leaf = this.app.workspace.getLeavesOfType('canvas')[0];
  const canvas: any = (leaf?.view as any)?.canvas;
  if (!canvas || typeof canvas.createFileNode !== 'function') return false;   // feature detection

  const guard = this;
  this.register(around(Object.getPrototypeOf(canvas), {
    createFileNode(old: any) {
      return function (this: any, opts: any) {
        const target = opts?.file?.path;
        const self   = this?.view?.file?.path;
        if (target && self && guard.index.isSelfOrAncestorPath(target, self)) {
          new Notice('Нельзя вложить канвас в самого себя или в родителя');
          return null;
        }
        return old.call(this, opts);
      };
    },
  }));
  return true;
}
```

**Правила обращения с tier 2:**
- Патч ставится лениво, при первом открытии канваса (`workspace.on('active-leaf-change')`), а не в `onload` — до открытия канваса прототипа не существует.
- Обязательный feature-detect. Метода нет → тихо остаёмся на tier 1, **никаких ошибок пользователю**.
- Патч никогда не является единственной защитой. Tier 1 работает всегда, даже когда tier 2 включён.
- `this.register(around(...))` — `around` возвращает функцию отмены, Obsidian вызовет её на выгрузке плагина. Без этого патч переживёт отключение плагина.

`createFileNode` — не единственный путь добавления ноды (есть drag&drop, вставка, импорт данных). Поэтому tier 2 — ускоритель, а не гарантия.

---

## 10. UI: собственное дерево

### 10.1 View

```ts
export const VIEW_TYPE_NS = 'neuro-structure-tree';

export class HierarchyView extends ItemView {
  getViewType()   { return VIEW_TYPE_NS; }
  getDisplayText(){ return 'Иерархия'; }
  getIcon()       { return 'list-tree'; }
  async onOpen()  { this.contentEl.addClass('ns-tree'); this.requestRender(); }
}
```

Регистрация и открытие:

```ts
this.registerView(VIEW_TYPE_NS, (leaf) => new HierarchyView(leaf, this));
this.addRibbonIcon('list-tree', 'Иерархия', () => this.activateView());

async activateView() {
  const { workspace } = this.app;
  let leaf = workspace.getLeavesOfType(VIEW_TYPE_NS)[0];
  if (!leaf) {
    leaf = workspace.getLeftLeaf(false)!;
    await leaf.setViewState({ type: VIEW_TYPE_NS, active: true });
  }
  workspace.revealLeaf(leaf);
}
```

### 10.2 Рендер

- Плоский массив видимых узлов (свёрнутые поддеревья исключены), отступ по `depth`.
- Виртуализация при > 500 видимых строк. На мобилке порог ниже — 200.
- Реализация — **компонент Svelte 5**, а не голый DOM: дерево — это состояние (раскрытие, выделение, drag, бейджи зон и свежести), и на ручном DOM оно развалится. Совпадает с решением по стеку в ТЗ Нейромозга §15.
- Плоский массив видимых узлов (свёрнутые поддеревья исключены), отступ по `depth`.
- Виртуализация при > 500 видимых строк. На мобилке порог ниже — 200.
- Строка: `[chevron] [иконка типа/kind] Заголовок [метка зоны] [значок свежести] [значок нарушения]`.
- Контейнер (`.md` + папка) и лист рисуются одинаково по стилю — разница только в chevron. Это ровно то, чего не хватает в нативном проводнике: заметка и её дети выглядят как узел и поддерево, а не как два соседних элемента.
- Канвас-ребёнок заметки рисуется **под** ней с отступом. Именно эта проблема была в исходном скриншоте.
- Папка-хранилище (§4.3) — иконка папки, разворачивается в плоский файловый список, содержимое подгружается лениво при первом раскрытии.
- Дебаунс рендера 50 мс — при массовых операциях перерисовываем один раз.

**Жёсткое правило по цвету.** В Нейромозге «цвет = зона, и только зона» (ТЗ §14): четыре цвета зарезервированы под `local / sync / shared / public`, песочный — под устаревание. Значит **нарушение иерархии цветом обозначать нельзя** — иначе пользователь перестанет читать цвет как зону. Нарушение = иконка-предупреждение слева от метки зоны, плюс подсказка при наведении/долгом нажатии. Это ограничение принято сознательно и не обсуждается на уровне реализации.

### 10.3 Взаимодействие

| Действие | Desktop | Mobile |
|---|---|---|
| Открыть | клик | тап |
| Меню узла | правый клик | долгое нажатие |
| Создать ребёнка | кнопка `+` на hover | пункт меню |
| Переместить | HTML5 drag&drop | **`MoveModal`** (FuzzySuggestModal со списком допустимых родителей) |
| Переименовать | F2 / меню | меню |

Drag&drop на тач-экранах ненадёжен и конфликтует со скроллом. Поэтому мобильное перемещение — через модалку выбора родителя, где список уже отфильтрован по `canMove()`: недопустимые родители просто не показываются. Это лучше, чем показать и потом отказать.

### 10.4 Скрытие нативного проводника

```ts
// setting hideNativeExplorer
document.body.toggleClass('ns-hide-native-explorer', on);
```

```css
/* styles.css */
body.ns-hide-native-explorer .workspace-leaf-content[data-type="file-explorer"] { display: none; }
body.ns-hide-native-explorer .workspace-tab-header[data-type="file-explorer"]   { display: none; }
```

Обратимо мгновенно, ничего не отсоединяет, ничего не ломает при выгрузке плагина (класс снимается в `onunload`).

### 10.5 Оглавление детей в `_index.md` (опционально)

Чтобы структура была видна и в самом тексте, и в графе Obsidian, плагин может поддерживать управляемый блок:

```markdown
%% ns:children %%
- [[01 Глава A]]
- [[02 Глава B]]
%% /ns:children %%
```

Блок перегенерируется при изменении состава детей (через `vault.process`, внутри `MutationLock`). Даёт нативную навигацию и корректный граф, не требуя от пользователя ручной работы. Настройка `generateChildrenBlock`, по умолчанию **выключено** — включать после того, как ядро стабилизировано.

---

## 11. Мобильная совместимость

Чек-лист, нарушение любого пункта = плагин не запустится на телефоне:

- `manifest.json`: `"isDesktopOnly": false`, `"minAppVersion"` выставить реалистично (проверить на актуальной версии Obsidian перед публикацией).
- **Ни одного** `require('fs' | 'path' | 'os' | 'child_process' | 'electron')`. Никаких `process.*`. Никаких `__dirname`.
- Пути — только строки с разделителем `/`, через `normalizePath()`. Собственные `dirname`/`basename`/`extname` в `util/paths.ts`, не из `node:path`.
- Низкоуровневый доступ к диску — только `app.vault.adapter`.
- Ветвление UI через `Platform.isMobile` / `Platform.isPhone` / `Platform.isTablet`.
- Тач-таргеты ≥ 44 px. Всё, что доступно только по `:hover`, продублировать в контекстном меню.
- Индекс строить в `onLayoutReady`, не в `onload`.
- Проверить сборку: esbuild `format: 'cjs'`, `platform: 'browser'`, `external: ['obsidian', 'electron', '@codemirror/*', ...]`.

Отладка на мобилке: подключить телефон и смотреть логи через remote debugging, либо временный `Notice`-логгер. Полноценной консоли на iOS нет — закладывать это в план работ.

---

## 12. Настройки

> **Частично отменено в §16.2.** Пер-пространственные настройки (`roots`, `schema`, `strictness`, `canvasCanBeContainer`, `numberPrefix`) переезжают в `.neuro/spaces.yaml`. Ниже остаётся то, что действительно глобально; блок сохранён целиком для истории решения.

```ts
export interface NsSettings {
  roots: string[];                 // ← отменено, см. §16.2
  indexFileName: string;           // '_index.md'
  schema: LevelDef[];
  strictness: 'off' | 'soft' | 'strict' | 'hard';
  canvasGuard: 'off' | 'file' | 'live';
  canvasCanBeContainer: boolean;   // false
  autoPromote: boolean;            // true
  autoDemote: boolean;             // false
  numberPrefix: boolean;           // true — '01 Глава A'
  hideNativeExplorer: boolean;     // false
  generateChildrenBlock: boolean;  // false
  exceptions: string[];            // uid узлов, помеченных «оставить как есть»
}
```

Ключевой принцип сохраняется независимо от того, где лежат настройки: **пока ни одно пространство не объявлено строгим, плагин ничего не запрещает** — он просто даёт дерево. Это буквально выполняет требование «никто не запрещает использовать по-старому»: строгость включается для конкретного пространства, весь остальной vault остаётся классическим Obsidian.

Глобальными остаются только `indexFileName`, `canvasGuard`, `autoPromote`, `autoDemote`, `hideNativeExplorer`, `generateChildrenBlock`, `hiddenFolders` и `exceptions`.

---

## 13. Риски

| Риск | Вероятность | Смягчение |
|---|---|---|
| Obsidian меняет внутренности canvas → tier 2 ломается | высокая | Feature-detect + tier 1 как основа. Ломается ускорение, не функция |
| `view.setViewData` у канваса исчезает | средняя | try/catch → Notice «переоткройте канвас» |
| Массовое перемещение папки порождает лавину событий | высокая | Последовательная очередь + дебаунс + `MutationLock` |
| Obsidian Sync приносит чужие изменения структуры | средняя | Guard постфактум, режим `soft` для синхронизируемых vault |
| `promote` падает на полпути (папка создана, файл не перенесён) | низкая | Проверка `getAbstractFileByPath` до начала; при ошибке — удалить созданную пустую папку в `catch` |
| Пользователь потерял файлы из-за автофикса | низкая, но критичная | Guard никогда не удаляет; только перемещает. Конфликты — в `.neuro/attic/conflicts/` |
| Медленный старт на большом vault на телефоне | средняя | Индекс из `metadataCache`, без чтения файлов; ленивое построение |
| Конфликт с другими плагинами проводника | средняя | Скрытие нативного проводника — опция, не умолчание |

---

## 14. Дорожная карта

**M0 — каркас (0.5 дня)**
Репозиторий, TypeScript + esbuild, `manifest.json` с `isDesktopOnly: false`, пустой плагин, hot-reload в тестовом vault.

**M1 — модель и индекс (2 дня)**
`types.ts`, `schema.ts`, `HierarchyIndex.rebuild/touch`, `util/paths.ts`, ULID, классификация папок (§4.3) с ленивым обходом хранилищ. Команда «Пересобрать индекс». Проверка: индекс корректно строится на тестовом vault со всеми крайними случаями, включая кодовый проект внутри узла.

**M2 — дерево (2–3 дня)**
`HierarchyView` на Svelte 5, рендер с настоящей вложенностью, chevron, иконки, папки-хранилища с ленивым раскрытием, открытие узла, контекстное меню. Скрытие нативного проводника. **После M2 исходная проблема из скриншота решена** — заметка и вложенный в неё канвас наконец выглядят как узел и ребёнок.

**M3 — операции (2 дня)**
`createChild`, `promote`, `move` + `MoveModal`, `reorder`. `MutationLock`. Числовые префиксы.

**M4 — guard (2 дня)**
`vault-guard`, вердикты, режимы строгости, `ConflictModal`, бейджи нарушений в дереве, `.neuro/attic/conflicts/`.

**M5 — canvas guard (1–2 дня)**
Tier 1 полностью. Tier 2 за флагом, с feature-detect.

**M6 — полировка (1–2 дня)**
Настройки, мобильное тестирование на реальном устройстве, README, `versions.json`.

Итого ≈ 10–13 рабочих дней до устойчивой личной версии. До публикации в community-каталоге — плюс время на ревью Obsidian.

---

## 15. Тестирование

**Юнит-тесты (vitest, без Obsidian).** Вся чистая логика вынесена так, чтобы не зависеть от API: `util/paths.ts`, `schema.ts` (`allowedChildType`, `canMove`), парсинг и фильтрация `CanvasData`, `isAncestorOf`. Это ~70% багов и они ловятся дёшево.

**Ручной чек-лист на тестовом vault** — интеграцию с Obsidian мокать невыгодно:

1. Создать книгу → главу → тему. Проверить, что глава автоматически стала папкой с `_index.md`.
2. Переместить главу внутрь её собственной темы → отказ `MOVE_INTO_DESCENDANT`.
3. Перетащить папку главы в нативном проводнике в чужое место → guard ловит и предлагает починку.
4. В канвас `A/B/схема.canvas` добавить сам этот канвас → нода исчезает, `Notice`.
5. В тот же канвас добавить `A/B/_index.md` (родителя) → нода исчезает.
6. В тот же канвас добавить `A/_index.md` (деда) → нода исчезает.
7. В тот же канвас добавить соседнюю тему → **остаётся** (ассоциативная связь).
8. Удалить последнего ребёнка при `autoDemote: false` → папка остаётся, ошибок нет.
9. Переименовать узел → `[[ссылки]]` во всём vault починены (проверка, что использовался `fileManager.renameFile`).
10. Выключить плагин → нативный проводник вернулся, структура файлов не пострадала, vault читается обычным Obsidian.
11. Открыть тот же vault на телефоне → дерево строится, перемещение через модалку работает.
12. Битый `.canvas` (обрезанный JSON) → плагин его не трогает и не падает.
13. Создать внутри темы папку `изображения/` без `_index.md`, положить туда PNG → в дереве папка, файлы видны, guard молчит, `![[картинка.png]]` из соседней ветки работает.
14. Положить внутрь той же папки `_index.md` и вложенную папку → узлами **не** становятся (ADR-9), дерево не меняется.
15. Положить в узел кодовый проект с `node_modules` (десятки тысяч файлов) → пересборка индекса не замедляется, папка не обходится до раскрытия.
16. «Превратить в узел» на папке-хранилище → появляется `_index.md` с корректным `ns-type`, ветка встаёт в иерархию; обратная операция возвращает как было.

Пункт 10 — приёмочный: **структура должна оставаться валидным Obsidian-vault'ом без плагина.** Это прямое следствие ADR-1 и главная причина хранить иерархию в файловой системе.

---

## 16. Стыковка с архитектурой «Нейромозга»

Плагин иерархии — не отдельный продукт, а первый слой Нейромозга. Отсюда семь точек соединения; четыре из них меняют решения, принятые выше.

### 16.1 Кажущееся противоречие, которого нет

ТЗ §05 говорит: «Жёсткой структуры нет», PARA сносится целиком, обязательна ровно одна папка `00_Inbox`. Это выглядит как прямое отрицание строгой иерархии — но отрицаются **разные вещи**.

ТЗ отвергает **навязанную рубрикацию**: чужую систему категорий, которая разваливается на второй месяц, потому что у каждого своя картина мира. Плагин вводит **структурную дисциплину**: правило о том, как узлы вкладываются друг в друга, безотносительно того, как они называются и о чём они.

Одно про содержание, другое про форму. Совместимы полностью — при одном условии: строгость должна быть **свойством пространства**, а не глобальным режимом. Пространство «Знания/Книги» строгое, «Дом» и `00_Inbox` — свободные.

### 16.2 `spaces.yaml` вместо собственных настроек

Настройка `roots` из §12 отменяется. Схема иерархии переезжает в существующий файл Нейромозга:

```yaml
# .neuro/spaces.yaml
spaces:
  - path: "Знания/Книги"
    zone: sync
    structure:                      # ← новый блок, читает плагин иерархии
      mode: strict                  # off | soft | strict | hard
      levels: [book, chapter, topic]
      canvas_container: false
      number_prefix: true

  - path: "Работа"
    zone: sync
    ai: { cloud_models: false }
    # блока structure нет → пространство свободное, guard молчит

  - path: "Дом"
    zone: local
```

Почему так, а не своими настройками: один файл описывает пространство целиком — его зону, правила ИИ, свежесть и теперь структуру. Два конкурирующих места для «настроек папки» — это гарантированное расхождение через полгода.

`00_Inbox` **никогда не строгий**, вне зависимости от конфигурации: это плоская точка входа, за ней следит конвейер разбора. Захардкожено.

### 16.3 `.neuro/` — служебные данные

- Кэш индекса иерархии → `.neuro/index/hierarchy.json`, а не `data.json` плагина. Рядом с векторным индексом и FTS, под теми же правилами «не синхронизируется».
- Конфликты guard → `.neuro/attic/conflicts/`. Чердак уже есть, второй свалки не заводим.
- Действия guard (что откатили, что починили) → `.neuro/journal/`, тем же форматом, что журнал ИИ и синхронизации. Один журнал на систему.

### 16.4 Интеграция с конвейером разбора

Конвейер предлагает классификацию вида `02_Knowledge / Programming / Сеть` и по «Принять» перемещает заметку из `00_Inbox`. Если целевое пространство строгое, это перемещение **обязано** идти через `ops/move.ts`, а не через голый `fileManager.renameFile` — иначе ИИ будет штатно создавать нарушения, которые guard будет штатно откатывать.

Следствие для API: `HierarchyIndex` и `ops/` должны экспортироваться наружу как библиотека, а не быть приватными для UI. Конвейеру нужны две вещи:

```ts
/** Куда законно положить узел такого типа? Для подсказок ИИ. */
suggestParents(kind: NodeKind, typeHint?: string): HNode[];

/** Единая точка перемещения. Возвращает вердикт, не бросает. */
placeNode(file: TFile, parent: HNode): Promise<Verdict>;
```

Это же требование делает `src/model/` кандидатом на отдельный npm-пакет — им будут пользоваться и MCP-серверы (§16.6).

### 16.5 Иерархия и публикация

**Решено: вариант C.** Что происходит при «Поделиться» с узлом-контейнером:

| Вариант | Поведение | Оценка |
|---|---|---|
| A. Только сам узел | Уходит `_index.md`, дети остаются дома | Просто, предсказуемо. Но получатель видит оглавление с мёртвыми ссылками |
| B. Узел с поддеревом | Уходит вся ветка | Ожидаемо для «поделиться главой». Риск: одна приватная тема глубоко внутри уезжает незаметно |
| C. Узел + выбор детей в диалоге | Дерево с чекбоксами в диалоге публикации | Больше работы, но соответствует принципу ТЗ «видно всё, что уйдёт» |

Обоснование: ТЗ §01 прямо чинит ровно эту ошибку v1.0 — публикация не должна быть операцией, последствия которой не видны на экране. Диалог публикации и так показывает вырезанные блоки и обезличенные ссылки; дерево детей с чекбоксами встраивается туда естественно. Вариант B остаётся кнопкой «выбрать всё», вариант A — состоянием «снять все галочки».

**Что из этого следует для реализации:**

1. **Снапшот фильтрует оглавление.** Блок `%% ns:children %%` (§10.5) при публикации перестраивается по составу снапшота, а не копируется как есть. Иначе оглавление опубликованной главы выдаст названия приватных тем — та самая утечка структуры, которую чинит ТЗ §01.
2. **Дефолт галочек — по зоне, а не «всё включено».** Ребёнок с `zone: local` изначально снят и помечен: «останется дома». Ребёнок в той же зоне, что и родитель, — отмечен. Согласие по умолчанию не должно быть согласием на большее, чем человек уже разрешил.
3. **Выбор ребёнка тянет за собой предков внутри снапшота.** Нельзя опубликовать тему, не опубликовав её главу, — иначе у получателя узел без родителя, и хлебные крошки рвутся. UI ставит галочки предков автоматически и не даёт их снять.
4. **Обратная операция — тоже поддерево.** «Отозвать публикацию» с контейнера предлагает тот же экран выбора; по умолчанию отзывается вся опубликованная ветка.
5. **Счётчик в сводке диалога.** К существующим «вырезано блоков / ссылок обезличено / секретов найдено» добавляется «узлов уходит: N из M».

`HierarchyIndex` для этого экспортирует одну функцию:

```ts
/** Поддерево для диалога публикации: узел, его потомки, зоны и предвыбор. */
publishTree(root: HNode): PublishNode[];
```

### 16.6 Иерархия как инструмент MCP

Четыре MCP-сервера получают структуру бесплатно, если `HierarchyIndex` вынесен в библиотеку. Полезные инструменты сверх поиска:

- `hierarchy_path(note)` — хлебные крошки «Книга → Глава → Тема». Дешёвый и очень качественный контекст для ответа модели: она понимает, *где* в базе знание, а не только *что* в нём.
- `hierarchy_children(node)` / `hierarchy_siblings(note)` — обход ветки без векторного поиска.
- `hierarchy_suggest_place(text)` — куда положить новое.

ACL по зонам при этом никуда не девается: инструмент отдаёт только узлы из разрешённых зон, фильтрация — на уровне кода сервера, как требует ТЗ §13.

### 16.7 Зоны в дереве

`HNode` дополняется полями, которые плагин иерархии **читает, но не вычисляет** — их владелец другой слой:

```ts
zone: 'local' | 'sync' | 'shared' | 'public';   // из frontmatter/spaces.yaml
freshness: 'fresh' | 'aging' | 'stale';         // из слоя актуальности
```

Дерево — единственное место, где вся база видна разом, поэтому именно оно должно показывать зону и свежесть. Это, кстати, второй аргумент против Notebook Navigator: чужой проводник этих меток не покажет никогда.

**Порядок работ.** Всё из §16 — интеграционное и делается после того, как ядро (M1–M5) работает. Единственное, что надо заложить **сразу**: `src/model/` без единой зависимости от UI и от `App`, кроме передаваемого аргументом. Иначе вынести его в библиотеку потом будет дороже, чем написать заново.

---

## Приложение A. Справочник API со статусом стабильности

| API | Статус | Назначение |
|---|---|---|
| `Plugin.registerView / addCommand / addSettingTab / registerEvent / register` | стабильно | Каркас |
| `Vault.create / createFolder / process / read / cachedRead / rename / delete / trash` | стабильно | Файловые операции |
| `Vault.getAbstractFileByPath / getFileByPath / getFolderByPath / getAllLoadedFiles` | стабильно | Доступ к дереву файлов |
| `Vault.on('create' \| 'modify' \| 'delete' \| 'rename')` | стабильно | Хуки guard |
| `FileManager.renameFile` | стабильно | Перемещение **с починкой ссылок** — всегда предпочитать `vault.rename` |
| `FileManager.processFrontMatter` | стабильно | Правка frontmatter без ручного парсинга YAML |
| `FileManager.generateMarkdownLink` | стабильно | Генерация ссылок по настройкам vault |
| `MetadataCache.getFileCache / getFirstLinkpathDest` | стабильно | Чтение frontmatter и разрешение ссылок |
| `MetadataCache.resolvedLinks / unresolvedLinks` | стабильно | Анализ ассоциативных связей |
| `MetadataCache.on('changed' \| 'deleted' \| 'resolved')` | стабильно | Реакция на индексацию |
| `Workspace.onLayoutReady / getLeavesOfType / getLeftLeaf / revealLeaf` | стабильно | Управление вью |
| `ItemView`, `Modal`, `FuzzySuggestModal`, `Notice`, `Menu` | стабильно | UI |
| `TFile`, `TFolder`, `TAbstractFile`, `normalizePath`, `Platform`, `debounce` | стабильно | Базовые типы и утилиты (`debounce` экспортируется самим `obsidian`, свой писать не нужно) |
| `leaf.view.canvas` (`nodes`, `edges`, `createFileNode`, `requestSave`, `getData`, `setData`) | **недокументировано** | Tier 2 canvas guard. Только за флагом, только с feature-detect |
| `view.setViewData(data, clear)` для канваса | **недокументировано** | Перезагрузка открытого канваса после правки файла |
| `monkey-around` (`around`) | сторонняя библиотека | Патчинг. Всегда через `this.register(around(...))` |
| `EditorState.transactionFilter` (CodeMirror 6) | стабильно, но не рекомендуется здесь | Блокировка ввода. Ломает вставку и undo — в v1 не используем |

---

## Приложение B. Что осталось за рамками v1

- Автоматическая генерация оглавлений и хлебных крошек в тексте (`generateChildrenBlock` — есть, но выключено).
- Экспорт поддерева в один документ (напрашивается как отдельный плагин — «книга» же).
- Интеграция с Bases.
- Кастомный graph view, показывающий только структурные связи.
- Массовая миграция существующего плоского vault в иерархию (пока — вручную + `move`).

Пункты 2 и 4 — хорошие кандидаты на второй и третий плагины из планируемой серии, и оба смогут переиспользовать `HierarchyIndex` как общую библиотеку. Стоит с самого начала держать `src/model/` без зависимостей от UI, чтобы его можно было вынести в отдельный пакет.
