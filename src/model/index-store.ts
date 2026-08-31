/**
 * HierarchyIndex — построение и инкрементальный апдейт дерева (§6).
 *
 * §16.7: ни одного импорта из `obsidian` и из UI. Всё, что нужно от хоста,
 * описано интерфейсом `IndexHost` — благодаря этому индекс полностью
 * покрывается юнит-тестами и позже выносится в отдельный пакет для
 * конвейера разбора (§16.4) и MCP-серверов (§16.6).
 */
import {
  basename,
  containerCandidates,
  dirname,
  extname,
  isAncestorPathOf,
  isInside,
  joinPath,
  normalizePath,
  readNumberPrefix,
  stem,
  stripNumberPrefix,
} from '../util/paths';
import { Schema } from './schema';
import type { LevelDef } from './schema';
import type {
  AttachmentFile,
  Freshness,
  HNode,
  NodeKind,
  SidecarMeta,
  StorageFolder,
  Violation,
  Zone,
} from './types';
import { isDocFormName, type DocFormName } from './forms';
import { readLabel, readTitleColor } from './labels';

export interface VaultEntry {
  path: string;
  isFolder: boolean;
}

/** Всё, что индексу нужно от хоста. Реализуется адаптером над Obsidian, а в тестах — фейком. */
export interface IndexHost {
  /** Все загруженные файлы и папки vault. §6: O(n) без чтения дисков. */
  listAll(): VaultEntry[];
  /** Frontmatter из metadataCache (уже в памяти), а не через vault.read. */
  frontmatter(path: string): Record<string, unknown> | null;
  /** Sidecar-метаданные .canvas: у JSONCanvas нет места под поля файла (§4.2). */
  canvasMeta(path: string): SidecarMeta | null;
  /**
   * Sidecar-метаданные папки-хранилища: у папки нет файла, куда положить
   * frontmatter, а иконку и описание задавать хочется. То же исключение,
   * что и для канваса, и по той же причине.
   */
  folderMeta(path: string): SidecarMeta | null;
}

/** Пространство из `.neuro/spaces.yaml` (§16.2). */
export interface SpaceConfig {
  path: string;
  mode: 'off' | 'soft' | 'strict' | 'hard';
  levels: LevelDef[];
  canvasContainer: boolean;
  numberPrefix: boolean;
  zone?: Zone;
}

export interface IndexConfig {
  spaces: SpaceConfig[];
  indexFileName: string;
  /** Как называется файл-узел внутри папки: по имени папки либо фиксированно. */
  indexNaming: 'folder' | 'fixed';
  /** Имена папок, которые не показываем и не обходим (плюс всё с точки, §4.3). */
  hiddenFolders: string[];
  /** uid узлов, помеченных «оставить как есть» (§12). */
  exceptions: string[];
}

// Это фолбэк: фактический (настраиваемый) configDir дописывает main в buildIndexConfig.
export const DEFAULT_HIDDEN_FOLDERS = ['.obsidian', '.neuro', '.git', '.trash'];

/** §16.2 — `00_Inbox` никогда не строгий. Захардкожено. */
export const NEVER_STRICT = ['00_Inbox'];

const NODE_EXTENSIONS: Record<string, NodeKind> = { '.md': 'note', '.canvas': 'canvas' };

export interface Snapshot {
  nodes: HNode[];
  storages: StorageFolder[];
  attachments: AttachmentFile[];
}

/** Узел для диалога публикации (§16.5). */
export interface PublishNode {
  node: HNode;
  depth: number;
  /** Предвыбор по зоне: ребёнок с чужой зоной изначально снят. */
  preselected: boolean;
  reason?: string;
}

export class HierarchyIndex {
  private byUid = new Map<string, HNode>();
  private byPath = new Map<string, string>(); // path -> uid
  private storagesByPath = new Map<string, StorageFolder>();
  private attachmentsByPath = new Map<string, AttachmentFile>();
  /** Дети по пути папки-контейнера — для ленивого раскрытия хранилищ. */
  private childEntries = new Map<string, VaultEntry[]>();
  /** Прозрачна ли папка — считается один раз за пересборку. */
  private transparentCache = new Map<string, boolean>();
  private fileSet = new Set<string>();
  private folderSet = new Set<string>();
  private rootUids: string[] = [];
  private orphanIndexes = new Set<string>();
  /**
   * Uid только что созданных файлов.
   *
   * `metadataCache` обновляется асинхронно: сразу после `vault.create`
   * frontmatter ещё не разобран, и узел получил бы временный uid из пути.
   * Следующий же ребёнок записал бы этот временный uid в `ns-parent`, а когда
   * кэш догонит — вылезло бы ложное PARENT_MISMATCH и сбитый порядок.
   * Подсказка закрывает окно между записью файла и его разбором.
   */
  private uidHints = new Map<string, string>();
  private schemas = new Map<string, Schema>(); // spacePath -> Schema

  private config: IndexConfig;

  constructor(
    private host: IndexHost,
    config: IndexConfig,
  ) {
    this.config = normalizeConfig(config);
  }

  setConfig(config: IndexConfig): void {
    this.config = normalizeConfig(config);
  }

  /** Сообщить индексу uid файла, который только что записан на диск. */
  hintUid(path: string, uid: string): void {
    this.uidHints.set(normalizePath(path), uid);
  }

  /** Перенести подсказку за файлом при переименовании. */
  moveUidHint(from: string, to: string): void {
    const hint = this.uidHints.get(normalizePath(from));
    if (!hint) return;
    this.uidHints.delete(normalizePath(from));
    this.uidHints.set(normalizePath(to), hint);
  }

  getConfig(): IndexConfig {
    return this.config;
  }

  /** Схема пространства. Для пути вне пространств — схема по умолчанию. */
  schemaFor(spacePath: string): Schema {
    return this.schemas.get(spacePath) ?? new Schema();
  }

  // ────────────────────────────── чтение ──────────────────────────────

  get(uid: string): HNode | null {
    return this.byUid.get(uid) ?? null;
  }

  byFilePath(path: string): HNode | null {
    const uid = this.byPath.get(normalizePath(path));
    return uid ? (this.byUid.get(uid) ?? null) : null;
  }

  /** Узел, которому принадлежит произвольный путь: сам узел либо ближайший контейнер. */
  owningNode(path: string): HNode | null {
    const direct = this.byFilePath(path);
    if (direct) return direct;
    let dir = dirname(normalizePath(path));
    while (dir !== '') {
      const container = this.containerFile(dir);
      const node = container ? this.byFilePath(container) : null;
      /*
       * `folderPath` обязателен: лист, названный как папка пространства
       * (`Знания/Знания.md`), проходит `containerFile`, но контейнером не
       * является — без проверки он «владел» бы всем корнем пространства.
       */
      if (node?.folderPath) return node;
      dir = dirname(dir);
    }
    return null;
  }

  roots(): HNode[] {
    return this.rootUids.map((u) => this.byUid.get(u)).filter((n): n is HNode => !!n);
  }

  children(uid: string): HNode[] {
    const node = this.byUid.get(uid);
    if (!node) return [];
    return node.childUids.map((u) => this.byUid.get(u)).filter((n): n is HNode => !!n);
  }

  /** От родителя к корню. */
  ancestors(uid: string): HNode[] {
    const out: HNode[] = [];
    let cur = this.byUid.get(uid);
    let guard = 0;
    while (cur?.parentUid && guard++ < 1000) {
      const parent = this.byUid.get(cur.parentUid);
      if (!parent) break;
      out.push(parent);
      cur = parent;
    }
    return out;
  }

  /** Хлебные крошки «Книга → Глава → Тема» (§16.6, `hierarchy_path`). */
  breadcrumbs(uid: string): HNode[] {
    const node = this.byUid.get(uid);
    if (!node) return [];
    return [...this.ancestors(uid).reverse(), node];
  }

  siblings(uid: string): HNode[] {
    const node = this.byUid.get(uid);
    if (!node) return [];
    const family = node.parentUid ? this.children(node.parentUid) : this.roots();
    return family.filter((n) => n.uid !== uid);
  }

  isAncestorOf(a: string, b: string): boolean {
    if (a === b) return false;
    const an = this.byUid.get(a);
    const bn = this.byUid.get(b);
    if (!an || !bn) return false;
    // Контейнерность известна самому индексу — не выводим её из имени файла
    // заново: с нестандартным `indexFileName` вывод по имени промахивался.
    return an.folderPath !== null && isInside(an.folderPath, bn.path);
  }

  /** Проверка по путям — нужна canvas-guard'у, где узлов может и не быть в индексе. */
  isAncestorOfPath(candidateAncestorPath: string, descendantPath: string): boolean {
    return isAncestorPathOf(candidateAncestorPath, descendantPath, this.config.indexFileName);
  }

  isSelfOrAncestorPath(candidatePath: string, selfPath: string): boolean {
    return (
      normalizePath(candidatePath) === normalizePath(selfPath) ||
      this.isAncestorOfPath(candidatePath, selfPath)
    );
  }

  storages(parentUid: string): StorageFolder[] {
    return [...this.storagesByPath.values()]
      .filter((s) => s.parentUid === parentUid)
      .sort((a, b) => collator.compare(a.name, b.name));
  }

  /** Папки, лежащие прямо в корне пространства: узла-владельца у них нет. */
  rootStorages(spacePath: string): StorageFolder[] {
    const sp = normalizePath(spacePath);
    return [...this.storagesByPath.values()]
      .filter((s) => s.parentUid === '' && s.spacePath === sp)
      .sort((a, b) => collator.compare(a.name, b.name));
  }

  attachments(parentUid: string): AttachmentFile[] {
    return [...this.attachmentsByPath.values()].filter((a) => a.parentUid === parentUid);
  }

  storageAt(path: string): StorageFolder | null {
    return this.storagesByPath.get(normalizePath(path)) ?? null;
  }

  /**
   * Можно ли сделать папку узлом и на каком уровне он окажется.
   * `null` — папка вообще вне управляемого пространства.
   *
   * `missing` остаётся в ответе ради совместимости, но всегда пуст: обычные
   * папки между узлами больше не разрывают иерархию (см. «Прозрачные папки»).
   * Раньше здесь считалась цепочка предков, которых пришлось бы превратить в
   * узлы заодно, — и человек получал либо отказ, либо горсть ненужных заметок.
   */
  containerPlan(folderPath: string): { missing: { path: string; depth: number }[]; depth: number } | null {
    const p = normalizePath(folderPath);
    const space = this.spaceFor(p);
    if (!space || space.mode === 'off') return null;
    const spacePath = normalizePath(space.path);
    if (p === spacePath || !isInside(spacePath, p)) return null;

    return { missing: [], depth: this.nodeDepthFor(p) };
  }

  /**
   * Уровень, на котором окажется узел в этом месте: сколько узлов-предков над
   * ним. Обычные папки по дороге не считаются — они прозрачны.
   */
  nodeDepthFor(path: string): number {
    const space = this.spaceFor(path);
    if (!space) return 0;
    const spacePath = normalizePath(space.path);
    let dir = dirname(normalizePath(path));
    let depth = 0;
    while (dir !== '' && (dir === spacePath || isInside(spacePath, dir))) {
      if (dir === spacePath) break;
      if (this.containerFile(dir) !== null) depth += 1;
      dir = dirname(dir);
    }
    return depth;
  }

  /** Ближайший узел выше по пути — будущий родитель. */
  nearestNodeAbove(path: string): HNode | null {
    const space = this.spaceFor(path);
    if (!space) return null;
    const spacePath = normalizePath(space.path);
    let dir = dirname(normalizePath(path));
    while (dir !== '' && dir !== spacePath && isInside(spacePath, dir)) {
      const container = this.containerFile(dir);
      if (container) {
        const node = this.byFilePath(container);
        if (node) return node;
      }
      dir = dirname(dir);
    }
    return null;
  }

  /**
   * Существующий файл-контейнер папки, если он есть.
   *
   * Признаются оба имени — по папке и фиксированное `_index.md`: смена
   * соглашения не должна ронять уже собранный vault, а миграция идёт
   * отдельной командой и не обязана быть мгновенной.
   */
  containerFile(folderPath: string): string | null {
    const [first, second] = containerCandidates(
      normalizePath(folderPath),
      this.config.indexNaming,
      this.config.indexFileName,
    );
    if (this.fileSet.has(first)) return first;
    if (this.fileSet.has(second)) return second;
    return null;
  }

  /** Sidecar папки — нужен и для вложенных папок, которые узлам не принадлежат. */
  folderInfo(path: string): SidecarMeta | null {
    return this.host.folderMeta(normalizePath(path));
  }

  /**
   * Ленивое содержимое папки-хранилища (§4.3, свойство 1).
   * Вызывается только когда пользователь раскрыл папку в дереве.
   */
  listStorageChildren(folderPath: string, includeHidden = false): VaultEntry[] {
    return [...(this.childEntries.get(normalizePath(folderPath)) ?? [])]
      .filter((e) => includeHidden || !this.isHidden(e.path))
      .sort(compareEntries);
  }

  snapshot(): Snapshot {
    return {
      nodes: [...this.byUid.values()],
      storages: [...this.storagesByPath.values()],
      attachments: [...this.attachmentsByPath.values()],
    };
  }

  get size(): number {
    return this.byUid.size;
  }

  /** Пространство, которому принадлежит путь. null — свободная часть vault. */
  spaceFor(path: string): SpaceConfig | null {
    const p = normalizePath(path);
    let best: SpaceConfig | null = null;
    for (const space of this.config.spaces) {
      const sp = normalizePath(space.path);
      if (p === sp || isInside(sp, p)) {
        if (!best || sp.length > normalizePath(best.path).length) best = space;
      }
    }
    return best;
  }

  /**
   * Строгость, действующая для пути. §16.2: `00_Inbox` никогда не строгий —
   * это гарантируется ещё в `normalizeConfig`, здесь остаётся страховка на случай
   * пути, для которого пространства нет вовсе.
   */
  modeFor(path: string): 'off' | 'soft' | 'strict' | 'hard' {
    const p = normalizePath(path);
    if (isNeverStrict(p)) return 'off';
    return this.spaceFor(p)?.mode ?? 'off';
  }

  inManagedRoot(path: string): boolean {
    return this.spaceFor(path) !== null;
  }

  // ────────────────────────────── построение ──────────────────────────────

  /** Полная пересборка. Вызывается на layout-ready и по команде (§6). */
  rebuild(): void {
    this.byUid.clear();
    this.byPath.clear();
    this.storagesByPath.clear();
    this.attachmentsByPath.clear();
    this.rootUids = [];
    this.schemas.clear();
    this.orphanIndexes.clear();

    this.reloadEntries();

    for (const space of [...this.config.spaces].sort((a, b) => a.path.localeCompare(b.path))) {
      this.schemas.set(normalizePath(space.path), new Schema(space.levels));
      if (space.mode === 'off') continue;
      this.scanContainer(normalizePath(space.path), null, 0, space);
    }
  }

  /**
   * Инкрементальный апдейт по vault-событию (§6):
   * пересобираем только затронутое поддерево, а не весь vault.
   *
   * Возвращает путь папки, поддерево которой было пересобрано (null — рескана
   * узлов не было): вызывающий может не трогать родителя, если тот уже покрыт.
   * Одно rename-событие раньше давало до шести полных `reloadEntries`.
   */
  touch(path: string): string | null {
    const p = normalizePath(path);
    const space = this.spaceFor(p);
    if (!space || space.mode === 'off') {
      this.reloadEntries();
      /*
       * Пустой путь — это корень vault, а не «всё дерево».
       *
       * `isInside('', x)` истинно для любого непустого пути, поэтому
       * `dropSubtreeByPathPrefix('')` вычищал индекс целиком: после правки
       * порядка в корне (`patchFolder(ctx, '', …)` зовёт `touch('')`) все узлы
       * в дереве превращались в обычные папки — до ближайшей полной пересборки.
       * У корня узла нет, ронять нечего.
       */
      if (p !== '') this.dropSubtreeByPathPrefix(p);
      return null;
    }

    this.reloadEntries();

    const container = this.nearestContainerFolder(p, space);
    if (container === null) {
      // Путь оказался внутри папки-хранилища либо цепочка от корня прервана (ADR-9):
      // узлов там не бывает, трогать нечего — но родителя пересобрать надо,
      // потому что папка могла только что превратиться в хранилище или обратно.
      const fallback = this.nearestKnownContainer(p, space);
      if (fallback) return this.rescanContainer(fallback, space);
      return this.rescanSpace(space);
    }
    return this.rescanContainer(container, space);
  }

  /** Полный список путей перезагружаем целиком: это O(n) по памяти, без диска. */
  private reloadEntries(): void {
    // Состав папок изменился — прежние ответы про прозрачность недействительны.
    this.transparentCache.clear();
    this.childEntries.clear();
    this.fileSet.clear();
    this.folderSet.clear();
    for (const entry of this.host.listAll()) {
      const path = normalizePath(entry.path);
      if (path === '') continue;
      if (entry.isFolder) this.folderSet.add(path);
      else this.fileSet.add(path);
      const parent = dirname(path);
      const bucket = this.childEntries.get(parent);
      if (bucket) bucket.push({ path, isFolder: entry.isFolder });
      else this.childEntries.set(parent, [{ path, isFolder: entry.isFolder }]);
    }
  }

  /**
   * Папка, пересборка которой покроет изменения по этому пути.
   *
   * Раньше требовалась непрерывная цепочка контейнеров от корня пространства
   * (ADR-9): одна обычная папка по дороге — и путь считался «не нашим».
   * Теперь обычные папки прозрачны, поэтому просто поднимаемся до ближайшего
   * узла, а если его нет — до корня пространства.
   */
  private nearestContainerFolder(path: string, space: SpaceConfig): string | null {
    const spacePath = normalizePath(space.path);
    let dir = this.fileSet.has(path) ? dirname(path) : path;
    if (!isInside(spacePath, dir) && dir !== spacePath) return null;

    while (dir !== spacePath) {
      if (this.isHidden(dir)) return null;
      if (this.containerFile(dir) !== null) return dir;
      dir = dirname(dir);
      if (dir === '') return spacePath;
    }
    return spacePath;
  }

  /** Ближайший уже известный индексу контейнер (для отката при разрыве цепочки). */
  private nearestKnownContainer(path: string, space: SpaceConfig): string | null {
    const spacePath = normalizePath(space.path);
    let dir = dirname(path);
    let guard = 0;
    while (guard++ < 100) {
      if (dir === spacePath) return spacePath;
      if (!isInside(spacePath, dir)) return null;
      const container = this.containerFile(dir);
      if (container && this.byFilePath(container)) return dir;
      dir = dirname(dir);
    }
    return null;
  }

  /** Возвращает путь пересобранной папки — им отчитывается `touch`. */
  private rescanSpace(space: SpaceConfig): string {
    const spacePath = normalizePath(space.path);
    // dropSubtreeByPathPrefix сам вычищает rootUids по каждому узлу.
    this.dropSubtreeByPathPrefix(spacePath);
    this.scanContainer(spacePath, null, 0, space);
    return spacePath;
  }

  private rescanContainer(folderPath: string, space: SpaceConfig): string {
    const spacePath = normalizePath(space.path);
    if (folderPath === spacePath) return this.rescanSpace(space);
    const indexPath = this.containerFile(folderPath);
    const existing = indexPath ? this.byFilePath(indexPath) : null;
    if (!existing) {
      // Контейнер новый (или перестал быть контейнером) — пересобираем его родителя.
      const parentDir = dirname(folderPath);
      const parentSpace = this.spaceFor(parentDir);
      if (parentSpace) return this.rescanContainer(parentDir, parentSpace);
      return this.rescanSpace(space);
    }
    const parentUid = existing.parentUid;
    const depth = existing.depth;
    const order = existing.order;
    this.dropSubtreeByPathPrefix(folderPath);
    const node = this.scanContainer(folderPath, parentUid, depth, space, order);
    if (!node) return folderPath;

    // `register` дописывает узел в конец списка детей, а до этого
    // `dropSubtreeByPathPrefix` его оттуда убрал — без пересортировки порядок
    // родителя после каждого touch расползался бы к порядку событий.
    if (parentUid) {
      const parent = this.byUid.get(parentUid);
      if (parent) {
        if (!parent.childUids.includes(node.uid)) parent.childUids.push(node.uid);
        this.sortChildren(parent);
      }
      return folderPath;
    }
    if (!this.rootUids.includes(node.uid)) this.rootUids.push(node.uid);
    this.sortRoots();
    return folderPath;
  }

  /**
   * Удаляет из индекса всё, что лежит внутри пути (и сам путь).
   *
   * Поддеревья вложенных пространств не трогаются: их узлы регистрирует и
   * сбрасывает собственный проход этих пространств. Без этой границы рескан
   * внешнего пространства ронял чужие узлы, и до ближайшего touch внутри
   * вложенного они пропадали из индекса.
   */
  private dropSubtreeByPathPrefix(prefix: string): void {
    const p = normalizePath(prefix);
    const scope = this.spaceKeyOf(p);
    const sameSpace = (path: string) => this.spaceKeyOf(path) === scope;
    const doomed: HNode[] = [];
    for (const node of this.byUid.values()) {
      if ((node.path === p || isInside(p, node.path) || node.folderPath === p) && sameSpace(node.path)) {
        doomed.push(node);
      }
    }
    for (const node of doomed) {
      this.byUid.delete(node.uid);
      this.byPath.delete(node.path);
      if (node.parentUid) {
        const parent = this.byUid.get(node.parentUid);
        if (parent) parent.childUids = parent.childUids.filter((u) => u !== node.uid);
      }
      this.rootUids = this.rootUids.filter((u) => u !== node.uid);
    }
    for (const key of [...this.storagesByPath.keys()]) {
      if ((key === p || isInside(p, key)) && sameSpace(key)) this.storagesByPath.delete(key);
    }
    for (const key of [...this.attachmentsByPath.keys()]) {
      if ((key === p || isInside(p, key)) && sameSpace(key)) this.attachmentsByPath.delete(key);
    }
    for (const key of [...this.orphanIndexes]) {
      if ((key === p || isInside(p, key)) && sameSpace(key)) this.orphanIndexes.delete(key);
    }
  }

  /** Ключ пространства, которому принадлежит путь; null — свободная часть vault. */
  private spaceKeyOf(path: string): string | null {
    const space = this.spaceFor(path);
    return space ? normalizePath(space.path) : null;
  }

  /** Корень другого пространства из конфигурации — его сканирует не наш проход. */
  private isForeignSpaceRoot(path: string, space: SpaceConfig): boolean {
    const sp = normalizePath(space.path);
    const p = normalizePath(path);
    return this.config.spaces.some((s) => {
      const other = normalizePath(s.path);
      return other === p && other !== sp;
    });
  }

  /**
   * Содержимое папки: узлы, обычные папки и вложения.
   *
   * Вынесено отдельно, потому что зовётся из двух мест — для папки узла и для
   * прозрачной папки. Во втором случае `ownerUid` и `childDepth` приходят от
   * ближайшего узла сверху, поэтому обычная папка не сдвигает уровень.
   */
  private scanEntries(
    folderPath: string,
    ownerUid: string | null,
    childDepth: number,
    space: SpaceConfig,
    selfContainer: string | null,
  ): HNode[] {
    const entries = [...(this.childEntries.get(folderPath) ?? [])].sort(compareEntries);
    const childNodes: HNode[] = [];

    for (const entry of entries) {
      if (this.isHidden(entry.path)) continue;

      if (entry.isFolder) {
        if (this.isForeignSpaceRoot(entry.path, space)) {
          /*
           * Корень вложенного пространства сканирует его собственный проход
           * rebuild. Здесь он остаётся обычной папкой — иначе каждый его узел
           * регистрировался бы дважды: за внешним пространством и за своим,
           * и `roots()` возвращал дубли.
           */
          this.registerStorage(entry.path, ownerUid, childDepth, space);
          continue;
        }
        if (this.containerFile(entry.path) !== null) {
          const child = this.scanContainer(entry.path, ownerUid, childDepth, space);
          if (child) childNodes.push(child);
        } else {
          this.registerStorage(entry.path, ownerUid, childDepth, space);

          /*
           * Прозрачная папка.
           *
           * Если внутри есть узлы, идём вглубь, **не меняя ни уровень, ни
           * владельца**: обычная папка группирует файлы, но иерархию не
           * образует и не разрывает. Раньше здесь стоял отказ (ADR-9), и
           * из-за него узел под обычной папкой был невыразим — приходилось
           * объявлять вложенное пространство или плодить лишние заметки.
           *
           * Если узлов внутри нет — не заходим вовсе: папки вложений и
           * выгрузки кода не должны попадать в иерархию и стоить времени.
           */
          if (this.subtreeHasNodes(entry.path)) {
            childNodes.push(...this.scanTransparent(entry.path, ownerUid, childDepth, space));
          }
        }
        continue;
      }

      // Файл самого контейнера в дети не берём.
      if (selfContainer !== null && entry.path === selfContainer) continue;
      const name = basename(entry.path);
      if (name === this.config.indexFileName) continue;
      const kind = NODE_EXTENSIONS[extname(entry.path).toLowerCase()];
      if (!kind) {
        if (ownerUid) {
          this.attachmentsByPath.set(entry.path, {
            path: entry.path,
            name,
            parentUid: ownerUid,
            depth: childDepth,
          });
        }
        continue;
      }
      // Файл-лист. Если рядом лежит одноимённая папка с `_index.md` — она уже стала узлом,
      // а файл считаем осиротевшим дублем и в узлы не берём.
      const twinFolder = joinPath(folderPath, stem(entry.path));
      if (this.folderSet.has(twinFolder) && this.containerFile(twinFolder) !== null) continue;
      const leaf = this.makeNode(entry.path, null, kind, childDepth, ownerUid, space);
      if (leaf) {
        this.register(leaf, ownerUid);
        childNodes.push(leaf);
      }
    }

    return childNodes;
  }

  /**
   * ADR-8: нет файла-узла ⇒ обычная папка. Как папка она видна всегда.
   * Пустой parentUid означает «лежит прямо в корне пространства»: там
   * узла-владельца нет, но папка всё равно должна быть видна и доступна.
   */
  private registerStorage(path: string, ownerUid: string | null, depth: number, space: SpaceConfig): void {
    const meta = this.host.folderMeta(path);
    this.storagesByPath.set(path, {
      path,
      name: basename(path),
      icon: cleanIcon(meta?.icon),
      description: cleanText(meta?.description),
      label: readLabel(meta?.label),
      titleColor: readTitleColor(meta?.titleColor),
      labelOwn: meta?.labelOwn === 'true',
      parentUid: ownerUid ?? '',
      spacePath: normalizePath(space.path),
      depth,
      looksLikeNode: this.storageLooksLikeNode(path),
    });
  }

  /** Обход прозрачной папки: свои узлы она отдаёт наверх, ближайшему узлу. */
  private scanTransparent(
    folderPath: string,
    ownerUid: string | null,
    childDepth: number,
    space: SpaceConfig,
  ): HNode[] {
    return this.scanEntries(folderPath, ownerUid, childDepth, space, null);
  }

  /**
   * Есть ли внутри папки хоть один узел — на любой глубине.
   *
   * От ответа зависит, прозрачна папка или это обычное хранилище. Проверка
   * дешёвая: до `frontmatter` дело доходит только для `.md` и `.canvas`,
   * поэтому папка с двумя сотнями `.js` стоит один проход по именам.
   */
  private subtreeHasNodes(folderPath: string): boolean {
    const cached = this.transparentCache.get(folderPath);
    if (cached !== undefined) return cached;

    let found = false;
    for (const entry of this.childEntries.get(folderPath) ?? []) {
      if (this.isHidden(entry.path)) continue;
      if (entry.isFolder) {
        // Корень чужого пространства узлов ЭТОМУ пространству не даёт — иначе
        // папка становилась прозрачной, и её свободные файлы затягивались в
        // иерархию внешнего пространства (родня грабли №39).
        if (this.config.spaces.some((sp) => normalizePath(sp.path) === entry.path)) continue;
        if (this.containerFile(entry.path) !== null || this.subtreeHasNodes(entry.path)) {
          found = true;
          break;
        }
        continue;
      }
      if (!NODE_EXTENSIONS[extname(entry.path).toLowerCase()]) continue;
      const fm = this.host.frontmatter(entry.path);
      if (fm && typeof fm['ns-uid'] === 'string' && fm['ns-uid'] !== '') {
        found = true;
        break;
      }
    }

    this.transparentCache.set(folderPath, found);
    return found;
  }

  /**
   * Разбор контейнера. `folderPath` — папка-контейнер (для корня пространства это
   * сама папка пространства: она виртуальный контейнер, узлом не является).
   * Возвращает узел этой папки, если он есть.
   */
  private scanContainer(
    folderPath: string,
    parentUid: string | null,
    depth: number,
    space: SpaceConfig,
    knownOrder?: number,
  ): HNode | null {
    const spacePath = normalizePath(space.path);
    const isSpaceRoot = folderPath === spacePath;
    const schema = this.schemaFor(spacePath);

    let selfNode: HNode | null = null;
    const selfContainer = isSpaceRoot ? null : this.containerFile(folderPath);
    if (!isSpaceRoot) {
      if (!selfContainer) return null;
      selfNode = this.makeNode(selfContainer, folderPath, 'note', depth, parentUid, space, knownOrder);
      if (!selfNode) return null;
      this.register(selfNode, parentUid);
    } else {
      // Файл-узел в самой папке пространства узлом не становится: у него нет родителя (§4.1).
      const orphan = joinPath(spacePath, this.config.indexFileName);
      if (this.fileSet.has(orphan)) {
        // Отмечаем факт для диагностики, но дерево из-за него не строим.
        this.orphanIndexes.add(orphan);
      }
    }

    const childDepth = isSpaceRoot ? depth : depth + 1;
    const ownerUid = selfNode ? selfNode.uid : null;
    const childNodes = this.scanEntries(folderPath, ownerUid, childDepth, space, selfContainer);

    // Порядок детей и нарушения, зависящие от состава детей.
    const owner = selfNode;
    if (owner) {
      owner.childUids = childNodes.map((c) => c.uid);
      this.sortChildren(owner);
      if (childNodes.length > 0 && !schema.allowedChildType(owner.typeName)) {
        pushViolation(owner, {
          code: 'PARENT_IS_LEAF_TYPE',
          message: `«${schema.level(owner.typeName)?.label ?? owner.typeName}» не может иметь детей по схеме, а дети есть`,
          path: owner.path,
        });
      }
    } else if (isSpaceRoot) {
      // Рескан корня зовётся и из touch: без проверки узел попадал бы в список дважды.
      for (const c of childNodes) {
        if (!this.rootUids.includes(c.uid)) this.rootUids.push(c.uid);
      }
      this.sortRoots();
    }

    return selfNode;
  }

  /** Осиротевшие `_index.md`: лежат там, где узлом стать не могут (§8.3, ORPHAN_INDEX). */
  orphanIndexPaths(): string[] {
    return [...this.orphanIndexes];
  }

  private register(node: HNode, parentUid: string | null): void {
    this.byUid.set(node.uid, node);
    this.byPath.set(node.path, node.uid);
    if (parentUid) {
      const parent = this.byUid.get(parentUid);
      if (parent && !parent.childUids.includes(node.uid)) parent.childUids.push(node.uid);
    }
  }

  private sortChildren(parent: HNode): void {
    const nodes = parent.childUids.map((u) => this.byUid.get(u)).filter((n): n is HNode => !!n);
    nodes.sort(compareNodes);
    parent.childUids = nodes.map((n) => n.uid);
  }

  private sortRoots(): void {
    const nodes = this.rootUids.map((u) => this.byUid.get(u)).filter((n): n is HNode => !!n);
    nodes.sort(compareNodes);
    this.rootUids = nodes.map((n) => n.uid);
  }

  private makeNode(
    path: string,
    folderPath: string | null,
    kind: NodeKind,
    depth: number,
    parentUid: string | null,
    space: SpaceConfig,
    knownOrder?: number,
  ): HNode | null {
    if (!this.fileSet.has(path)) return null;
    const schema = this.schemaFor(normalizePath(space.path));
    const fm = kind === 'note' ? this.host.frontmatter(path) : null;
    const meta = kind === 'canvas' ? this.host.canvasMeta(path) : null;

    const rawName = folderPath ? basename(folderPath) : stem(path);
    const title = stripNumberPrefix(rawName);
    const typeName = schema.typeNameAt(depth);

    const uid = pickUid(fm?.['ns-uid'], meta?.uid, this.uidHints.get(path), path);
    // Кэш (или sidecar канваса) догнал — подсказка больше не нужна.
    if (this.uidHints.has(path) && (typeof fm?.['ns-uid'] === 'string' || typeof meta?.uid === 'string')) {
      this.uidHints.delete(path);
    }
    /*
     * `knownOrder` — только фолбэк на окно, пока frontmatter не разобран.
     * Стоило ему быть приоритетнее — и внешняя правка `ns-order` в файле
     * контейнера молча затиралась прежним порядком до полной пересборки.
     */
    const order = pickOrder(fm?.['ns-order'], meta?.order, knownOrder, readNumberPrefix(rawName));

    const node: HNode = {
      uid,
      path,
      folderPath,
      kind,
      title,
      depth,
      typeName,
      parentUid,
      childUids: [],
      order,
      icon: pickIcon(fm?.['ns-icon'], meta?.icon),
      form: pickForm(fm?.['ns-form']),
      label: readLabel(fm?.['ns-label'] ?? meta?.label),
      titleColor: readTitleColor(fm?.['ns-title-color'] ?? meta?.titleColor),
      labelOwn: (fm?.['ns-label-own'] ?? meta?.labelOwn) === true || (fm?.['ns-label-own'] ?? meta?.labelOwn) === 'true',
      description: cleanText(
        typeof fm?.['ns-description'] === 'string' ? fm['ns-description'] : meta?.description,
      ),
      violations: [],
      spacePath: normalizePath(space.path),
      zone: pickZone(fm?.['zone'] ?? fm?.['ns-zone'], space.zone),
      freshness: pickFreshness(fm?.['freshness'] ?? fm?.['ns-freshness']),
    };

    // Нарушения, вычислимые из самого узла.
    if (!schema.depthAllowed(depth)) {
      pushViolation(node, {
        code: 'DEPTH_EXCEEDED',
        message: `Глубина ${depth} выходит за пределы схемы (${schema.levels.length} уровней, последний уровень не рекурсивен)`,
        path,
      });
    } else if (!schema.kindAllowed(typeName, kind)) {
      pushViolation(node, {
        code: 'KIND_NOT_ALLOWED',
        message: `На уровне «${schema.level(typeName)?.label ?? typeName}» ${kind === 'canvas' ? 'канвас' : 'заметка'} не разрешён`,
        path,
      });
    }
    if (kind === 'canvas' && folderPath && !space.canvasContainer) {
      pushViolation(node, {
        code: 'KIND_NOT_ALLOWED',
        message: 'Канвас всегда лист: контейнером быть не может (§7.1)',
        path,
      });
    }
    // §4.2: `ns-parent` — зеркало. Расхождение = сигнал о постороннем вмешательстве.
    const declaredParent = fm?.['ns-parent'];
    if (typeof declaredParent === 'string' && declaredParent !== '') {
      const actual = parentUid;
      /*
       * У корневого узла родителя нет вовсе: непустой ns-parent здесь — то же
       * расхождение (узел вытащили в корень в обход плагина). Свои операции
       * чисты: syncMirror удаляет ns-parent у корней, create его не пишет.
       */
      const mismatch = actual
        ? !isSyntheticUid(actual) && declaredParent !== actual
        : true;
      if (mismatch) {
        pushViolation(node, {
          code: 'PARENT_MISMATCH',
          message: 'Поле ns-parent не совпадает с положением файла — файл двигали в обход плагина',
          path,
        });
      }
    }
    // Исключения (§12): узел помечен «оставить как есть» — нарушения гасим.
    if (this.config.exceptions.includes(uid)) node.violations = [];
    return node;
  }

  /**
   * Мягкая подсказка §4.3: в папке-хранилище лежат `.md` с `ns-uid`.
   * Смотрим только прямых детей и только если их немного — чтобы `node_modules`
   * не превратил подсказку в обход десятков тысяч файлов.
   */
  private storageLooksLikeNode(folderPath: string): boolean {
    const entries = this.childEntries.get(folderPath) ?? [];
    if (entries.length > 40) return false;
    let checked = 0;
    for (const entry of entries) {
      if (entry.isFolder || extname(entry.path).toLowerCase() !== '.md') continue;
      if (++checked > 20) break;
      const fm = this.host.frontmatter(entry.path);
      if (fm && typeof fm['ns-uid'] === 'string') return true;
    }
    return false;
  }

  private isHidden(path: string): boolean {
    const name = basename(path);
    if (name.startsWith('.')) return true;
    return this.config.hiddenFolders.some((h) => {
      const hn = normalizePath(h);
      return name === hn || path === hn || isInside(hn, path);
    });
  }

  // ────────────────────────── API для смежных слоёв ──────────────────────────

  /**
   * §16.4 — куда законно положить узел такого типа. Для подсказок ИИ конвейеру разбора.
   */
  suggestParents(kind: NodeKind, typeHint?: string): HNode[] {
    const out: HNode[] = [];
    for (const node of this.byUid.values()) {
      const schema = this.schemaFor(node.spacePath);
      const space = this.spaceFor(node.spacePath);
      // §7.1 — канвас контейнером быть не может, значит и родителем тоже.
      if (node.kind === 'canvas' && !node.folderPath && !(space?.canvasContainer ?? false)) continue;
      const childType = schema.allowedChildType(node.typeName);
      if (!childType) continue;
      if (typeHint && childType !== typeHint) continue;
      if (!schema.kindAllowed(childType, kind)) continue;
      if (!schema.depthAllowed(node.depth + 1)) continue;
      out.push(node);
    }
    return out.sort(compareNodes);
  }

  /** §16.5 — поддерево для диалога публикации: узел, его потомки, зоны и предвыбор. */
  publishTree(root: HNode): PublishNode[] {
    const out: PublishNode[] = [];
    const walk = (node: HNode, depth: number) => {
      const sameZone = !node.zone || !root.zone || node.zone === root.zone;
      const isLocal = node.zone === 'local';
      out.push({
        node,
        depth,
        // §16.5.2 — дефолт по зоне, а не «всё включено».
        preselected: depth === 0 ? true : sameZone && !isLocal,
        reason: isLocal ? 'останется дома (зона local)' : undefined,
      });
      for (const child of this.children(node.uid)) walk(child, depth + 1);
    };
    walk(root, 0);
    return out;
  }
}

// ────────────────────────────── помощники ──────────────────────────────

/** §16.2 — `00_Inbox` никогда не строгий, вне зависимости от конфигурации. Захардкожено. */
export function isNeverStrict(path: string): boolean {
  const p = normalizePath(path);
  return NEVER_STRICT.some((never) => p === never || isInside(never, p));
}

/**
 * Единственная точка, где применяется хардкод §16.2: дальше по коду —
 * и в дереве, и в guard'е, и в операциях — пространство уже честно off.
 */
function normalizeConfig(config: IndexConfig): IndexConfig {
  return {
    ...config,
    spaces: config.spaces.map((space) =>
      isNeverStrict(space.path) && space.mode !== 'off' ? { ...space, mode: 'off' } : space,
    ),
  };
}

function pushViolation(node: HNode, v: Violation): void {
  if (!node.violations.some((x) => x.code === v.code && x.path === v.path)) node.violations.push(v);
}

function isSyntheticUid(uid: string): boolean {
  return uid.startsWith('p:');
}

/** uid из frontmatter/sidecar/подсказки; если ничего нет — синтетический из пути. */
function pickUid(
  fmUid: unknown,
  metaUid: string | undefined,
  hint: string | undefined,
  path: string,
): string {
  if (typeof fmUid === 'string' && fmUid.trim() !== '') return fmUid.trim();
  if (typeof metaUid === 'string' && metaUid.trim() !== '') return metaUid.trim();
  if (typeof hint === 'string' && hint.trim() !== '') return hint.trim();
  // Индекс никогда не пишет в файлы при построении (§6) — поэтому синтетический uid.
  return `p:${path}`;
}

export function isPathUid(uid: string): boolean {
  return isSyntheticUid(uid);
}

function pickOrder(
  fmOrder: unknown,
  metaOrder: number | undefined,
  knownOrder: number | undefined,
  prefix: number | null,
): number {
  if (typeof fmOrder === 'number' && Number.isFinite(fmOrder)) return fmOrder;
  if (typeof fmOrder === 'string' && fmOrder.trim() !== '' && Number.isFinite(Number(fmOrder))) {
    return Number(fmOrder);
  }
  if (typeof metaOrder === 'number' && Number.isFinite(metaOrder)) return metaOrder;
  if (typeof knownOrder === 'number' && Number.isFinite(knownOrder)) return knownOrder;
  if (prefix !== null) return prefix;
  return Number.MAX_SAFE_INTEGER; // без порядка — в конец, но по алфавиту
}

/** Иконка из frontmatter/sidecar. Пустая строка = «вернуть иконку по умолчанию». */
function pickIcon(fmIcon: unknown, metaIcon: string | undefined): string | undefined {
  const raw = typeof fmIcon === 'string' && fmIcon.trim() !== '' ? fmIcon : metaIcon;
  return cleanIcon(typeof raw === 'string' ? raw : undefined);
}

function cleanIcon(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().replace(/^lucide-/, '');
  return clean === '' ? undefined : clean;
}

function cleanText(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim();
  return clean === '' ? undefined : clean;
}

/** Неизвестная форма молча становится базовой: чужой `ns-form` не должен ломать дерево. */
function pickForm(raw: unknown): DocFormName | undefined {
  return isDocFormName(raw) ? raw : undefined;
}

function pickZone(raw: unknown, fallback?: Zone): Zone | undefined {
  const allowed: Zone[] = ['local', 'sync', 'shared', 'public'];
  if (typeof raw === 'string' && (allowed as string[]).includes(raw)) return raw as Zone;
  return fallback;
}

function pickFreshness(raw: unknown): Freshness | undefined {
  const allowed: Freshness[] = ['fresh', 'aging', 'stale'];
  if (typeof raw === 'string' && (allowed as string[]).includes(raw)) return raw as Freshness;
  return undefined;
}

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

function compareNodes(a: HNode, b: HNode): number {
  if (a.order !== b.order) return a.order - b.order;
  return collator.compare(a.path, b.path);
}

function compareEntries(a: VaultEntry, b: VaultEntry): number {
  return collator.compare(a.path, b.path);
}
