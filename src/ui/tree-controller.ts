/**
 * §10.2–10.3 — состояние и поведение дерева.
 *
 * Компонент Svelte занимается только отрисовкой; вся работа с vault собрана
 * здесь, чтобы шаблон оставался читаемым и тестируемым глазами.
 */
import { Menu, Notice, Platform } from 'obsidian';
import type { HNode, NodeKind, StorageFolder, Zone, Freshness } from '../model/types';
import { FOLDER_ICON, FOLDER_ICON_OPEN, docForm, effectiveIcon } from '../model/forms';
import { languageFor } from '../model/code-languages';
import {
  MATCH_LABELS,
  dayEnd,
  dayStart,
  emptyQuery,
  isActive,
  matchNode,
  sinceFromDays,
  type TreeQuery,
} from '../model/query';
import { DEFAULT_SORT, ROOT_SCOPE, SORT_OPTIONS, isSortMode, sortItems, type SortMode } from '../model/sort';
import { LABEL_COLORS, effectiveLabel, labelColor } from '../model/labels';
import { basename, dirname, extname, isInside, joinPath, normalizePath, stem } from '../util/paths';
import { isEditableTarget } from './dom';
import { loadTreeState, saveTreeState } from '../plugin/local-state';
import type NeuroStructurePlugin from '../main';
import type { CreateTarget } from '../main';

interface RowBase {
  depth: number;
  path: string;
  title: string;
  icon: string;
  tooltip: string;
  /** Можно ли создать что-то внутри этой строки — рисуется кнопкой «+». */
  canAdd?: boolean;
  /** Почему строка попала в выдачу поиска: «в названии», «в тексте»… */
  match?: string;
  /** Цветная метка: единственное, что красит строку в дереве. */
  label?: string;
  /** Цвет названия и иконки — отдельная ось от метки. */
  titleColor?: string;
  /**
   * Правая приглушённая подпись, появляется при наведении.
   * Раньше здесь висела метка уровня («Книга», «Глава») — она повторяла то,
   * что и так видно по вложенности, и ничего не говорила о содержимом.
   * Теперь это короткое описание узла.
   */
  subtitle?: string;
}

export interface NodeRow extends RowBase {
  type: 'node';
  uid: string;
  kind: NodeKind;
  hasChildren: boolean;
  expanded: boolean;
  violations: string[];
  zone?: Zone;
  freshness?: Freshness;
}

export interface StorageRow extends RowBase {
  type: 'storage';
  expanded: boolean;
  looksLikeNode: boolean;
  parentUid: string;
  /** У вложенных папок внутри хранилища своих метаданных нет. */
  managed: boolean;
}

export interface FileRow extends RowBase {
  type: 'file';
}

export type Row = NodeRow | StorageRow | FileRow;

type Listener = (rows: Row[], activePath: string | null) => void;

/** Иконка файла в дереве. Код узнаётся по карте языков — отдельный список не нужен. */
function fileIcon(path: string): string {
  const ext = extname(path).toLowerCase();
  if (FILE_ICONS[ext]) return FILE_ICONS[ext];
  return languageFor(ext) ? 'file-code' : 'file';
}

const FILE_ICONS: Record<string, string> = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.webp': 'image',
  '.pdf': 'file-text',
  '.canvas': 'layout-dashboard',
  '.md': 'file',
  '.mp3': 'audio-lines',
  '.mp4': 'clapperboard',
};

export class TreeController {
  private listeners = new Set<Listener>();
  private expandedNodes = new Set<string>();
  private expandedStorages = new Set<string>();
  private renderTimer: number | null = null;
  private activePath: string | null = null;
  /**
   * Куда создаёт кнопка «+» в шапке. Без этого было неочевидно, что она
   * всегда бьёт в корень пространства, а не в то, что человек только что открыл.
   */
  private selected: CreateTarget = { type: 'space' };

  /** Активный поиск и фильтры. Пока пусто — дерево обычное. */
  private query: TreeQuery = emptyQuery();
  /** Пути, у которых совпадение нашлось внутри текста. Считается асинхронно. */
  private contentHits = new Set<string>();
  private searchToken = 0;
  /**
   * Содержимое папок, которого нет в vault: файлы с точки. Читается лениво
   * через adapter и только когда включён показ скрытого.
   */
  private hiddenCache = new Map<string, { path: string; isFolder: boolean }[]>();
  private hiddenPending = new Set<string>();

  /** §10.2 — тач-таргеты ≥ 44 px на мобилке (§11). */
  readonly rowHeight = Platform.isMobile ? 44 : 26;
  /** Виртуализация при >500 строк; на мобилке порог ниже — 200 (§10.2). */
  readonly virtualizeThreshold = Platform.isMobile ? 200 : 500;

  constructor(private plugin: NeuroStructurePlugin) {
    const stored = loadTreeState(plugin.app);
    this.expandedNodes = new Set(stored.nodes);
    this.expandedStorages = new Set(stored.storages);
    /*
     * Миграция из data.json: раскрытие раньше жило в настройках и уезжало в
     * синхронизацию. Переносим один раз и вычищаем — поле остаётся только
     * ради старых копий файла.
     */
    if (stored.nodes.length === 0 && plugin.settings.expanded.length > 0) {
      this.expandedNodes = new Set(plugin.settings.expanded);
      this.persistExpanded();
      plugin.settings.expanded = [];
      void plugin.persist();
    }
  }

  // ────────────────────────── поиск и фильтры ──────────────────────────

  getQuery(): TreeQuery {
    return this.query;
  }

  queryActive(): boolean {
    return isActive(this.query);
  }

  setQueryText(text: string, strict: boolean): void {
    this.query = { ...this.query, text, strict };
    void this.refreshContentHits();
    this.renderNow();
  }

  toggleTag(tag: string): void {
    const tags = this.query.tags.includes(tag)
      ? this.query.tags.filter((t) => t !== tag)
      : [...this.query.tags, tag];
    this.query = { ...this.query, tags };
    this.renderNow();
  }

  setSinceDays(days: number | null): void {
    // Готовый диапазон задаёт только нижнюю границу и снимает ручную верхнюю.
    this.query = { ...this.query, since: sinceFromDays(days), until: null };
    this.renderNow();
  }

  /** Произвольный диапазон из полей «от» и «до». Пустое поле — граница снята. */
  setDateRange(from: string, to: string): void {
    this.query = { ...this.query, since: dayStart(from), until: dayEnd(to) };
    this.renderNow();
  }

  clearQuery(): void {
    this.query = emptyQuery();
    this.contentHits.clear();
    this.renderNow();
  }

  sortMode(): SortMode {
    return this.sortFor(this.sortScope());
  }

  /** Показаны ли скрытые файлы — кнопка-глаз в шапке. */
  hiddenShown(): boolean {
    return this.plugin.settings.showHidden === true;
  }

  toggleHidden(): void {
    this.plugin.settings.showHidden = !this.plugin.settings.showHidden;
    void this.plugin.persist();
    this.hiddenCache.clear();
    this.hiddenPending.clear();
    this.renderNow();
  }

  /**
   * Скрытое содержимое папки. Первый вызов возвращает пустой список и заводит
   * чтение с диска — рендер обязан оставаться синхронным.
   */
  private hiddenIn(folderPath: string): { path: string; isFolder: boolean }[] {
    if (!this.plugin.settings.showHidden) return [];
    const cached = this.hiddenCache.get(folderPath);
    if (cached) return cached;
    if (this.hiddenPending.has(folderPath)) return [];

    this.hiddenPending.add(folderPath);
    void this.plugin.listHidden(folderPath).then((entries) => {
      this.hiddenPending.delete(folderPath);
      this.hiddenCache.set(folderPath, entries);
      if (entries.length > 0) this.renderNow();
    });
    return [];
  }

  /**
   * Цвет строки — две независимые оси.
   *
   * `label` — точка справа. `titleColor` — цвет названия и иконки. Если задан
   * цвет названия, точка по умолчанию следует за ним: два разных цвета на одной
   * строке читаются как ошибка. Настройка `labelDisplay` осталась запасным
   * вариантом для объектов, которым цвет названия явно не задавали, — чтобы у
   * тех, кто уже включил «цветом названия», ничего не поехало.
   */
  private colorsFor(source: {
    label?: string;
    titleColor?: string;
    labelOwn?: boolean;
  }): { label?: string; titleColor?: string } {
    const fallback =
      this.plugin.settings.labelDisplay === 'title' || this.plugin.settings.labelDisplay === 'both'
        ? source.label
        : undefined;
    const titleColor = source.titleColor ?? fallback;
    return { titleColor, label: effectiveLabel(source.label, titleColor, source.labelOwn === true) };
  }

  /** Показывать ли точки зон. По умолчанию нет: цвет отдан меткам. */
  showZones(): boolean {
    return this.plugin.settings.showZoneDots === true;
  }

  /**
   * Кнопка сортировки в шапке всегда относится к **корню**, а не к выделенной
   * строке.
   *
   * Так же, как кнопка «+»: у верхней панели постоянное место, у строки —
   * контекст. Раньше кнопка шла за выделением, а снять выделение было нечем:
   * стоило кликнуть по «Знаниям», и корень становился недосягаем — порядок
   * перестраивался только внутри этой папки.
   */
  sortScope(): string {
    return ROOT_SCOPE;
  }

  sortScopeLabel(): string {
    return 'в корне';
  }

  /**
   * Пункт удаления. Если строк отмечено несколько и строка под курсором среди
   * них — удаляем всю пачку: именно этого ждёшь от контекстного меню на
   * выделении.
   */
  private addDeleteMenu(menu: Menu, path: string): void {
    const roots = this.markedRoots();
    // Отметка узла хранится путём файла-контейнера, а меню открывают на папке.
    const container = this.plugin.index.containerFile(path);
    const markedHere = this.marked.has(path) || (container !== null && this.marked.has(container));
    const batch = markedHere && roots.length > 1;
    const targets = batch ? this.deleteTargets() : [path];
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle(batch ? `Удалить (${targets.length})` : 'Удалить')
        .setIcon('trash-2')
        .onClick(() => {
          void this.plugin.commandDelete(targets).then((n) => {
            if (n > 0) this.clearMarks();
          });
        }),
    );
  }

  /** Меню выбора порядка. Уровень задаётся явно, а не «текущим выделением». */
  openSortMenu(event: MouseEvent, scope: string = ROOT_SCOPE): void {
    const current = this.sortFor(scope);
    const menu = new Menu();
    for (const option of SORT_OPTIONS) {
      menu.addItem((i) =>
        i
          .setTitle(option.label)
          .setIcon(option.icon)
          .setChecked(current === option.mode)
          .onClick(() => void this.plugin.commandSetSort(scope, option.mode)),
      );
    }
    menu.addSeparator();
    if (scope === ROOT_SCOPE) {
      /*
       * Свой порядок отдельной папки перекрывает общий, и со стороны это
       * выглядит как «сортировка местами не работает». Даём способ снять всё
       * разом — и показываем, сколько таких уровней есть.
       */
      const own = this.plugin.ownSortScopes().length;
      menu.addItem((i) =>
        i
          .setTitle(own === 0 ? 'Свой порядок нигде не задан' : `Снять свой порядок у ${own} уровней`)
          .setIcon('rotate-ccw')
          .setDisabled(own === 0)
          .onClick(() => void this.plugin.commandResetAllSorts()),
      );
    } else {
      menu.addItem((i) =>
        i
          .setTitle('Как по умолчанию')
          .setIcon('rotate-ccw')
          .onClick(() => void this.plugin.commandSetSort(scope, null)),
      );
    }
    menu.showAtMouseEvent(event);
  }

  /** Все теги управляемых пространств — из них собирается панель фильтров. */
  availableTags(): { tag: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const node of this.plugin.index.snapshot().nodes) {
      for (const tag of this.plugin.tagsOf(node.path)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /**
   * Поиск по содержимому — асинхронный: файлы читаются, а дерево ждать не может.
   * Токен отсекает результаты устаревших запросов, иначе медленный ответ
   * перетёр бы свежий.
   */
  private async refreshContentHits(): Promise<void> {
    const token = ++this.searchToken;
    const text = this.query.text.trim();
    if (text.length < 2) {
      this.contentHits.clear();
      return;
    }
    const paths = this.plugin.index.snapshot().nodes.map((n) => n.path);
    const hits = await this.plugin.searchContents(paths, text, this.query.strict);
    if (token !== this.searchToken) return;
    this.contentHits = hits;
    this.renderNow();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.buildRows(), this.activePath);
    return () => this.listeners.delete(listener);
  }

  setActivePath(path: string | null): void {
    if (this.activePath === path) return;
    this.activePath = path;
    this.requestRender();
  }

  /** Дебаунс рендера 50 мс — при массовых операциях перерисовываем один раз (§10.2). */
  requestRender(): void {
    if (this.renderTimer) window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      const rows = this.buildRows();
      for (const l of this.listeners) l(rows, this.activePath);
    }, 50);
  }

  /** Панель закрылась — отложенный рендер никому не нужен. */
  dispose(): void {
    if (this.renderTimer) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.listeners.clear();
  }

  /** Немедленная перерисовка — для действий самого пользователя. */
  renderNow(): void {
    if (this.renderTimer) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
    const rows = this.buildRows();
    for (const l of this.listeners) l(rows, this.activePath);
  }

  // ────────────────────────── построение плоского списка ──────────────────────────

  /**
   * Порядок строк **на одном уровне**. Сортировка — свойство уровня: заданная
   * для папки, она не распространяется на её содержимое, иначе один выбор
   * перетряхивал бы всё дерево до последнего файла.
   */
  sortFor(folderPath: string): SortMode {
    const path = normalizePath(folderPath);
    // У корня своего порядка не бывает: корень — это и есть общая настройка.
    if (path === '') return this.plugin.settings.sortMode ?? DEFAULT_SORT;
    // Реестр ключуется любым путём — спрашиваем его, а не индекс: индекс знает
    // только про папки внутри пространств.
    const own = this.plugin.meta.get(path)?.sort;
    if (isSortMode(own)) return own;
    return this.plugin.settings.sortMode ?? DEFAULT_SORT;
  }

  /**
   * Сортирует один общий список: узлы, папки и файлы вперемешку.
   *
   * `timePath` — путь, по которому берётся дата строки, если он отличается от
   * пути самой строки.
   *
   * Узел датируется **своей папкой**, а не файлом-контейнером. Причина: блок
   * `%% ns:children %%` в этом файле переписываем мы сами при каждом появлении
   * ребёнка, и узел выглядел «только что изменённым» из-за нашей же
   * бухгалтерии — при сортировке «изменённые сверху» целая книга прыгала
   * наверх от правки где-то в глубине. У папки время меняют только её прямые
   * записи, а правка файла внутри неё — нет; это ровно то поведение, которого
   * человек и ждёт.
   */
  private sorted<T extends { path: string; title: string; order?: number; timePath?: string }>(
    items: T[],
    folderPath: string,
  ): T[] {
    return sortItems(
      items.map((item) => ({
        ...item,
        mtime: this.plugin.mtimeOf(item.timePath ?? item.path),
        ctime: this.plugin.ctimeOf(item.timePath ?? item.path),
      })),
      this.sortFor(folderPath),
    );
  }

  /**
   * Что попало под запрос: пути узлов, их предков-узлов и всех папок до корня.
   *
   * Результат остаётся деревом — плоский список ответил бы «что нашлось», но не
   * «где это лежит», а второе здесь и есть главная ценность. Ключ — путь, а не
   * uid: в дереве от корня строкой может быть и папка, у которой uid нет.
   */
  private queryMatches(): Map<string, string> | null {
    if (!isActive(this.query)) return null;
    const index = this.plugin.index;
    const matched = new Map<string, string>();

    const keep = (path: string, label: string) => {
      if (!matched.has(path) || label !== '') matched.set(path, label);
    };
    const keepChain = (from: string) => {
      let dir = dirname(from);
      while (dir !== '') {
        keep(dir, '');
        dir = dirname(dir);
      }
    };

    for (const node of index.snapshot().nodes) {
      const kind = matchNode(
        {
          title: node.title,
          description: node.description,
          tags: this.plugin.tagsOf(node.path),
          mtime: this.plugin.mtimeOf(node.path),
          contentHit: this.contentHits.has(node.path),
        },
        this.query,
      );
      if (!kind) continue;

      keep(node.path, MATCH_LABELS[kind]);
      if (node.folderPath) keep(node.folderPath, MATCH_LABELS[kind]);
      keepChain(node.folderPath ?? node.path);

      for (const ancestor of index.ancestors(node.uid)) {
        keep(ancestor.path, '');
        if (ancestor.folderPath) keep(ancestor.folderPath, '');
      }
    }
    return matched;
  }

  /**
   * Плоский массив видимых строк (§10.2).
   *
   * Дерево строится **от корня vault**, а не от управляемых пространств: плагин
   * заменяет собой проводник, и прятать от человека остальную часть vault было бы
   * странно. Пространства при этом остаются обычными папками, внутри которых
   * лежат узлы; всё прочее ведёт себя как обычные папки и файлы.
   */
  buildRows(): Row[] {
    const rows: Row[] = [];
    const matches = this.queryMatches();
    this.walkFolder(rows, '', 0, matches);
    return rows;
  }

  /** Обход обычной папки: её содержимое — либо узлы, либо просто файлы и папки. */
  private walkFolder(
    rows: Row[],
    folderPath: string,
    depth: number,
    matches: Map<string, string> | null,
  ): void {
    const index = this.plugin.index;
    // Файл-узел самой папки — это её собственная строка, а не её содержимое.
    const ownContainer = index.containerFile(folderPath);

    /*
     * Узел сначала опознаём, а уже потом сортируем: папка узла на диске зовётся
     * «10 Альфа», а в дереве строка называется «Альфа». Сортировать надо по
     * второму — иначе порядок на экране не совпадает с выбранным правилом.
     */
    const entries = [...index.listStorageChildren(folderPath), ...this.hiddenIn(folderPath)]
      .filter((entry) => entry.path !== ownContainer)
      .map(
      (entry) => {
        const node = entry.isFolder
          ? ((path) => (path ? index.byFilePath(path) : null))(index.containerFile(entry.path))
          : index.byFilePath(entry.path);
        return {
          ...entry,
          node,
          title: node?.title ?? basename(entry.path),
          order: node?.order,
          path: node?.path ?? entry.path,
          // Дата — по папке: см. пояснение у `sorted`.
          timePath: entry.path,
          rowPath: entry.path,
        };
      },
    );

    for (const entry of this.sorted(entries, folderPath)) {
      if (matches && !matches.has(entry.rowPath)) continue;

      if (entry.node) {
        this.pushNode(rows, entry.node, depth, matches);
        continue;
      }

      if (entry.isFolder) {
        const open = this.expandedStorages.has(entry.rowPath);
        this.pushFolderRow(rows, entry.rowPath, depth, open);
        if (open) this.walkFolder(rows, entry.rowPath, depth + 1, matches);
        continue;
      }

      this.pushFileRow(rows, entry.rowPath, depth);
    }
  }

  /** Узел и, если раскрыт, всё его содержимое в порядке иерархии. */
  /**
   * Узел и, если раскрыт, содержимое его папки.
   *
   * Содержимое берётся из **файловой системы**, а не из `index.children`.
   * Причина — прозрачные папки: узел, лежащий под обычной папкой, числится
   * ребёнком ближайшего узла сверху, но показать его надо там, где он лежит.
   * Пока `pushNode` спрашивал индекс, такой узел рисовался дважды — и прямым
   * ребёнком, и внутри своей папки.
   */
  private pushNode(
    rows: Row[],
    node: HNode,
    depth: number,
    matches: Map<string, string> | null,
  ): void {
    const index = this.plugin.index;
    const folder = node.folderPath;
    const expanded = this.expandedNodes.has(node.uid);
    const schema = index.schemaFor(node.spacePath);
    const level = schema.level(node.typeName);

    rows.push({
      type: 'node',
      uid: node.uid,
      path: node.path,
      depth,
      title: node.title,
      kind: node.kind,
      hasChildren: folder !== null && this.folderHasRows(folder),
      expanded,
      // Явный выбор → иконка формы → иконка уровня (см. model/forms.ts).
      icon: effectiveIcon({ explicit: node.icon, kind: node.kind, form: node.form, levelIcon: level?.icon }),
      subtitle: node.description,
      tooltip: nodeTooltip(node, level?.label ?? node.typeName),
      violations: node.violations.map((v) => v.message),
      zone: node.zone,
      freshness: node.freshness,
      ...this.colorsFor(node),
      canAdd: schema.allowedChildType(node.typeName) !== null,
      match: matches?.get(node.path) || undefined,
    });

    // В режиме поиска найденное раскрывается само: выщёлкивать выдачу руками —
    // ровно то, от чего поиск избавляет.
    if (!expanded && !matches) return;
    if (folder) this.walkFolder(rows, folder, depth + 1, matches);
  }

  /** Есть ли в папке узла хоть что-то, кроме его собственного файла. */
  private folderHasRows(folderPath: string): boolean {
    const container = this.plugin.index.containerFile(folderPath);
    return this.plugin.index.listStorageChildren(folderPath).some((e) => e.path !== container);
  }

  private pushFolderRow(
    rows: Row[],
    path: string,
    depth: number,
    open: boolean,
    known?: StorageFolder,
  ): void {
    const meta = this.plugin.index.folderInfo(path);
    rows.push({
      type: 'storage',
      path,
      depth,
      title: basename(path),
      icon: known?.icon ?? meta?.icon ?? (open ? FOLDER_ICON_OPEN : FOLDER_ICON),
      subtitle: known?.description ?? meta?.description,
      tooltip: [path, known?.description ?? meta?.description, 'Папка: содержимое схеме не подчиняется']
        .filter(Boolean)
        .join('\n'),
      expanded: open,
      looksLikeNode: known?.looksLikeNode ?? false,
      parentUid: known?.parentUid ?? '',
      managed: true,
      canAdd: true,
      ...this.colorsFor({
        label: known?.label ?? meta?.label,
        titleColor: known?.titleColor ?? meta?.titleColor,
        labelOwn: known?.labelOwn ?? (meta?.labelOwn === 'true'),
      }),
    });
  }

  private pushFileRow(rows: Row[], path: string, depth: number): void {
    const meta = this.plugin.meta.get(path);
    rows.push({
      type: 'file',
      path,
      depth,
      title: basename(path),
      // Явный выбор человека важнее иконки по расширению — тот же приоритет,
      // что и у узлов.
      icon: meta?.icon || fileIcon(path),
      tooltip: [path, meta?.description].filter(Boolean).join('\n'),
      ...this.colorsFor({
        label: meta?.label,
        titleColor: meta?.titleColor,
        labelOwn: meta?.labelOwn === 'true',
      }),
    });
  }

  // ────────────────────────── раскрытие ──────────────────────────

  toggle(uid: string): void {
    if (this.expandedNodes.has(uid)) this.expandedNodes.delete(uid);
    else this.expandedNodes.add(uid);
    this.persistExpanded();
    this.renderNow();
  }

  expand(uid: string): void {
    if (this.expandedNodes.has(uid)) return;
    this.expandedNodes.add(uid);
    this.persistExpanded();
    this.renderNow();
  }

  toggleStorage(path: string, event?: MouseEvent): void {
    if (event && this.handleMark(path, event)) return;
    this.selected = { type: 'folder', path };
    if (this.expandedStorages.has(path)) this.expandedStorages.delete(path);
    else this.expandedStorages.add(path);
    this.persistExpanded();
    this.renderNow();
  }

  collapseAll(): void {
    this.expandedNodes.clear();
    this.expandedStorages.clear();
    this.persistExpanded();
    this.renderNow();
  }

  /** Раскрыть путь до узла и подсветить его — «показать активный файл в дереве». */
  revealPath(path: string): void {
    const node = this.plugin.index.owningNode(path);
    if (!node) {
      this.setActivePath(path);
      return;
    }
    // Пишем настройки, только если состав раскрытых узлов действительно изменился:
    // при чтении этот метод дёргается на каждый раздел.
    const before = this.expandedNodes.size;
    for (const ancestor of this.plugin.index.ancestors(node.uid)) this.expandedNodes.add(ancestor.uid);
    if (node.path !== path) this.expandedNodes.add(node.uid);
    if (this.expandedNodes.size !== before) this.persistExpanded();

    if (this.activePath === path) return;
    this.activePath = path;
    this.renderNow();
  }

  private persistExpanded(): void {
    // Локальное состояние устройства: не в data.json и не в синхронизацию.
    saveTreeState(this.plugin.app, {
      nodes: [...this.expandedNodes],
      storages: [...this.expandedStorages],
    });
  }

  // ─────────────────── множественный выбор и удаление ───────────────────

  /**
   * Отмеченные строки — по путям.
   *
   * Как в проводнике Obsidian: обычный клик оставляет одну строку,
   * Cmd/Ctrl добавляет и убирает по одной, Shift берёт диапазон от последней
   * отмеченной. Диапазон считается по **видимым** строкам: человек выделяет
   * то, что видит, а не то, что свёрнуто.
   */
  private marked = new Set<string>();
  private markAnchor: string | null = null;

  isMarked(path: string): boolean {
    return this.marked.has(path);
  }

  /**
   * Всё выделенное. Набор хранится **развёрнутым**: отметив папку, мы сразу
   * кладём в него и всё её содержимое.
   *
   * Так сделано ради снятия по одному. Пока набор хранил только «корни»
   * выделения, снять отметку с файла внутри отмеченной папки было нельзя —
   * папка утащила бы его с собой. Теперь снятие ребёнка убирает из набора его
   * родителей: папка целиком уже не удаляется, а прочие её дети остаются
   * отмеченными, потому что лежат в наборе сами по себе.
   */
  markedWithNested(): Set<string> {
    return new Set(this.marked);
  }

  /**
   * Строка и всё, что под ней, — по видимому дереву.
   * `rows` можно передать снаружи: Shift-диапазон отмечает десятки строк, и
   * пересобирать дерево для каждой из них — квадратично.
   */
  private subtreeOf(path: string, rows: Row[] = this.buildRows()): string[] {
    const start = rows.findIndex((r) => r.path === path);
    if (start === -1) return [path];
    const out = [rows[start].path];
    for (let i = start + 1; i < rows.length && rows[i].depth > rows[start].depth; i++) {
      out.push(rows[i].path);
    }
    return out;
  }

  private markSubtree(path: string, rows?: Row[]): void {
    for (const p of this.subtreeOf(path, rows)) this.marked.add(p);
  }

  /**
   * Снять отметку со строки, её содержимого и **всех родителей**.
   *
   * Родителей — обязательно: папка, из которой что-то исключили, целиком уже
   * не удаляется. Её прочие дети остаются в наборе, потому что попали туда
   * поимённо при выделении.
   */
  private unmarkSubtree(path: string): void {
    for (const p of this.subtreeOf(path)) this.marked.delete(p);
    let dir = dirname(path);
    while (dir !== '') {
      this.marked.delete(dir);
      // Предок-узел лежит в наборе файлом-контейнером, а не папкой — снять
      // надо и его, иначе «папка выпала из выделения» не работало для узлов.
      const container = this.plugin.index.containerFile(dir);
      if (container) this.marked.delete(container);
      dir = dirname(dir);
    }
    this.marked.delete('');
  }

  markedPaths(): string[] {
    return [...this.marked];
  }

  clearMarks(): void {
    if (this.marked.size === 0) return;
    this.marked.clear();
    this.markAnchor = null;
    this.renderNow();
  }

  /** Возвращает `true`, если клик был про выделение и открывать ничего не надо. */
  handleMark(path: string, event: MouseEvent): boolean {
    // Alt/Option — как в файловых менеджерах на маке; Cmd/Ctrl тоже принимаем,
    // потому что в самом Obsidian привычнее он.
    const additive = event.metaKey || event.ctrlKey || event.altKey;
    const ranged = event.shiftKey;

    if (!additive && !ranged) {
      /*
       * Обычный клик выделения не создаёт — он просто открывает объект, как и
       * до появления множественного выбора. Выделение начинается только с
       * Shift или Alt/Cmd: иначе оно копилось бы там, где его не просили.
       */
      this.marked.clear();
      this.markAnchor = path;
      this.renderNow();
      return false;
    }

    if (additive) {
      if (this.marked.has(path)) this.unmarkSubtree(path);
      else this.markSubtree(path);
      this.markAnchor = path;
      this.renderNow();
      return true;
    }

    const rows = this.buildRows();
    const paths = rows.map((r) => r.path);
    const from = paths.indexOf(this.markAnchor ?? path);
    const to = paths.indexOf(path);
    if (from === -1 || to === -1) {
      this.markSubtree(path, rows);
    } else {
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) this.markSubtree(paths[i], rows);
    }
    this.renderNow();
    return true;
  }

  /**
   * Что удалять по нажатию Delete: отмеченное, иначе текущая строка.
   * Так же ведёт себя проводник — отдельной команды «удалить выделенное» там нет.
   */
  deleteTargets(): string[] {
    /*
     * Отметка узла живёт на его файле-контейнере (это путь видимой строки),
     * а удалять надо папку целиком — иначе свёрнутая книга оставалась бы
     * обезглавленной папкой с детьми.
     */
    if (this.marked.size > 0) {
      return this.markedRoots().map((p) => this.plugin.index.byFilePath(p)?.folderPath ?? p);
    }
    const current = this.selected;
    if (current.type === 'folder') return [current.path];
    if (current.type === 'node') {
      const node = this.plugin.index.get(current.uid);
      if (node) return [node.folderPath ?? node.path];
    }
    return this.activePath ? [this.activePath] : [];
  }

  /**
   * Клавиатура панели: удаление, сброс выделения, «выделить всё».
   *
   * Живёт в контроллере, а не в шаблоне, потому что вешается на всю панель:
   * так Delete работает независимо от того, где именно сейчас фокус.
   *
   * Стрелок здесь нет намеренно. Выделение стрелками пробовали — в родном
   * проводнике оно ведёт себя невнятно, и повторять эту невнятность незачем:
   * мышь с Shift и Alt покрывает те же случаи и предсказуема.
   */
  handleKey(event: KeyboardEvent): void {
    // В поле поиска и в датах Delete означает «стереть символ».
    if (isEditableTarget(event.target)) return;

    /*
     * На маке клавиша, подписанная «delete», шлёт `Backspace`: forward-delete
     * там есть только на полноразмерной клавиатуре. Поэтому принимаем и голый
     * Backspace — в дереве ему всё равно нечего больше делать.
     *
     * С модификатором (Cmd/Ctrl+Backspace) сюда ничего не дойдёт: такие
     * сочетания Obsidian разбирает своим keymap раньше. Их ловит `Scope`
     * панели (см. HierarchyView) — он активен, только пока работа идёт в ней.
     */
    if (event.key === 'Delete' || (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey)) {
      event.preventDefault();
      void this.deleteMarked();
      return;
    }
    if (event.key === 'Escape') {
      this.clearMarks();
      return;
    }
    if ((event.key === 'a' || event.key === 'ф') && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.markAll();
    }
  }

  /** Отметить всё, что сейчас видно. */
  markAll(): void {
    this.marked = new Set(this.buildRows().map((r) => r.path));
    this.renderNow();
  }

  /**
   * Что удаляем: только «верхние» отмеченные — у кого отмеченного родителя нет.
   *
   * Папку, из которой что-то исключили, в наборе уже не будет, поэтому её
   * оставшиеся дети сами становятся корнями удаления — ровно то, что нужно,
   * когда из сотни файлов надо сохранить пять.
   */
  private markedRoots(): string[] {
    return [...this.marked].filter((path) => {
      let dir = dirname(path);
      while (dir !== '') {
        if (this.marked.has(dir)) return false;
        dir = dirname(dir);
      }
      return true;
    });
  }

  private deleting = false;

  /**
   * Удалить отмеченное. Повторный вызов, пока висит окно подтверждения,
   * игнорируется: сочетание может прийти двумя путями — через `Scope` панели
   * и через её же обработчик DOM, — и два одинаковых окна подряд выглядели бы
   * поломкой.
   */
  async deleteMarked(): Promise<void> {
    if (this.deleting) return;
    const paths = this.deleteTargets();
    if (paths.length === 0) return;

    this.deleting = true;
    try {
      const removed = await this.plugin.commandDelete(paths);
      if (removed > 0) this.clearMarks();
    } finally {
      this.deleting = false;
    }
  }

  // ────────────────────────── действия ──────────────────────────

  activate(row: NodeRow, event: MouseEvent): void {
    // Клик с Cmd/Shift — про выделение, файл при этом не открываем.
    if (this.handleMark(row.path, event)) return;
    this.select({ type: 'node', uid: row.uid });
    void this.openPath(row.path, event);
  }

  /**
   * Запоминает, куда будет создавать кнопка «+» в шапке.
   *
   * Отдельной пометки у строки нет: хватает обычной подсветки текущей строки,
   * а куда именно уйдёт «+», написано в подсказке самой кнопки. Поэтому для
   * папок текущей строкой становится сама папка — иначе клик по ней не давал бы
   * никакой обратной связи.
   */
  select(target: CreateTarget): void {
    this.selected = target;
    if (target.type === 'folder') this.activePath = target.path;
    this.renderNow();
  }

  selectedTarget(): CreateTarget {
    return this.selected;
  }

  createHere(): void {
    // Дерево начинается от корня vault — значит и верхняя кнопка создаёт там же.
    void this.plugin.commandCreateIn({ type: 'folder', path: '' });
  }

  rootLabel(): string {
    return 'в корне хранилища';
  }

  importHere(): void {
    void this.plugin.commandImport(this.selected);
  }

  /** Читать выделенное целиком: узел с потомками либо markdown-файлы папки. */
  readHere(): void {
    if (this.selected.type === 'node') void this.plugin.commandRead(this.selected.uid);
    else if (this.selected.type === 'folder') void this.plugin.commandReadFolder(this.selected.path);
    else new Notice('Выберите узел или папку в дереве', 4000);
  }

  /** Куда поведёт кнопка чтения — подписываем, как и «+». */
  readLabel(): string {
    if (this.selected.type === 'node') {
      const node = this.plugin.index.get(this.selected.uid);
      return node ? `«${node.title}» целиком` : 'выделенное целиком';
    }
    if (this.selected.type === 'folder') return `папку «${basename(this.selected.path)}» целиком`;
    return 'выделенное целиком';
  }

  async openPath(path: string, event?: MouseEvent): Promise<void> {
    const file = this.plugin.app.vault.getFileByPath(path);
    if (!file) return;
    // Открыли обычный файл — «+» теперь создаёт рядом с ним, а не в корне.
    if (!this.plugin.index.byFilePath(path)) this.select({ type: 'folder', path: dirname(path) });

    // Ctrl/Cmd — явное «в новой вкладке», и тогда никакой умной маршрутизации.
    if (event && (event.metaKey || event.ctrlKey || event.button === 1)) {
      await this.plugin.app.workspace.getLeaf(true).openFile(file);
      this.setActivePath(path);
      return;
    }
    // Иначе решает плагин: если документ уже в открытой читалке — прокрутит
    // к нему, а не откроет отдельной вкладкой посреди чтения.
    await this.plugin.openPath(path);
    this.setActivePath(path);
  }

  openSettings(): void {
    const setting = (this.plugin.app as unknown as {
      setting?: { open(): void; openTabById(id: string): void };
    }).setting;
    setting?.open();
    setting?.openTabById('neuro-structure');
  }

  rebuild(): void {
    this.plugin.rebuildIndex();
    new Notice('Индекс иерархии пересобран', 2000);
  }

  // ────────────────────────── перетаскивание ──────────────────────────

  /**
   * Можно ли бросить одно на другое — и что при этом произойдёт.
   *
   * Правил ровно три, и они разные по природе:
   *   • узел на узел — переподчинение в иерархии, судит схема (§7.4);
   *   • обычный файл или папка куда угодно — простой перенос, как в проводнике;
   *   • узел в обычную папку — запрещено: внутри хранилища узла не бывает (ADR-9),
   *     и молча превращать его в файл было бы потерей структуры.
   */
  dropVerdict(sourcePath: string, target: Row): { ok: boolean; action: string } {
    const source = this.plugin.index.byFilePath(sourcePath);
    const sourceNode = source ?? this.nodeByFolder(sourcePath);

    if (target.type === 'file') return { ok: false, action: '' };
    const targetFolder = this.dropFolderOf(target);
    if (targetFolder === null) return { ok: false, action: '' };

    // Само в себя и внутрь себя — бессмыслица независимо от типов.
    if (targetFolder === sourcePath) return { ok: false, action: 'это оно само' };
    if (isInside(sourcePath, targetFolder)) return { ok: false, action: 'внутрь самого себя' };

    if (sourceNode) {
      if (target.type !== 'node') {
        return { ok: false, action: 'внутри папки узлов не бывает' };
      }
      const targetNode = this.plugin.index.get(target.uid);
      if (!targetNode) return { ok: false, action: '' };
      const verdict = this.plugin.checkMove(sourceNode, targetNode);
      return verdict.ok
        ? { ok: true, action: `в «${targetNode.title}»` }
        : { ok: false, action: verdict.violation.message };
    }

    if (dirname(sourcePath) === targetFolder) return { ok: false, action: 'уже здесь' };
    // Подписываем целью так, как её видит человек: заголовок узла, а не имя
    // папки с числовым префиксом.
    return { ok: true, action: `в «${target.title}»` };
  }

  /** Папка, в которую физически ляжет брошенное. */
  private dropFolderOf(target: Row): string | null {
    if (target.type === 'storage') return target.path;
    if (target.type !== 'node') return null;
    const node = this.plugin.index.get(target.uid);
    if (!node) return null;
    // Лист станет контейнером при перемещении — целью считаем его будущую папку.
    return node.folderPath ?? stripExt(node.path);
  }

  private nodeByFolder(path: string): HNode | null {
    return this.plugin.index.byFilePath(
      joinPath(path, this.plugin.settings.indexFileName),
    );
  }

  async drop(sourcePath: string, target: Row): Promise<void> {
    const verdict = this.dropVerdict(sourcePath, target);
    if (!verdict.ok) {
      if (verdict.action) new Notice(`Нельзя: ${verdict.action}`, 4000);
      return;
    }

    const sourceNode = this.plugin.index.byFilePath(sourcePath) ?? this.nodeByFolder(sourcePath);
    if (sourceNode && target.type === 'node') {
      const targetNode = this.plugin.index.get(target.uid);
      if (!targetNode) return;
      await this.plugin.moveNode(sourceNode, targetNode);
      this.expand(target.uid);
      return;
    }

    const folder = this.dropFolderOf(target);
    if (folder === null) return;
    // Бросили в узел — файл станет его ребёнком, и ему нужны служебные поля.
    const moved = await this.plugin.movePlain(sourcePath, folder, target.type === 'node');
    if (!moved) return;
    if (target.type === 'storage') this.expandedStorages.add(target.path);
    else if (target.type === 'node') this.expand(target.uid);
    this.renderNow();
  }

  /**
   * Приём перетаскивания извне: из родного проводника Obsidian, из вкладки
   * или прямо из системы. Ради этого плагин и делается заменой проводнику —
   * переключаться туда за одной операцией не должно хотеться.
   */
  /** Тащит ли что-то сам Obsidian — вью об этом спрашивает на каждом dragover. */
  externalDrag(): boolean {
    return this.plugin.obsidianDrag() !== null;
  }

  setDragAction(text: string): void {
    this.plugin.setObsidianDragAction(text);
  }

  externalVerdict(target: Row): { ok: boolean; action: string } {
    const folder = this.dropFolderOf(target);
    if (folder === null) return { ok: false, action: '' };

    const dragged = this.plugin.obsidianDrag();
    if (dragged) {
      // Своё же перетащить в самого себя нельзя.
      if (dragged.paths.some((p) => p === folder || isInside(p, folder))) {
        return { ok: false, action: 'внутрь самого себя' };
      }
      if (dragged.paths.every((p) => dirname(p) === folder)) return { ok: false, action: 'уже здесь' };
    }
    return { ok: true, action: `в «${target.title}»` };
  }

  /** Уронили что-то не из дерева: файлы Obsidian либо файлы из системы. */
  async dropExternal(target: Row, files: File[]): Promise<void> {
    const folder = this.dropFolderOf(target);
    if (folder === null) return;

    const dragged = this.plugin.obsidianDrag();
    if (dragged) {
      for (const path of dragged.paths) {
        await this.plugin.movePlain(path, folder, target.type === 'node');
      }
    } else if (files.length > 0) {
      const added = await this.plugin.importExternalFiles(files, folder);
      if (added > 0) new Notice(`Добавлено файлов: ${added}`, 3000);
    } else {
      return;
    }

    if (target.type === 'storage') this.expandedStorages.add(target.path);
    else if (target.type === 'node') this.expand(target.uid);
    this.renderNow();
  }

  /** Папка корневого пространства — цель для сброса в пустую область дерева. */
  rootDropFolder(): string | null {
    const spaces = this.plugin.index.getConfig().spaces.filter((s) => s.mode !== 'off');
    return spaces.length === 1 ? spaces[0].path : null;
  }

  /** Сброс в пустое место дерева — как в проводнике, «положить в корень». */
  async dropIntoRoot(files: File[]): Promise<void> {
    const folder = this.rootDropFolder();
    if (folder === null) {
      new Notice('Укажите, в какое пространство класть: пространств несколько', 5000);
      return;
    }
    const dragged = this.plugin.obsidianDrag();
    if (dragged) {
      for (const path of dragged.paths) await this.plugin.movePlain(path, folder, false);
    } else if (files.length > 0) {
      const added = await this.plugin.importExternalFiles(files, folder);
      if (added > 0) new Notice(`Добавлено файлов: ${added}`, 3000);
    }
    this.renderNow();
  }

  /**
   * Раскрытие свёрнутой цели под курсором — как в проводнике: подержал над
   * закрытой папкой, она открылась, и можно уронить глубже.
   */
  hoverExpand(target: Row): void {
    if (target.type === 'node') {
      if (!target.hasChildren || target.expanded) return;
      this.expand(target.uid);
      return;
    }
    if (target.type === 'storage' && !target.expanded) {
      this.expandedStorages.add(target.path);
      this.renderNow();
    }
  }

  /** «+» на строке: узел — ребёнок, папка — обычный файл рядом. */
  createIn(row: Row): void {
    if (row.type === 'node') {
      void this.plugin.commandCreateIn({ type: 'node', uid: row.uid }).then(() => this.expand(row.uid));
      return;
    }
    if (row.type === 'storage') {
      void this.plugin.commandCreateIn({ type: 'folder', path: row.path }).then(() => {
        this.expandedStorages.add(row.path);
        this.renderNow();
      });
    }
  }

  // ─────────────────── inline-переименование ───────────────────

  /**
   * Переименование прямо в строке (F2 и пункт меню) — как в проводнике.
   * Модалка `commandRename` остаётся программным путём (e2e, команды).
   */
  private renamingRow:
    | { path: string; kind: 'node' | 'storage' | 'file'; uid?: string; initial: string }
    | null = null;

  renamingPath(): string | null {
    return this.renamingRow?.path ?? null;
  }

  renameInitial(): string {
    return this.renamingRow?.initial ?? '';
  }

  startRename(target: { type: 'node'; uid: string } | { type: 'storage' | 'file'; path: string }): void {
    if (target.type === 'node') {
      const node = this.plugin.index.get(target.uid);
      if (!node) return;
      // Имя с числовым префиксом, как на диске: скрытый префикс терялся бы
      // при каждом подтверждении.
      const initial = node.folderPath ? basename(node.folderPath) : stem(node.path);
      this.renamingRow = { path: node.path, kind: 'node', uid: node.uid, initial };
    } else if (target.type === 'storage') {
      this.renamingRow = { path: target.path, kind: 'storage', initial: basename(target.path) };
    } else {
      this.renamingRow = { path: target.path, kind: 'file', initial: stem(target.path) };
    }
    this.renderNow();
  }

  cancelRename(): void {
    if (!this.renamingRow) return;
    this.renamingRow = null;
    this.renderNow();
  }

  /**
   * Коммит inline-переименования. Состояние снимается ДО операции: Enter
   * влечёт blur того же поля, и без этого коммит стрелял бы дважды.
   */
  async commitRename(raw: string): Promise<void> {
    const row = this.renamingRow;
    if (!row) return;
    this.renamingRow = null;
    this.renderNow();

    const next = raw.trim();
    if (next === '' || next === row.initial) return;
    if (row.kind === 'node' && row.uid) await this.plugin.renameNode(row.uid, next);
    else await this.plugin.renamePath(row.path, next, row.kind === 'storage');
  }

  /** Подменю выбора метки — общее для узлов и папок. */
  private addLabelMenu(menu: Menu, current: string | undefined, apply: (color: string | null) => void): void {
    menu.addItem((i) => {
      i.setTitle('Метка').setIcon('circle');
      const sub = (i as unknown as { setSubmenu?: () => Menu }).setSubmenu?.();
      const target = sub ?? menu;
      target.addItem((n) =>
        n.setTitle('Без метки').setChecked(!current).onClick(() => apply(null)),
      );
      for (const color of LABEL_COLORS) {
        target.addItem((n) =>
          n.setTitle(color.title).setChecked(current === color.name).onClick(() => apply(color.name)),
        );
      }
      // Подменю нет в старых версиях — тогда пункты уходят в общее меню,
      // и это лучше, чем недоступная возможность.
      if (!sub) i.setTitle('Метка:');
    });
  }

  /** Подменю порядка — действует только на содержимое этой папки. */
  private addSortMenu(menu: Menu, scope: string): void {
    const current = this.sortFor(scope);
    menu.addItem((i) => {
      i.setTitle('Порядок внутри').setIcon('arrow-up-narrow-wide');
      const sub = (i as unknown as { setSubmenu?: () => Menu }).setSubmenu?.();
      const target = sub ?? menu;
      for (const option of SORT_OPTIONS) {
        target.addItem((n) =>
          n
            .setTitle(option.label)
            .setChecked(current === option.mode)
            .onClick(() => void this.plugin.commandSetSort(scope, option.mode)),
        );
      }
      target.addItem((n) =>
        n.setTitle('Как по умолчанию').onClick(() => void this.plugin.commandSetSort(scope, null)),
      );
      if (!sub) i.setTitle('Порядок внутри:');
    });
  }

  /** §10.3 — правый клик на десктопе, долгое нажатие на мобилке. */
  contextMenu(row: Row, event: MouseEvent): void {
    const menu = new Menu();

    if (row.type === 'node') {
      const node = this.plugin.index.get(row.uid);
      if (!node) return;
      const schema = this.plugin.index.schemaFor(node.spacePath);
      const childType = schema.allowedChildType(node.typeName);

      menu.addItem((i) => i.setTitle('Открыть').setIcon('file').onClick(() => void this.openPath(node.path)));
      menu.addItem((i) =>
        i.setTitle('Открыть в новой вкладке').setIcon('file-plus').onClick(async () => {
          const file = this.plugin.app.vault.getFileByPath(node.path);
          if (file) await this.plugin.app.workspace.getLeaf(true).openFile(file);
        }),
      );
      menu.addSeparator();

      if (childType) {
        const label = schema.level(childType)?.label ?? childType;
        menu.addItem((i) =>
          i.setTitle(`Создать «${label}»`).setIcon('plus').onClick(() => void this.plugin.commandCreateChild(node.uid, 'note').then(() => this.expand(node.uid))),
        );
        if (schema.kindAllowed(childType, 'canvas')) {
          menu.addItem((i) =>
            i.setTitle(`Создать канвас в «${node.title}»`).setIcon('layout-dashboard').onClick(() => void this.plugin.commandCreateChild(node.uid, 'canvas').then(() => this.expand(node.uid))),
          );
        }
      }

      menu.addItem((i) =>
        i.setTitle('Читать целиком').setIcon('book-open-text').onClick(() => void this.plugin.commandRead(node.uid)),
      );
      menu.addItem((i) =>
        i.setTitle('Импортировать markdown…').setIcon('file-input').onClick(() => void this.plugin.commandImport({ type: 'node', uid: node.uid })),
      );
      menu.addItem((i) =>
        i.setTitle('Создать папку').setIcon('folder-plus').onClick(() => void this.plugin.commandCreateFolder(node.uid).then(() => this.expand(node.uid))),
      );
      menu.addSeparator();

      /*
       * Одно окно вместо четырёх пунктов: имя, описание, иконка, цвет названия
       * и метка правятся вместе и с предпросмотром. Быстрая смена метки
       * подменю осталась — она нужна чаще остального.
       */
      menu.addItem((i) =>
        i
          .setTitle('Свойства…')
          .setIcon('settings-2')
          .onClick(() => void this.plugin.commandProperties({ type: 'node', uid: node.uid })),
      );
      this.addLabelMenu(menu, node.label, (color) => void this.plugin.commandSetLabel(node.uid, color));
      if (node.folderPath) this.addSortMenu(menu, node.folderPath);
      this.addDeleteMenu(menu, node.folderPath ?? node.path);
      if (node.kind === 'note') {
        menu.addItem((i) =>
          i.setTitle('Тип документа…').setIcon('shapes').onClick(() => void this.plugin.commandChangeForm(node.uid)),
        );
      }
      menu.addItem((i) => i.setTitle('Переименовать').setIcon('pencil').onClick(() => this.startRename({ type: 'node', uid: node.uid })));
      menu.addItem((i) => i.setTitle('Переместить…').setIcon('folder-tree').onClick(() => this.plugin.openMoveModal(node)));
      menu.addItem((i) => i.setTitle('Выше').setIcon('arrow-up').onClick(() => void this.plugin.commandNudge(node.uid, -1)));
      menu.addItem((i) => i.setTitle('Ниже').setIcon('arrow-down').onClick(() => void this.plugin.commandNudge(node.uid, 1)));
      menu.addSeparator();

      if (node.folderPath) {
        menu.addItem((i) =>
          i.setTitle('Превратить в хранилище').setIcon('folder').onClick(() => void this.plugin.commandToStorage(node.uid)),
        );
      }
      menu.addItem((i) => i.setTitle('Хлебные крошки').setIcon('milestone').onClick(() => {
        const trail = this.plugin.index.breadcrumbs(node.uid).map((n) => n.title).join(' → ');
        new Notice(trail, 5000);
      }));
      if (node.violations.length > 0) {
        menu.addItem((i) =>
          i.setTitle('Оставить как есть (исключение)').setIcon('shield-off').onClick(() => void this.plugin.addException(node.uid)),
        );
      }

    } else if (row.type === 'storage') {
      menu.addItem((i) =>
        i.setTitle('Создать здесь…').setIcon('plus').onClick(() => this.createIn(row)),
      );
      menu.addItem((i) =>
        i.setTitle('Читать целиком').setIcon('book-open-text').onClick(() => void this.plugin.commandReadFolder(row.path)),
      );
      if (row.managed) {
        menu.addSeparator();
        menu.addItem((i) =>
          i
            .setTitle('Свойства…')
            .setIcon('settings-2')
            .onClick(() => void this.plugin.commandProperties({ type: 'folder', path: row.path })),
        );
        this.addLabelMenu(menu, row.label, (color) => void this.plugin.commandSetFolderLabel(row.path, color));
        this.addSortMenu(menu, row.path);
      }
      menu.addItem((i) =>
        i.setTitle('Переименовать').setIcon('pencil').onClick(() => this.startRename({ type: 'storage', path: row.path })),
      );
      this.addDeleteMenu(menu, row.path);
      menu.addSeparator();
      menu.addItem((i) =>
        i.setTitle('Превратить в узел').setIcon('file-plus-2').onClick(() => void this.plugin.commandToNode(row.path)),
      );
      /*
       * Иерархия работает только внутри объявленных пространств, поэтому
       * объявить пространством надо уметь прямо отсюда: иначе «Превратить в
       * узел» на папке вне «Знаний» отвечает отказом и сделать с этим нечего.
       */
      if (this.plugin.isSpaceRoot(row.path)) {
        menu.addItem((i) =>
          i
            .setTitle('Убрать пространство')
            .setIcon('square-slash')
            .onClick(() => void this.plugin.commandUnmakeSpace(row.path)),
        );
      } else {
        menu.addItem((i) =>
          i
            .setTitle('Сделать пространством')
            .setIcon('box')
            .onClick(() => void this.plugin.commandMakeSpace(row.path)),
        );
      }
    } else {
      menu.addItem((i) => i.setTitle('Открыть').setIcon('file').onClick(() => void this.openPath(row.path)));
      menu.addItem((i) =>
        i.setTitle('Создать рядом…').setIcon('plus').onClick(() => {
          void this.plugin.commandCreateIn({ type: 'folder', path: dirname(row.path) });
        }),
      );
      menu.addItem((i) =>
        i
          .setTitle('Свойства…')
          .setIcon('settings-2')
          .onClick(() => void this.plugin.commandFileProperties(row.path)),
      );
      this.addLabelMenu(menu, row.label, (color) => void this.plugin.commandSetFileLabel(row.path, color));
      menu.addItem((i) =>
        i.setTitle('Переименовать').setIcon('pencil').onClick(() => this.startRename({ type: 'file', path: row.path })),
      );
      this.addDeleteMenu(menu, row.path);
    }

    menu.showAtMouseEvent(event);
  }
}


/** Подсказка при наведении: путь, тип документа, уровень и описание. */
function nodeTooltip(node: HNode, levelLabel: string): string {
  const kindLabel = node.kind === 'canvas' ? 'Канвас' : docForm(node.form).label;
  return [node.path, `${kindLabel} · уровень «${levelLabel}»`, node.description].filter(Boolean).join('\n');
}


/** Путь листа без расширения — папка, в которую он превратится при промоуте. */
function stripExt(path: string): string {
  return joinPath(dirname(path), stem(path));
}


/** CSS-токен цвета метки — дерево красит точку им, а не своим значением. */
export function labelToken(name: string | undefined): string | null {
  return labelColor(name)?.token ?? null;
}
