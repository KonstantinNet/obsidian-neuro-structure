/**
 * Neuro Structure — первый слой «Нейромозга».
 *
 * Иерархия хранится в файловой системе (ADR-1): папка + `_index.md`.
 * В дереве каталогов цикл невыразим, поэтому алгоритм проверки ацикличности
 * не нужен вообще, а vault остаётся валидным Obsidian-vault'ом без плагина (§15.10).
 */
import { Notice, Plugin, TFolder, parseYaml, normalizePath } from 'obsidian';

import { DEFAULT_SETTINGS, NsSettingTab, type NsSettings } from './settings';
import {
  HierarchyIndex,
  type IndexConfig,
  type IndexHost,
  type SpaceConfig,
  type VaultEntry,
} from './model/index-store';
import { MetaRegistry } from './model/meta-registry';
import { UndoStack } from './util/undo';
import { isLegacyDefaultSchema } from './model/schema';
import { SPACES_FILE, parseSpacesYaml } from './model/spaces';
import type { HNode, NodeKind, Verdict } from './model/types';
import { NsError } from './model/types';
import { isSortMode } from './model/sort';
import { matchText } from './model/query';

import { MutationLock } from './guard/mutation-lock';
import { VaultGuard } from './guard/vault-guard';
import { CanvasGuard } from './guard/canvas-guard';
import { around } from 'monkey-around';
import type { GuardVerdict } from './guard/verdict';

import { SerialQueue } from './util/debounce';
import {
  basename,
  isDotted,
  joinPath,
} from './util/paths';
import { appendRaw, readRaw, writeRaw } from './util/adapter-io';

import { checkMove, moveNode } from './ops/move';
import { refreshChildrenBlocks, regenerateChildrenBlock } from './ops/children-block';
import type { OpsContext } from './ops/context';

import { FolderTimes } from './plugin/folder-times';
import { registerCommands } from './plugin/commands';
import { registerVaultEvents } from './plugin/vault-events';
import * as metaCommands from './plugin/meta-commands';
import * as fileActions from './plugin/file-actions';
import * as createFlows from './plugin/create-flows';
import {
  commandMakeSpace,
  commandStripPrefixes,
  commandUnmakeSpace,
  createSpacesFile,
} from './plugin/spaces-commands';
import { HierarchyView, VIEW_TYPE_NS } from './ui/tree-view';
import { ReadView, VIEW_TYPE_READ, type ReadSource } from './ui/read-view';
import { CodeView, VIEW_TYPE_CODE } from './ui/code-view';
import { sanitizeExtensions } from './model/code-languages';
import { MoveModal } from './ui/move-modal';
import { ConflictModal, type ConflictChoice } from './ui/conflict-modal';

/** Куда создаём. Явный адрес вместо догадки «наверное, в корень». */
export type CreateTarget =
  | { type: 'space' }
  | { type: 'node'; uid: string }
  | { type: 'folder'; path: string };

const HIDE_EXPLORER_CLASS = 'ns-hide-native-explorer';
const HIDE_PROPERTIES_CLASS = 'ns-hide-properties';
const JOURNAL_DIR = '.neuro/journal';
/**
 * Реестр метаданных (§4.2). Лежит в vault, а не в `data.json`, по трём причинам:
 * едет вместе с заметками при любой синхронизации, переживает переустановку
 * плагина и пишется отдельно от настроек — с дебаунсом, а не блобом на каждый клик.
 */
const META_FILE = '.neuro/meta.json';
const META_SAVE_DELAY = 500;

export default class NeuroStructurePlugin extends Plugin {
  settings!: NsSettings;
  /** Метаданные по путям. Источник истины — `.neuro/meta.json`. */
  meta = new MetaRegistry();
  private metaSaveTimer: number | null = null;
  /** Обратные действия для файловых операций: удаление, переезд, переименование. */
  readonly undoStack = new UndoStack();
  /** Время папок: у `TFolder` нет `stat`, читаем через adapter и кэшируем. */
  private folderTimes = new FolderTimes(this.app, () => this.requestRender());
  private metaSaved = 0;
  index!: HierarchyIndex;
  lock = new MutationLock();
  private readerRefreshTimer: number | null = null;
  /** Очередь guard-реакций; снаружи её трогает только plugin/vault-events. */
  readonly queue = new SerialQueue();
  guard!: VaultGuard;
  canvasGuard!: CanvasGuard;
  private guardsRegistered = false;
  private newNoteIntercepted = false;
  private spacesProblems: string[] = [];

  async onload(): Promise<void> {
    await this.loadSettings();

    this.index = new HierarchyIndex(this.createIndexHost(), this.buildIndexConfig([]));

    const ops = this.ops();
    this.guard = new VaultGuard(ops, this.index, {
      askUser: (verdict) => this.askUser(verdict),
      addException: (uid) => this.addException(uid),
      requestRender: () => this.requestRender(),
      journal: (line) => this.appendJournal(line),
    });
    this.canvasGuard = new CanvasGuard(this, this.app, this.index, this.lock, {
      journal: (line) => this.appendJournal(line),
      mode: () => this.settings.canvasGuard,
      spaceMode: (path) => this.index.modeFor(path),
    });

    this.registerView(VIEW_TYPE_NS, (leaf) => new HierarchyView(leaf, this));
    this.registerView(VIEW_TYPE_READ, (leaf) => new ReadView(leaf, this));
    this.registerCodeViewer();
    this.addRibbonIcon('list-tree', 'Иерархия', () => void this.activateView());
    this.addSettingTab(new NsSettingTab(this.app, this));
    registerCommands(this);
    this.applyNativeExplorerVisibility();
    this.applyPropertiesVisibility();

    this.interceptNewNoteCommand();

    // §6: индекс строим не в onload — там vault ещё не готов.
    this.app.workspace.onLayoutReady(async () => {
      await this.reloadSpaces();
      this.index.rebuild();
      this.pruneMeta();
      this.registerVaultEvents(); // хуки вешаем ПОСЛЕ первой сборки
      this.requestRender();
    });
  }

  onunload(): void {
    if (this.readerRefreshTimer !== null) window.clearTimeout(this.readerRefreshTimer);
    // Дебаунс мог не успеть сработать — дописываем реестр немедленно, иначе
    // выключение плагина сразу после правки метки её потеряет.
    void this.flushMeta();
    // ADR-4: классы снимаются — всё возвращается мгновенно и ничего не ломается.
    document.body.removeClass(HIDE_EXPLORER_CLASS);
    document.body.removeClass(HIDE_PROPERTIES_CLASS);
  }

  // ────────────────────────────── настройки ──────────────────────────────

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<NsSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, stored ?? {});
    if (!Array.isArray(this.settings.schema) || this.settings.schema.length === 0) {
      this.settings.schema = DEFAULT_SETTINGS.schema;
    } else if (isLegacyDefaultSchema(this.settings.schema)) {
      /*
       * Схема хранится в настройках целиком, поэтому изменение умолчания само
       * до старых установок не доезжает: у человека остаётся снимок прежних
       * правил, и «Канвас» в окне создания так и не появляется. Обновляем
       * только нетронутую схему — сравнением с прошлым умолчанием; свою
       * правленую не трогаем, она его, а не наша.
       */
      this.settings.schema = DEFAULT_SETTINGS.schema;
      await this.saveData(this.settings);
      console.debug('[neuro-structure] схема обновлена: канвас разрешён на верхнем уровне');
    }
    if (!this.settings.canvasMeta) this.settings.canvasMeta = {};
    if (!this.settings.folderMeta) this.settings.folderMeta = {};
    if (!this.settings.fileMeta) this.settings.fileMeta = {};
    await this.loadMeta();
  }

  /**
   * Читает реестр и, если файла ещё нет, переливает в него старые карты из
   * `data.json`.
   *
   * Миграция односторонняя и безопасная: старые поля не удаляются до тех пор,
   * пока новый файл не записан. Если запись не удалась, следующий запуск
   * повторит перенос с теми же данными.
   */
  private async loadMeta(): Promise<void> {
    const raw = await readRaw(this.app.vault.adapter, META_FILE);
    if (raw !== null) {
      try {
        this.meta = MetaRegistry.parse(JSON.parse(raw));
      } catch (err) {
        console.error('[neuro-structure] .neuro/meta.json испорчен, читаю из настроек', err);
        this.meta = new MetaRegistry();
      }
    } else {
      this.meta = new MetaRegistry();
    }
    this.metaSaved = this.meta.revision;

    /*
     * Корневой порядок раньше писался в реестр отдельной записью и навсегда
     * перекрывал выбор в настройках. Переносим его туда, где ему место.
     */
    const rootSort = this.meta.get('')?.sort;
    if (rootSort !== undefined) {
      if (isSortMode(rootSort)) this.settings.sortMode = rootSort;
      this.meta.remove('');
      await this.flushMeta();
      await this.saveData(this.settings);
    }

    const legacy = [this.settings.folderMeta, this.settings.fileMeta, this.settings.canvasMeta];
    if (!legacy.some((store) => store && Object.keys(store).length > 0)) return;

    for (const store of legacy) this.meta.merge(store);
    await this.flushMeta();

    // Старые карты вычищаем только после удачной записи нового файла.
    this.settings.canvasMeta = {};
    this.settings.folderMeta = {};
    this.settings.fileMeta = {};
    await this.saveData(this.settings);
    console.debug('[neuro-structure] метаданные переехали в', META_FILE);
  }

  /** Немедленная запись реестра. Пустой реестр файл не создаёт. */
  async flushMeta(): Promise<void> {
    if (this.metaSaveTimer !== null) {
      window.clearTimeout(this.metaSaveTimer);
      this.metaSaveTimer = null;
    }
    if (this.meta.revision === this.metaSaved) return;
    const revision = this.meta.revision;
    try {
      await writeRaw(this.app.vault.adapter, META_FILE, JSON.stringify(this.meta.toJSON(), null, 2));
      this.metaSaved = revision;
    } catch (err) {
      console.error('[neuro-structure] не удалось записать', META_FILE, err);
    }
  }

  /**
   * Отложенная запись: метку меняют кликом, и писать файл на каждый клик
   * незачем. Дебаунс, а не «раз в N секунд»: пауза в полсекунды человеком
   * не замечается, а серия правок схлопывается в одну запись.
   */
  private scheduleMetaSave(): void {
    if (this.meta.revision === this.metaSaved) return;
    if (this.metaSaveTimer !== null) window.clearTimeout(this.metaSaveTimer);
    this.metaSaveTimer = window.setTimeout(() => {
      this.metaSaveTimer = null;
      void this.flushMeta();
    }, META_SAVE_DELAY);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.index.setConfig(this.buildIndexConfig(this.index.getConfig().spaces));
    await this.reloadSpaces();
    this.index.rebuild();
    this.requestRender();
  }

  /**
   * Сохранение без пересборки индекса и без перерисовки.
   *
   * `saveSettings` перечитывает пространства и пересобирает дерево — это верно
   * для настроек, но разорительно для мелочей вроде «какие узлы раскрыты».
   * Раньше состояние раскрытия шло через тяжёлый путь, и каждая прокрутка
   * в режиме чтения сбрасывала читателя в начало документа.
   */
  async persist(): Promise<void> {
    await this.saveData(this.settings);
    this.scheduleMetaSave();
  }

  /**
   * §16.2 — источник истины по пространствам: `.neuro/spaces.yaml`.
   * Если файла нет, работает список `roots` из настроек: иначе плагин был бы
   * неработоспособен вне полной сборки «Нейромозга».
   */
  async reloadSpaces(): Promise<void> {
    let spaces: SpaceConfig[] = [];
    this.spacesProblems = [];

    // §16.3: `.neuro/` — папка с точки, vault её не индексирует. Только adapter.
    const text = await readRaw(this.app.vault.adapter, SPACES_FILE);
    if (text !== null) {
      try {
        const parsed = parseSpacesYaml(text, (t) => parseYaml(t), {
          levels: this.settings.schema,
          numberPrefix: this.settings.numberPrefix,
          canvasContainer: this.settings.canvasCanBeContainer,
        });
        spaces = parsed.spaces;
        this.spacesProblems = parsed.problems;
        for (const p of parsed.problems) console.warn('[neuro-structure] spaces.yaml:', p);
      } catch (err) {
        console.error('[neuro-structure] не удалось прочитать spaces.yaml', err);
      }
    }

    if (spaces.length === 0) {
      spaces = this.settings.roots.map((path) => ({
        path: normalizePath(path),
        mode: this.settings.fallbackMode,
        levels: this.settings.schema,
        canvasContainer: this.settings.canvasCanBeContainer,
        numberPrefix: this.settings.numberPrefix,
      }));
    }

    this.index.setConfig(this.buildIndexConfig(spaces));
  }

  private buildIndexConfig(spaces: SpaceConfig[]): IndexConfig {
    return {
      spaces,
      indexFileName: this.settings.indexFileName,
      indexNaming: this.settings.indexNaming ?? 'folder',
      // Папка конфигурации настраивается пользователем и не обязана быть `.obsidian`.
      hiddenFolders: [...new Set([this.app.vault.configDir, ...this.settings.hiddenFolders])],
      exceptions: this.settings.exceptions,
    };
  }

  spacesConfigProblems(): string[] {
    return this.spacesProblems;
  }

  // ────────────────────────────── адаптеры ──────────────────────────────

  /**
   * Мост между Obsidian и `HierarchyIndex`. Индекс о существовании `App`
   * не знает (§16.7) — всё, что ему нужно, приходит через этот интерфейс.
   */
  private createIndexHost(): IndexHost {
    return {
      listAll: (): VaultEntry[] => {
        const out: VaultEntry[] = [];
        // §6: O(n) без чтения дисков.
        for (const f of this.app.vault.getAllLoadedFiles()) {
          if (f.path === '/' || f.path === '') continue;
          out.push({ path: f.path, isFolder: f instanceof TFolder });
        }
        return out;
      },
      frontmatter: (path: string) => {
        const file = this.app.vault.getFileByPath(path);
        if (!file) return null;
        // Frontmatter берём из metadataCache (уже в памяти), не через vault.read.
        return this.app.metadataCache.getFileCache(file)?.frontmatter ?? null;
      },
      // Обе карты теперь одна: вид объекта виден по файловой системе, а реестру
      // достаточно пути.
      canvasMeta: (path: string) => this.meta.get(path),
      folderMeta: (path: string) => this.meta.get(path),
    };
  }

  ops(): OpsContext {
    return {
      app: this.app,
      index: this.index,
      lock: this.lock,
      settings: this.settings,
      meta: this.meta,
      persist: () => this.persist(),
    };
  }

  // ────────────────────────────── guard ──────────────────────────────

  // ─────────── события vault: обработчики живут в plugin/vault-events.ts ───────────

  /**
   * Регистрация расширений под просмотр кода.
   *
   * По одному: `registerExtensions` роняет весь вызов, если хотя бы одно
   * расширение уже занято другим плагином, — и тогда не открылось бы ничего.
   * Заодно молча пропускаем занятое: конфликтовать с чужим вью незачем.
   */
  private registerCodeViewer(): void {
    if (!this.settings.codeViewer) return;
    this.registerView(VIEW_TYPE_CODE, (leaf) => new CodeView(leaf));

    const taken: string[] = [];
    for (const ext of sanitizeExtensions(this.settings.codeExtensions)) {
      try {
        this.registerExtensions([ext], VIEW_TYPE_CODE);
      } catch {
        taken.push(ext);
      }
    }
    if (taken.length > 0) {
      console.debug('[neuro-structure] расширения заняты другим плагином:', taken.join(', '));
    }
  }

  /**
   * Перехват родной «Создать новую заметку» (Cmd+N).
   *
   * Она заводит безымянный файл в папке по умолчанию — мимо иерархии, типа,
   * метки и вообще всего, ради чего плагин существует. Патчим её callback
   * через `around`: Obsidian снимет патч на выгрузке, и родное поведение
   * вернётся само. Настройка позволяет отключить перехват.
   */
  /** Стоит ли патч на «Создать новую заметку» — настройкам нужно знать честно. */
  newNotePatched(): boolean {
    return this.newNoteIntercepted;
  }

  private interceptNewNoteCommand(): void {
    if (!this.settings.interceptNewNote) return;
    // `app.commands` не описан в публичных типах, хотя есть всегда.
    const registry = (this.app as unknown as {
      commands?: { commands?: Record<string, { callback?: () => unknown }> };
    }).commands?.commands;
    const command = registry?.['file-explorer:new-file'];
    if (!command || typeof command.callback !== 'function') return;

    // eslint-disable-next-line @typescript-eslint/no-this-alias -- внутри патча свой this
    const plugin = this;
    this.register(
      around(command as Record<string, unknown>, {
        callback(old: unknown) {
          const original = old as () => unknown;
          return function (this: unknown) {
            if (!plugin.settings.interceptNewNote) return original.call(this);
            void plugin.commandCreateHere();
            return undefined;
          };
        },
      }),
    );
    this.newNoteIntercepted = true;
  }

  // Потоки создания: реализация в plugin/create-flows.ts, здесь — делегаты.

  commandCreateHere(): Promise<void> {
    return createFlows.commandCreateHere(this);
  }

  commandCreateIn(target: CreateTarget, kind?: NodeKind): Promise<void> {
    return createFlows.commandCreateIn(this, target, kind);
  }

  commandCreateRoot(): Promise<void> {
    return createFlows.commandCreateRoot(this);
  }

  commandCreateChild(parentUid: string, kind?: NodeKind): Promise<void> {
    return createFlows.commandCreateChild(this, parentUid, kind);
  }

  commandCreateFolder(parentUid: string): Promise<void> {
    return createFlows.commandCreateFolder(this, parentUid);
  }

  commandCreateFolderAt(folderPath: string): Promise<void> {
    return createFlows.commandCreateFolderAt(this, folderPath);
  }

  commandImport(target: CreateTarget): Promise<void> {
    return createFlows.commandImport(this, target);
  }

  commandSeedDemo(): Promise<void> {
    return createFlows.commandSeedDemo(this);
  }

  commandRemoveDemo(): Promise<void> {
    return createFlows.commandRemoveDemo(this);
  }

  refreshCanvasGuard(): void {
    this.canvasGuard.refresh();
  }

  private registerVaultEvents(): void {
    if (this.guardsRegistered) return;
    this.guardsRegistered = true;
    registerVaultEvents(this);
  }

  validateAllCanvases(): Promise<number> {
    return this.canvasGuard.validateAll();
  }

  private async askUser(verdict: GuardVerdict): Promise<ConflictChoice> {
    return new Promise<ConflictChoice>((resolve) => {
      new ConflictModal(this.app, verdict, true, resolve).open();
    });
  }

  async addException(uid: string): Promise<void> {
    if (!this.settings.exceptions.includes(uid)) this.settings.exceptions.push(uid);
    await this.persist();
    this.index.setConfig(this.buildIndexConfig(this.index.getConfig().spaces));
    this.index.rebuild();
    this.requestRender();
  }

  /** Теги файла: и inline `#tag`, и `tags:` во frontmatter. */
  tagsOf(path: string): string[] {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return [];
    const cache = this.app.metadataCache.getFileCache(file);
    if (!cache) return [];
    const out = new Set<string>();
    for (const tag of cache.tags ?? []) add(out, tag.tag);
    // `tags:` во frontmatter бывает и списком, и строкой «a, b», и строкой
    // «[a, b]» — YAML разбирают по-разному, а пользователю нужен просто тег.
    for (const key of ['tags', 'tag']) {
      const raw: unknown = cache.frontmatter?.[key];
      if (typeof raw === 'string') for (const t of raw.split(/[,\s]+/)) add(out, t);
      if (Array.isArray(raw)) for (const t of raw) if (typeof t === 'string') add(out, t);
    }
    return [...out];
  }

  /** Время файла или папки — см. FolderTimes. */
  mtimeOf(path: string): number {
    return this.folderTimes.mtimeOf(path);
  }

  ctimeOf(path: string): number {
    return this.folderTimes.ctimeOf(path);
  }

  /**
   * Содержимое папки изменилось — её время устарело, как и у всех предков.
   * Чистим только цепочку, а не весь кэш: иначе каждое создание файла заставляло
   * бы перечитывать время у всех папок дерева.
   */
  invalidateFolderStats(path: string): void {
    this.folderTimes.invalidate(path);
  }

  // Файловые действия: реализация в plugin/file-actions.ts, здесь — делегаты.

  movePlain(sourcePath: string, targetFolder: string, adopt = false): Promise<boolean> {
    return fileActions.movePlain(this, sourcePath, targetFolder, adopt);
  }

  commandDelete(paths: string[]): Promise<number> {
    return fileActions.commandDelete(this, paths);
  }

  commandUndo(): Promise<void> {
    return fileActions.commandUndo(this);
  }

  rememberMove(label: string, from: string, to: string): void {
    fileActions.rememberMove(this, label, from, to);
  }

  commandRename(uid: string): Promise<void> {
    return fileActions.commandRename(this, uid);
  }

  commandNudge(uid: string, delta: number): Promise<void> {
    return fileActions.commandNudge(this, uid, delta);
  }

  commandToNode(folderPath: string): Promise<void> {
    return fileActions.commandToNode(this, folderPath);
  }

  commandToStorage(uid: string): Promise<void> {
    return fileActions.commandToStorage(this, uid);
  }

  importExternalFiles(files: File[], targetFolder: string): Promise<number> {
    return fileActions.importExternalFiles(this, files, targetFolder);
  }

  /**
   * Ищет текст внутри файлов управляемых пространств.
   * Читаем через `cachedRead` — Obsidian уже держит содержимое в памяти,
   * и отдельного индекса заводить не нужно.
   */
  async searchContents(paths: string[], text: string, strict: boolean): Promise<Set<string>> {
    const hits = new Set<string>();
    for (const path of paths) {
      const file = this.app.vault.getFileByPath(path);
      if (!file) continue;
      try {
        if (matchText(await this.app.vault.cachedRead(file), text, strict)) hits.add(path);
      } catch {
        // нечитаемый файл просто не совпал
      }
    }
    return hits;
  }

  /**
   * Перегенерация всех блоков `%% ns:children %%`.
   *
   * Это единственное, что делает иерархию видимой в графе Obsidian: сама по себе
   * она выражена расположением файлов, а граф рисует только настоящие ссылки.
   */
  async regenerateAllChildrenBlocks(): Promise<number> {
    let touched = 0;
    for (const node of this.index.snapshot().nodes) {
      if (!node.folderPath || node.kind !== 'note') continue;
      await regenerateChildrenBlock(this.ops(), node);
      touched++;
    }
    return touched;
  }

  /** §16.3 — один журнал на систему, формат общий с журналом ИИ и синхронизации. */
  async appendJournal(line: string): Promise<void> {
    try {
      const day = new Date().toISOString().slice(0, 10);
      await appendRaw(this.app.vault.adapter, joinPath(JOURNAL_DIR, `${day}.tsv`), line + '\n');
    } catch (err) {
      console.error('[neuro-structure] журнал недоступен', err);
    }
  }

  // ────────────────────────────── вью ──────────────────────────────

  /**
   * Панель иерархии, если работа сейчас идёт в ней.
   *
   * Проверяем и активную вкладку, и фактический фокус: панель живёт в боковой
   * колонке, и клик по строке не всегда делает её «активной вкладкой», зато
   * фокус в ней остаётся.
   */
  focusedTree(): HierarchyView | null {
    const active = this.app.workspace.getActiveViewOfType(HierarchyView);
    if (active) return active;
    const el = document.activeElement;
    if (!el) return null;
    return this.views().find((view) => view.containerEl.contains(el)) ?? null;
  }

  views(): HierarchyView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_NS)
      .map((leaf) => leaf.view)
      .filter((v): v is HierarchyView => v instanceof HierarchyView);
  }

  requestRender(): void {
    for (const view of this.views()) view.requestRender();
    /*
     * Читалка пересобирает весь документ через MarkdownRenderer — дебаунсим,
     * чтобы серия файловых событий (импорт, reorder) не запускала полную
     * пересборку на каждое из них. У дерева свой дебаунс внутри requestRender.
     */
    if (this.readerRefreshTimer !== null) window.clearTimeout(this.readerRefreshTimer);
    this.readerRefreshTimer = window.setTimeout(() => {
      this.readerRefreshTimer = null;
      for (const view of this.readViews()) void view.refresh();
    }, 150);
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_NS)[0];
    if (!leaf) {
      const left = workspace.getLeftLeaf(false);
      if (!left) return;
      leaf = left;
      await leaf.setViewState({ type: VIEW_TYPE_NS, active: true });
    }
    await workspace.revealLeaf(leaf);
  }

  /** §10.4 — прячем CSS-классом, ничего не отсоединяя (ADR-4). */
  applyNativeExplorerVisibility(): void {
    document.body.toggleClass(HIDE_EXPLORER_CLASS, this.settings.hideNativeExplorer);
  }

  /**
   * Свойства прячутся тем же приёмом: только CSS, файлы не трогаются,
   * настройки Obsidian не переписываются, выключение возвращает всё как было.
   */
  applyPropertiesVisibility(): void {
    document.body.toggleClass(HIDE_PROPERTIES_CLASS, this.settings.hideProperties);
  }

  rebuildIndex(): void {
    void this.reloadSpaces().then(() => {
      this.index.rebuild();
      this.pruneMeta();
      this.requestRender();
    });
  }

  /**
   * Чистка реестра от записей, чьих путей больше нет: файлы могли удалить при
   * выключенном плагине или через системную корзину, и записи копились вечно.
   * Дот-пути не трогаем — vault их не видит, а метки скрытых файлов легальны.
   */
  private pruneMeta(): void {
    const removed = this.meta.prune(
      (path) => isDotted(path) || this.app.vault.getAbstractFileByPath(path) !== null,
    );
    if (removed > 0) this.scheduleMetaSave();
  }

  // ──────────────── команды: список живёт в plugin/commands.ts ────────────────

  // Пространства: реализация в plugin/spaces-commands.ts, здесь — делегаты для UI.

  commandMakeSpace(folderPath: string): Promise<void> {
    return commandMakeSpace(this, folderPath);
  }

  commandUnmakeSpace(folderPath: string): Promise<void> {
    return commandUnmakeSpace(this, folderPath);
  }

  commandStripPrefixes(): Promise<void> {
    return commandStripPrefixes(this);
  }

  createSpacesFile(): Promise<void> {
    return createSpacesFile(this);
  }

  /** Пространство ли эта папка (ровно она, а не её родитель). */
  isSpaceRoot(folderPath: string): boolean {
    const path = normalizePath(folderPath);
    return this.index.getConfig().spaces.some((s) => normalizePath(s.path) === path);
  }

  // ────────────────────────────── операции из UI ──────────────────────────────

  checkMove(node: HNode, newParent: HNode): Verdict {
    return checkMove(this.ops(), node, newParent);
  }

  async moveNode(node: HNode, newParent: HNode): Promise<Verdict> {
    const formerParentUid = node.parentUid;
    const before = node.folderPath ?? node.path;
    const verdict = await moveNode(this.ops(), node, newParent);
    if (verdict.ok) {
      const after = this.index.get(node.uid);
      // Отменяем по конечному пути: reorder мог заодно сменить числовой префикс.
      if (after) this.rememberMove(`Перенос «${node.title}»`, before, after.folderPath ?? after.path);
    }
    if (!verdict.ok) {
      new Notice(`Neuro Structure: ${verdict.violation.message}`, 6000);
    } else if (this.settings.generateChildrenBlock) {
      await refreshChildrenBlocks(this.ops(), newParent);
      // Прежний родитель потерял ребёнка — его оглавление тоже устарело.
      const former = formerParentUid ? this.index.get(formerParentUid) : null;
      if (former) await refreshChildrenBlocks(this.ops(), former);
    }
    this.requestRender();
    return verdict;
  }

  openMoveModal(node: HNode): void {
    new MoveModal(this.app, this, node).open();
  }

  // «Мягкие» свойства: реализация в plugin/meta-commands.ts, здесь — делегаты.

  commandChangeIcon(uid: string): Promise<void> {
    return metaCommands.commandChangeIcon(this, uid);
  }

  commandChangeFolderIcon(folderPath: string): Promise<void> {
    return metaCommands.commandChangeFolderIcon(this, folderPath);
  }

  commandSetFileIcon(path: string): Promise<void> {
    return metaCommands.commandSetFileIcon(this, path);
  }

  commandSetFileDescription(path: string): Promise<void> {
    return metaCommands.commandSetFileDescription(this, path);
  }

  commandSetLabel(uid: string, color: string | null): Promise<void> {
    return metaCommands.commandSetLabel(this, uid, color);
  }

  commandSetSort(scope: string, mode: string | null): Promise<void> {
    return metaCommands.commandSetSort(this, scope, mode);
  }

  ownSortScopes(): string[] {
    return metaCommands.ownSortScopes(this);
  }

  commandResetAllSorts(): Promise<void> {
    return metaCommands.commandResetAllSorts(this);
  }

  commandSetFileLabel(path: string, color: string | null): Promise<void> {
    return metaCommands.commandSetFileLabel(this, path, color);
  }

  commandSetFolderLabel(folderPath: string, color: string | null): Promise<void> {
    return metaCommands.commandSetFolderLabel(this, folderPath, color);
  }

  commandEditDescription(uid: string): Promise<void> {
    return metaCommands.commandEditDescription(this, uid);
  }

  commandEditFolderDescription(folderPath: string): Promise<void> {
    return metaCommands.commandEditFolderDescription(this, folderPath);
  }

  commandChangeForm(uid: string): Promise<void> {
    return metaCommands.commandChangeForm(this, uid);
  }

  commandProperties(target: CreateTarget): Promise<void> {
    return metaCommands.commandProperties(this, target);
  }

  commandFileProperties(path: string): Promise<void> {
    return metaCommands.commandFileProperties(this, path);
  }

  /**
   * Открыть файл. Если включено чтение по умолчанию и файл уже есть в открытой
   * подборке — просто прокручиваем к нему: перескакивать в редактор посреди
   * чтения было бы неожиданно.
   */
  async openPath(path: string, opts: { forceEditor?: boolean } = {}): Promise<void> {
    if (!opts.forceEditor) {
      for (const view of this.readViews()) {
        if (view.contains(path)) {
          await this.app.workspace.revealLeaf(view.leaf);
          view.scrollTo(path);
          return;
        }
      }
      const node = this.settings.readerOnOpen ? this.index.byFilePath(path) : null;
      if (node && node.kind !== 'canvas') {
        await this.commandRead(node.uid);
        return;
      }
    }
    const file = this.app.vault.getFileByPath(path);
    if (file) await this.app.workspace.getLeaf(false).openFile(file);
  }

  /**
   * Что тащит сам Obsidian: файл из родного проводника, вкладку, ссылку.
   *
   * Плагины узнают об этом через `app.dragManager` — недокументированно, но это
   * единственный способ принять чужое перетаскивание. При отсутствии молча
   * возвращаем null: тогда работает только приём файлов из системы.
   */
  obsidianDrag(): { paths: string[]; title: string } | null {
    const manager = (this.app as unknown as { dragManager?: { draggable?: unknown } }).dragManager;
    const draggable = manager?.draggable as
      | { file?: { path?: string }; files?: { path?: string }[]; title?: string }
      | undefined;
    if (!draggable) return null;

    const paths = [
      ...(draggable.file?.path ? [draggable.file.path] : []),
      ...(draggable.files ?? []).map((f) => f?.path).filter((p): p is string => !!p),
    ];
    if (paths.length === 0) return null;
    return { paths, title: draggable.title ?? basename(paths[0]) };
  }

  /** Подсказка в родной плашке Obsidian — чтобы было видно, куда именно уронишь. */
  setObsidianDragAction(text: string): void {
    const manager = (this.app as unknown as { dragManager?: { setAction?: (t: string) => void } }).dragManager;
    try {
      manager?.setAction?.(text);
    } catch {
      // недокументированный API — молча обходимся без подсказки
    }
  }

  /**
   * Скрытые файлы и папки — те, что с точки.
   *
   * Obsidian их вообще не загружает в vault: `getAllLoadedFiles` их не знает,
   * `getFileByPath` возвращает null. Единственный, кто их видит, — `adapter`.
   * Поэтому показываем их отдельным списком и только по просьбе.
   */
  async listHidden(folderPath: string): Promise<{ path: string; isFolder: boolean }[]> {
    try {
      const listed = await this.app.vault.adapter.list(normalizePath(folderPath));
      const hidden = [
        ...listed.folders.map((path) => ({ path, isFolder: true })),
        ...listed.files.map((path) => ({ path, isFolder: false })),
      ];
      return hidden.filter((e) => basename(e.path).startsWith('.'));
    } catch {
      return [];
    }
  }

  /** Читатель дошёл до нового раздела — дерево показывает, где он сейчас. */
  onReadingSection(path: string): void {
    for (const view of this.views()) view.revealPath(path);
  }

  /**
   * §4a — открыть поддерево одним текстом. Читать книгу, щёлкая по главам,
   * невозможно; здесь всё поддерево листается сверху вниз.
   */
  async commandRead(uid: string): Promise<void> {
    if (!this.index.get(uid)) return;
    await this.openReader({ type: 'node', uid });
  }

  /** Читать обычную папку: её markdown-файлы подряд. */
  async commandReadFolder(path: string): Promise<void> {
    await this.openReader({ type: 'folder', path });
  }

  private async openReader(source: ReadSource): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_READ)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE_READ, active: true });
    }
    await workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (view instanceof ReadView) await view.setSource(source);
  }

  private readViews(): ReadView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_READ)
      .map((l) => l.view)
      .filter((v): v is ReadView => v instanceof ReadView);
  }

  /** Единая обёртка: ошибки операции превращаются в Notice, дерево перерисовывается. */
  async runOp<T>(fn: () => Promise<T>, successMessage: string): Promise<T | null> {
    try {
      const result = await fn();
      if (successMessage) new Notice(successMessage, 3000);
      this.requestRender();
      return result;
    } catch (err) {
      const message =
        err instanceof NsError ? explainError(err) : `Neuro Structure: ${(err as Error).message}`;
      new Notice(message, 6000);
      console.error('[neuro-structure]', err);
      this.requestRender();
      return null;
    }
  }
}

/** Чистит тег от решётки, скобок и кавычек, которые приносит YAML. */
function add(set: Set<string>, raw: string): void {
  const tag = raw.trim().replace(/^[#[\]'"]+/, '').replace(/[[\]'",]+$/, '').trim();
  if (tag !== '') set.add(tag);
}

function explainError(err: NsError): string {
  const map: Record<string, string> = {
    FOLDER_EXISTS: 'Папка с таким именем уже есть — переименуйте узел или папку',
    FILE_EXISTS: 'Файл с таким именем уже есть',
    FOLDER_NOT_EMPTY: 'В папке ещё есть файлы — сначала уберите детей',
    LEAF_TYPE: 'Узел этого типа не может иметь детей по схеме',
    KIND_NOT_ALLOWED: 'Такой тип файла на этом уровне не разрешён',
    DEPTH_EXCEEDED: 'Глубина выходит за пределы схемы уровней',
    CANVAS_CANNOT_BE_CONTAINER: 'Канвас всегда лист: сделайте родителем заметку, а канвас положите рядом',
    ALREADY_NODE: 'Это уже узел',
    NOT_A_CONTAINER: 'Это не контейнер',
    FILE_NOT_FOUND: 'Файл не найден — обновите индекс',
    NOT_MANAGED: 'Папка вне управляемого пространства',
    CHAIN_BROKEN: 'Выше по пути есть обычные папки — узлом можно стать только по непрерывной цепочке от корня',
    CONVERT_FAILED: 'Узел не появился: цепочка от корня прервана',
    OLD_PATH_TAKEN: 'Прежний путь занят, откат невозможен',
  };
  const base = map[err.code] ?? err.code;
  return err.detail ? `${base}\n${err.detail}` : base;
}
