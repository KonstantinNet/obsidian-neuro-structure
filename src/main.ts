/**
 * Neuro Structure — первый слой «Нейромозга».
 *
 * Иерархия хранится в файловой системе (ADR-1): папка + `_index.md`.
 * В дереве каталогов цикл невыразим, поэтому алгоритм проверки ацикличности
 * не нужен вообще, а vault остаётся валидным Obsidian-vault'ом без плагина (§15.10).
 */
import {
  Notice,
  Plugin,
  TFile,
  TFolder,
  parseYaml,
  normalizePath,
  type TAbstractFile,
  type WorkspaceLeaf,
} from 'obsidian';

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
import { restoreItems, trashItems } from './ops/trash';
import { isLegacyDefaultSchema } from './model/schema';
import { DEMO_ROOT, demoExists, removeDemo, seedDemo } from './ops/demo';
import {
  SPACES_FILE,
  appendSpaceBlock,
  parseSpacesYaml,
  setNumberPrefix,
  spaceBlock,
  removeSpaceBlock,
  spacesTemplate,
} from './model/spaces';
import type { HNode, NodeKind, Verdict } from './model/types';
import { NsError } from './model/types';
import { labelTitle } from './model/labels';
import { DEFAULT_SORT, isSortMode, sortLabel } from './model/sort';
import { matchText } from './model/query';

import { MutationLock } from './guard/mutation-lock';
import { VaultGuard } from './guard/vault-guard';
import { CanvasGuard } from './guard/canvas-guard';
import { around } from 'monkey-around';
import type { GuardVerdict } from './guard/verdict';

import { SerialQueue } from './util/debounce';
import {
  basename,
  containerFileName,
  dirname,
  extname,
  isDotted,
  isInside,
  isVaultRoot,
  joinPath,
  plural,
  sanitizeFileName,
  stem,
} from './util/paths';
import { appendRaw, existsRaw, readRaw, writeRaw } from './util/adapter-io';

import {
  childFileName,
  createChild,
  createNodeIn,
  createPlainFile,
  createRoot,
  createStorageFolder,
  noteBody,
} from './ops/create';
import type { NodeSpec } from './ops/create';
import { adoptNode, patchFile, patchFolder, patchNode } from './ops/meta';
import { checkMove, moveNode, syncMirror } from './ops/move';
import { convertFolderToNode, convertNodeToStorage, demote, promote } from './ops/promote';
import { nextOrder, nudge, stripNumberPrefixes } from './ops/reorder';
import {
  refreshChildrenBlocks,
  refreshSubtreeChildrenBlocks,
  regenerateChildrenBlock,
} from './ops/children-block';
import { renameFolderNode, syncAllContainerNames } from './ops/container-name';
import { importMarkdown } from './ops/import';
import { uniquePath, type OpsContext } from './ops/context';

import { HierarchyView, VIEW_TYPE_NS } from './ui/tree-view';
import { ReadView, VIEW_TYPE_READ, type ReadSource } from './ui/read-view';
import { CodeView, VIEW_TYPE_CODE } from './ui/code-view';
import { sanitizeExtensions } from './model/code-languages';
import { MoveModal } from './ui/move-modal';
import { ConflictModal, type ConflictChoice } from './ui/conflict-modal';
import { choose, confirmAction, prompt } from './ui/prompt-modal';
import { askCreate, formLabel, type CreateResult } from './ui/create-modal';
import { askImport } from './ui/import-modal';
import { defaultIconLabel, pickIcon } from './ui/icon-picker';
import { askProperties } from './ui/properties-modal';
import {
  CANVAS_ICON,
  DOC_FORMS,
  FOLDER_ICON,
  formIcon,
  type CreateKind,
  type DocFormName,
} from './model/forms';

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
  /** Время папок: у `TFolder` нет `stat`, читаем через adapter и кэшируем. */
  /** Обратные действия для файловых операций: удаление, переезд, переименование. */
  readonly undoStack = new UndoStack();
  private folderStats = new Map<string, { ctime: number; mtime: number }>();
  private statsPending = new Set<string>();
  private metaSaved = 0;
  index!: HierarchyIndex;
  lock = new MutationLock();
  private readerRefreshTimer: number | null = null;
  private queue = new SerialQueue();
  private guard!: VaultGuard;
  private canvasGuard!: CanvasGuard;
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
    this.registerCommands();
    this.applyNativeExplorerVisibility();
    this.applyPropertiesVisibility();

    this.interceptNewNoteCommand();

    // §6: индекс строим не в onload — там vault ещё не готов.
    this.app.workspace.onLayoutReady(async () => {
      await this.reloadSpaces();
      this.index.rebuild();
      this.pruneMeta();
      this.registerGuards(); // хуки вешаем ПОСЛЕ первой сборки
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

  /** §8.2 — хуки регистрируются после первой сборки индекса. */
  private registerGuards(): void {
    if (this.guardsRegistered) return;
    this.guardsRegistered = true;
    const v = this.app.vault;

    this.registerEvent(
      v.on('rename', (file: TAbstractFile, oldPath: string) => {
        /*
         * Метка, иконка, описание и порядок лежат в sidecar и привязаны к пути,
         * поэтому переезд обязан тащить их за собой. Делается это **до** проверки
         * подавления: собственные операции переименовывают не реже чужих —
         * reorder меняет числовые префиксы папок постоянно, и раньше на каждом
         * таком переносе украшения молча исчезали.
         */
        void this.remapSidecar(oldPath, file.path);
        this.invalidateFolderStats(oldPath);
        this.invalidateFolderStats(file.path);
        /*
         * Индекс обновляем всегда, даже вне управляемых пространств: дерево
         * строится от корня vault и обязано показывать весь vault. Раньше
         * проверка `inManagedRoot` стояла раньше, и всё созданное снаружи
         * «Знаний» не появлялось в дереве до полной пересборки.
         */
        this.touchAround(oldPath, file.path);
        if (this.lock.suppressed) return;
        if (!this.index.inManagedRoot(file.path) && !this.index.inManagedRoot(oldPath)) return;
        void this.queue.run(() => this.guard.onMoved(file, oldPath));
      }),
    );

    this.registerEvent(
      v.on('create', (file: TAbstractFile) => {
        this.invalidateFolderStats(file.path);
        this.touchAround(file.path);
        if (this.lock.suppressed) return;
        if (!this.index.inManagedRoot(file.path)) return;
        void this.queue.run(() => this.guard.onCreated(file));
      }),
    );

    this.registerEvent(
      v.on('delete', (file: TAbstractFile) => {
        this.invalidateFolderStats(file.path);
        this.touchAround(file.path);
        if (this.lock.suppressed) return;
        void this.queue.run(() => this.guard.onDeleted(file));
      }),
    );

    this.registerEvent(
      v.on('modify', (file: TAbstractFile) => {
        if (this.lock.suppressed) return;
        if (file instanceof TFile && file.extension === 'canvas') this.canvasGuard.onModified(file);
      }),
    );

    // `.neuro/spaces.yaml` лежит в папке с точки: обычные vault-события по нему
    // не приходят. Событие 'raw' недокументировано — вешаем через feature-detect,
    // а если его нет, конфиг перечитывается по команде «Пересобрать индекс».
    try {
      const vaultEvents = v as unknown as {
        on(name: string, cb: (path: string) => void): ReturnType<typeof v.on>;
      };
      this.registerEvent(
        vaultEvents.on('raw', (path: string) => {
          if (normalizePath(path) !== SPACES_FILE) return;
          void this.queue.run(async () => {
            await this.reloadSpaces();
            this.index.rebuild();
            this.requestRender();
          });
        }),
      );
    } catch {
      // события 'raw' в этой версии нет — работаем без автоперечитывания
    }

    // Изменение frontmatter (ns-order, зона, свежесть) должно быть видно в дереве.
    this.registerEvent(
      this.app.metadataCache.on('changed', (file: TFile) => {
        if (this.lock.suppressed) return;
        if (!this.index.inManagedRoot(file.path)) return;
        this.index.touch(file.path);
        this.requestRender();
      }),
    );

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf: WorkspaceLeaf | null) => {
        // §9.3: патч ставится лениво, при первом открытии канваса.
        if (this.settings.canvasGuard === 'live') this.canvasGuard.tryPatch();
        const file = this.app.workspace.getActiveFile();
        if (file) for (const view of this.views()) view.setActivePath(file.path);
        void leaf;
      }),
    );

    // Правая кнопка на файле в нативном проводнике — «Показать в иерархии».
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file: TAbstractFile) => {
        if (!this.index.inManagedRoot(file.path)) return;
        menu.addItem((i) =>
          i
            .setTitle('Показать в иерархии')
            .setIcon('list-tree')
            .onClick(async () => {
              await this.activateView();
              for (const view of this.views()) view.revealPath(file.path);
            }),
        );
        if (file instanceof TFolder && !this.index.byFilePath(joinPath(file.path, this.settings.indexFileName))) {
          menu.addItem((i) =>
            i
              .setTitle('Превратить в узел')
              .setIcon('file-plus-2')
              .onClick(() => void this.commandToNode(file.path)),
          );
        }
      }),
    );
  }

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

  /**
   * Создать «здесь»: в выделенной строке дерева, иначе рядом с открытым файлом,
   * иначе в корне хранилища. Это то, чего ждёшь от Cmd+N.
   */
  async commandCreateHere(): Promise<void> {
    for (const view of this.views()) {
      const target = view.controller.selectedTarget();
      if (target.type !== 'space') return this.commandCreateIn(target);
    }
    const file = this.app.workspace.getActiveFile();
    const node = file ? this.index.owningNode(file.path) : null;
    if (node) return this.commandCreateIn({ type: 'node', uid: node.uid });
    return this.commandCreateIn({ type: 'folder', path: file ? dirname(file.path) : '' });
  }

  refreshCanvasGuard(): void {
    this.canvasGuard.refresh();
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

  /**
   * Время файла или папки.
   *
   * У `TFolder` нет `stat` вовсе — единственный, кто знает время папки, это
   * `adapter.stat`, и он асинхронный. Поэтому время папок читается с диска
   * лениво и кладётся в кэш, а рендер остаётся синхронным: до первого ответа
   * берём время самого свежего прямого ребёнка.
   *
   * Пробовали обойтись только детьми — не выходит: у пустой и у только что
   * созданной папки детей нет, время получалось нулевым, и новая папка при
   * сортировке «новые сверху» оказывалась не наверху, а в самом низу.
   */
  mtimeOf(path: string): number {
    return this.timeOf(path, 'mtime');
  }

  ctimeOf(path: string): number {
    return this.timeOf(path, 'ctime');
  }

  private timeOf(path: string, field: 'mtime' | 'ctime'): number {
    const item = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (item instanceof TFile) return item.stat[field];
    if (!(item instanceof TFolder)) return 0;

    const cached = this.folderStats.get(item.path);
    if (cached) return cached[field];
    this.requestFolderStat(item.path);

    let newest = 0;
    for (const child of item.children) {
      if (child instanceof TFile) newest = Math.max(newest, child.stat[field]);
    }
    return newest;
  }

  /** Чтение времени папки с диска. Перерисовываем один раз, когда всё дочиталось. */
  private requestFolderStat(path: string): void {
    if (this.statsPending.has(path)) return;
    this.statsPending.add(path);
    void this.app.vault.adapter
      .stat(path)
      .then((stat) => {
        if (stat) this.folderStats.set(path, { ctime: stat.ctime, mtime: stat.mtime });
      })
      .catch(() => undefined)
      .finally(() => {
        this.statsPending.delete(path);
        if (this.statsPending.size === 0) this.requestRender();
      });
  }

  /**
   * Сообщить индексу о путях, которых коснулось файловое событие, и перерисовать.
   *
   * Зовётся до всех проверок: guard смотрит только на управляемые пространства,
   * а дерево показывает весь vault — это разные вопросы, и путать их нельзя.
   */
  private touchAround(...paths: string[]): void {
    for (const path of paths) {
      if (!path) continue;
      this.index.touch(path);
      const parent = dirname(path);
      if (parent !== path) this.index.touch(parent);
    }
    this.requestRender();
  }

  /**
   * Содержимое папки изменилось — её время устарело, как и у всех предков.
   * Чистим только цепочку, а не весь кэш: иначе каждое создание файла заставляло
   * бы перечитывать время у всех папок дерева.
   */
  invalidateFolderStats(path: string): void {
    let dir = normalizePath(path);
    for (;;) {
      this.folderStats.delete(dir);
      if (dir === '') break;
      dir = dirname(dir);
    }
  }

  /**
   * Перенос файла или папки без правил иерархии — «как в проводнике».
   * Используется, когда тащат обычный файл или папку-хранилище: схема к ним
   * не применяется, но ссылки чинить всё равно надо.
   */
  async movePlain(sourcePath: string, targetFolder: string, adopt = false): Promise<boolean> {
    const source = this.app.vault.getAbstractFileByPath(normalizePath(sourcePath));
    if (!source) return false;
    const dest = joinPath(targetFolder, basename(sourcePath));
    if (normalizePath(dest) === normalizePath(sourcePath)) return false;
    if (this.app.vault.getAbstractFileByPath(dest)) {
      new Notice(`В «${basename(targetFolder)}» уже есть «${basename(sourcePath)}»`, 5000);
      return false;
    }
    try {
      await this.lock.withSuppressed(() => this.app.fileManager.renameFile(source, dest));
      this.rememberMove(`Перенос «${basename(sourcePath)}»`, normalizePath(sourcePath), normalizePath(dest));
      this.index.touch(sourcePath);
      this.index.touch(dest);
      // Файл попал в папку узла и сам стал узлом — дописываем служебные поля,
      // иначе останется полуузел с временным uid и без порядка.
      if (adopt && this.index.byFilePath(dest)) await adoptNode(this.ops(), dest);
      this.requestRender();
      return true;
    } catch (err) {
      new Notice(`Не удалось перенести: ${(err as Error).message}`, 6000);
      return false;
    }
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

  // ────────────────────────────── команды ──────────────────────────────

  private registerCommands(): void {
    this.addCommand({
      id: 'open-tree',
      name: 'Открыть дерево иерархии',
      callback: () => void this.activateView(),
    });
    this.addCommand({
      id: 'rebuild-index',
      name: 'Пересобрать индекс иерархии',
      callback: () => {
        this.rebuildIndex();
        new Notice('Индекс иерархии пересобран', 2000);
      },
    });
    this.addCommand({
      id: 'reveal-active',
      name: 'Показать активный файл в иерархии',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (checking) return true;
        void this.activateView().then(() => {
          for (const view of this.views()) view.revealPath(file.path);
        });
        return true;
      },
    });
    this.addCommand({
      id: 'create-here',
      name: 'Создать здесь…',
      callback: () => void this.commandCreateHere(),
    });
    this.addCommand({
      id: 'create-root',
      name: 'Создать узел верхнего уровня',
      callback: () => void this.commandCreateRoot(),
    });
    this.addCommand({
      id: 'create-child-of-active',
      name: 'Создать ребёнка активного узла',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.owningNode(file.path) : null;
        if (!node) return false;
        if (checking) return true;
        void this.commandCreateChild(node.uid);
        return true;
      },
    });
    this.addCommand({
      id: 'read-through',
      name: 'Читать целиком (узел и всё под ним)',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.owningNode(file.path) : null;
        if (!node) return false;
        if (checking) return true;
        void this.commandRead(node.uid);
        return true;
      },
    });
    this.addCommand({
      id: 'toggle-reader-on-open',
      name: 'Открывать узлы в режиме чтения',
      callback: () => {
        this.settings.readerOnOpen = !this.settings.readerOnOpen;
        void this.persist();
        new Notice(
          this.settings.readerOnOpen
            ? 'Узлы открываются в режиме чтения'
            : 'Узлы открываются в редакторе',
          3000,
        );
      },
    });
    this.addCommand({
      id: 'import-markdown',
      name: 'Импортировать markdown…',
      callback: () => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.owningNode(file.path) : null;
        void this.commandImport(node ? { type: 'node', uid: node.uid } : { type: 'space' });
      },
    });
    this.addCommand({
      id: 'create-folder-in-active',
      name: 'Создать папку в активном узле',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.owningNode(file.path) : null;
        if (!node) return false;
        if (checking) return true;
        void this.commandCreateFolder(node.uid);
        return true;
      },
    });
    this.addCommand({
      id: 'change-icon-of-active',
      name: 'Изменить иконку активного узла',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.byFilePath(file.path) : null;
        if (!node) return false;
        if (checking) return true;
        void this.commandChangeIcon(node.uid);
        return true;
      },
    });
    this.addCommand({
      id: 'move-active',
      name: 'Переместить активный узел…',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.byFilePath(file.path) : null;
        if (!node) return false;
        if (checking) return true;
        this.openMoveModal(node);
        return true;
      },
    });
    this.addCommand({
      id: 'promote-active',
      name: 'Сделать активный узел контейнером',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.byFilePath(file.path) : null;
        if (!node || node.folderPath) return false;
        if (checking) return true;
        void this.runOp(() => promote(this.ops(), node), 'Узел стал контейнером');
        return true;
      },
    });
    this.addCommand({
      id: 'demote-active',
      name: 'Свернуть активный контейнер в файл',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const node = file ? this.index.byFilePath(file.path) : null;
        if (!node || !node.folderPath) return false;
        if (checking) return true;
        void this.runOp(() => demote(this.ops(), node), 'Контейнер свёрнут в файл');
        return true;
      },
    });
    this.addCommand({
      id: 'sync-container-names',
      name: 'Привести имена файлов-узлов к папкам',
      callback: () => {
        void this.runOp(async () => {
          const { renamed } = await syncAllContainerNames(this.ops());
          if (this.settings.generateChildrenBlock) await this.regenerateAllChildrenBlocks();
          return renamed;
        }, 'Имена файлов-узлов обновлены');
      },
    });
    this.addCommand({
      id: 'rebuild-children-blocks',
      name: 'Обновить связи для графа',
      callback: () => {
        void this.runOp(async () => {
          /*
           * Иерархия выражена расположением файлов, а граф Obsidian рисует
           * только настоящие ссылки. Блок `%% ns:children %%` в файле узла —
           * единственное, что связывает узел с детьми в графе, поэтому команда
           * заодно включает его: звать её при выключённой настройке и получать
           * «обновлено 0» было бы издевательством.
           */
          if (!this.settings.generateChildrenBlock) {
            this.settings.generateChildrenBlock = true;
            await this.persist();
          }
          const touched = await this.regenerateAllChildrenBlocks();
          new Notice(`Связи обновлены у узлов: ${touched}`, 5000);
          return touched;
        }, '');
      },
    });
    this.addCommand({
      id: 'validate-canvases',
      name: 'Проверить все канвасы',
      callback: () => {
        void this.canvasGuard.validateAll().then((n) => {
          new Notice(n === 0 ? 'Нарушений в канвасах нет' : `Исправлено канвасов: ${n}`, 4000);
        });
      },
    });
    this.addCommand({
      id: 'undo-file-action',
      name: 'Отменить последнее действие с файлами',
      callback: () => void this.commandUndo(),
    });
    this.addCommand({
      id: 'properties',
      name: 'Свойства выбранного',
      callback: () => {
        for (const view of this.views()) {
          const target = view.controller.selectedTarget();
          if (target.type !== 'space') {
            void this.commandProperties(target);
            return;
          }
        }
        new Notice('Сначала выберите строку в дереве', 3000);
      },
    });
    this.addCommand({
      id: 'strip-number-prefixes',
      name: 'Убрать числовые префиксы из имён',
      callback: () => void this.commandStripPrefixes(),
    });
    this.addCommand({
      id: 'make-vault-space',
      name: 'Сделать всё хранилище пространством',
      callback: () => void this.commandMakeSpace(''),
    });
    this.addCommand({
      id: 'unmake-vault-space',
      name: 'Убрать пространство со всего хранилища',
      callback: () => void this.commandUnmakeSpace(''),
    });
    this.addCommand({
      id: 'seed-demo',
      name: 'Заполнить демонстрационными данными',
      callback: () => void this.commandSeedDemo(),
    });
    this.addCommand({
      id: 'remove-demo',
      name: 'Удалить демонстрационные данные',
      callback: () => void this.commandRemoveDemo(),
    });
    this.addCommand({
      id: 'create-spaces-file',
      name: 'Создать .neuro/spaces.yaml',
      callback: () => void this.createSpacesFile(),
    });
    this.addCommand({
      id: 'toggle-hidden-files',
      name: 'Показать/скрыть скрытые файлы',
      callback: () => {
        this.settings.showHidden = !this.settings.showHidden;
        void this.persist();
        this.index.rebuild();
        this.requestRender();
        new Notice(this.settings.showHidden ? 'Скрытые файлы показаны' : 'Скрытые файлы спрятаны', 2500);
      },
    });
    this.addCommand({
      id: 'toggle-properties',
      name: 'Показать/скрыть свойства документа',
      callback: () => {
        this.settings.hideProperties = !this.settings.hideProperties;
        this.applyPropertiesVisibility();
        void this.persist();
        new Notice(this.settings.hideProperties ? 'Свойства скрыты' : 'Свойства показаны', 2000);
      },
    });
    this.addCommand({
      id: 'toggle-native-explorer',
      name: 'Скрыть/показать нативный проводник',
      callback: () => {
        this.settings.hideNativeExplorer = !this.settings.hideNativeExplorer;
        this.applyNativeExplorerVisibility();
        void this.persist();
      },
    });
  }

  /**
   * Объявить папку управляемым пространством.
   *
   * Без этого иерархия работала только внутри папок, перечисленных в
   * `spaces.yaml`: «Превратить в узел» на папке из корня отвечала «узлом ей
   * стать негде», и обойти это можно было только правкой файла руками.
   */
  async commandMakeSpace(folderPath: string): Promise<void> {
    const path = normalizePath(folderPath);
    const current = (await readRaw(this.app.vault.adapter, SPACES_FILE)) ?? '';
    const next =
      current.trim() === '' ? `spaces:\n${spaceBlock(path)}` : appendSpaceBlock(current, path);
    if (next === null) {
      new Notice(`«${path}» уже пространство`, 3000);
      return;
    }

    await writeRaw(this.app.vault.adapter, SPACES_FILE, next);
    await this.reloadSpaces();
    this.index.rebuild();
    this.requestRender();
    new Notice(
      isVaultRoot(path)
        ? 'Всё хранилище стало пространством — иерархия работает от корня'
        : `«${path}» стало пространством — иерархия здесь работает`,
      5000,
    );
  }

  /** Обратное действие: папка снова обычная, файлы остаются на месте. */
  async commandUnmakeSpace(folderPath: string): Promise<void> {
    const path = normalizePath(folderPath);
    const current = await readRaw(this.app.vault.adapter, SPACES_FILE);
    const next = current === null ? null : removeSpaceBlock(current, path);
    if (next === null) {
      new Notice(`«${path}» не описано в ${SPACES_FILE}`, 4000);
      return;
    }

    await writeRaw(this.app.vault.adapter, SPACES_FILE, next);
    await this.reloadSpaces();
    this.index.rebuild();
    this.requestRender();
    new Notice(`«${path}» больше не пространство. Файлы остались на месте.`, 5000);
  }

  /**
   * Убрать числовые префиксы из имён узлов и выключить их на будущее.
   *
   * Префиксы держат порядок в файловой системе, но видны в графе, поиске и
   * переключателе — там, где Obsidian показывает имя файла. Порядок при этом
   * не теряется: он живёт в `ns-order`.
   */
  async commandStripPrefixes(): Promise<void> {
    await this.runOp(async () => {
      const renamed = await stripNumberPrefixes(this.ops());

      // Чтобы не вернулись при следующей перестановке.
      this.settings.numberPrefix = false;
      const yaml = await readRaw(this.app.vault.adapter, SPACES_FILE);
      if (yaml !== null) await writeRaw(this.app.vault.adapter, SPACES_FILE, setNumberPrefix(yaml, false));
      await this.persist();
      await this.reloadSpaces();
      this.index.rebuild();
      this.requestRender();

      new Notice(
        renamed === 0 ? 'Префиксов не было — ничего не переименовано' : `Префиксы убраны: ${renamed}`,
        5000,
      );
      return renamed;
    }, '');
  }

  /** Пространство ли эта папка (ровно она, а не её родитель). */
  isSpaceRoot(folderPath: string): boolean {
    const path = normalizePath(folderPath);
    return this.index.getConfig().spaces.some((s) => normalizePath(s.path) === path);
  }

  async createSpacesFile(): Promise<void> {
    if (await existsRaw(this.app.vault.adapter, SPACES_FILE)) {
      new Notice('.neuro/spaces.yaml уже существует', 3000);
      return;
    }
    const first = this.settings.roots[0] ?? 'Знания';
    await writeRaw(this.app.vault.adapter, SPACES_FILE, spacesTemplate(first));
    await this.reloadSpaces();
    this.index.rebuild();
    this.requestRender();
    new Notice('Создан .neuro/spaces.yaml', 3000);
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

  /**
   * Единая точка создания. Куда именно — решает `target`, а не догадка:
   * раньше кнопка «+» в шапке всегда била в корень пространства, и по интерфейсу
   * это было никак не видно.
   *
   * Внутри папки-хранилища работает свободный режим: обычные файлы без `ns-*`
   * и без схемы, как в родном Obsidian (§1, «можно и по-старому»).
   */
  async commandCreateIn(target: CreateTarget, kind?: NodeKind): Promise<void> {
    if (target.type === 'folder') {
      /*
       * Папка может оказаться и папкой узла, и корнем строгого пространства.
       * Тогда создавать надо узел, а не вольный файл: иначе `.md` всё равно
       * станет узлом, но без uid, типа и порядка — полуузлом.
       */
      const container = this.index.containerFile(target.path);
      const owner = container ? this.index.byFilePath(container) : null;
      if (owner) return this.commandCreateIn({ type: 'node', uid: owner.uid }, kind);

      const space = this.index.spaceFor(target.path);
      if (space && space.mode !== 'off' && normalizePath(space.path) === normalizePath(target.path)) {
        return this.createAtSpaceRoot(space.path, kind);
      }
      return this.createInFolder(target.path);
    }

    const parent = target.type === 'node' ? this.index.get(target.uid) : null;
    if (target.type === 'node' && !parent) return;

    const spacePath = parent ? parent.spacePath : await this.pickSpace();
    if (!spacePath) return;
    if (!parent) return this.createAtSpaceRoot(spacePath, kind);

    const schema = this.index.schemaFor(spacePath);
    const childType = schema.allowedChildType(parent.typeName);
    if (!childType) {
      new Notice(
        `«${schema.level(parent.typeName)?.label ?? parent.typeName}» не может иметь детей по схеме`,
        5000,
      );
      return;
    }
    const level = schema.level(childType);
    const kinds = level?.allowedKinds ?? ['note'];

    const answer = await askCreate(this.app, {
      location: this.index.breadcrumbs(parent.uid).map((n) => n.title).join(' › '),
      levelIcon: level?.icon ?? 'file-text',
      allowed: allowedForKind(kind, kinds, schema.allowedChildType(childType) !== null),
      previewPath: (draft) => this.previewPath(spacePath, parent, draft),
      isTaken: (draft) => this.pathTaken(this.previewPath(spacePath, parent, draft)),
    });
    if (!answer) return;

    if (answer.what === 'folder') {
      return this.createFolderUnder(parent, answer.title, answer.icon, answer.description, answer.label);
    }

    await this.runOp(async () => {
      const created = await createChild(this.ops(), parent, toSpec(answer));
      // «Узел» отличается от «Документа» ровно одним: своей папкой сразу,
      // а не тогда, когда в него что-нибудь положат.
      const node = answer.what === 'node' ? await promote(this.ops(), created) : created;
      if (this.settings.generateChildrenBlock) await refreshChildrenBlocks(this.ops(), node);
      for (const view of this.views()) view.revealPath(node.path);
      await this.openNode(node);
      return node;
    }, answer.what === 'node' ? `Создан узел «${answer.title}»` : `Создан документ «${answer.title}»`);
  }

  /** Узел верхнего уровня пространства. */
  private async createAtSpaceRoot(spacePath: string, kind?: NodeKind): Promise<void> {
    const schema = this.index.schemaFor(spacePath);
    const level = schema.levelAt(0);
    const kinds = level?.allowedKinds ?? ['note'];

    const answer = await askCreate(this.app, {
      location: spacePath,
      levelIcon: level?.icon ?? 'file-text',
      allowed: allowedForKind(kind, kinds, schema.allowedChildType(schema.typeNameAt(0)) !== null),
      previewPath: (draft) => this.previewPath(spacePath, null, draft),
      isTaken: (draft) => this.pathTaken(this.previewPath(spacePath, null, draft)),
    });
    if (!answer) return;

    if (answer.what === 'folder') {
      await this.runOp(
        () =>
          createStorageFolder(this.ops(), spacePath, answer.title, {
            icon: answer.icon ?? null,
            description: answer.description ?? null,
            label: answer.label ?? null,
            titleColor: answer.titleColor ?? null,
            labelOwn: answer.labelOwn ? true : null,
          }),
        `Создана папка «${answer.title}»`,
      );
      return;
    }

    await this.runOp(async () => {
      // Контейнер или лист решает `spec.container` внутри createRoot.
      const node = await createRoot(this.ops(), spacePath, toSpec(answer));
      if (this.settings.generateChildrenBlock) await refreshChildrenBlocks(this.ops(), node);
      for (const view of this.views()) view.revealPath(node.path);
      await this.openNode(node);
      return node;
    }, `Создан узел «${answer.title}»`);
  }

  /**
   * Свободный режим внутри папки. Схема сюда не смотрит, `ns-*` не пишутся,
   * порядок не назначается — ровно то, чем Obsidian был до плагина.
   */
  private async createInFolder(folderPath: string): Promise<void> {
    /*
     * Обычная папка прозрачна: узел в ней возможен и присоединится к ближайшему
     * узлу сверху. Саму папку для этого превращать ни во что не нужно.
     */
    const space = this.index.spaceFor(folderPath);
    const canBecomeNode = space !== null && space.mode !== 'off';

    /** Путь будущего узла — со своей папкой и числовым префиксом. */
    const nodePreview = (title: string): string => {
      const probe = joinPath(folderPath, 'ns-probe');
      const parent = this.index.nearestNodeAbove(probe);
      const siblings = parent ? this.index.children(parent.uid) : this.index.roots();
      const order = nextOrder(siblings.filter((n) => dirname(n.folderPath ?? n.path) === normalizePath(folderPath)));
      const name = childFileName(title, order, space ? space.numberPrefix : this.settings.numberPrefix);
      const folder = joinPath(folderPath, name);
      return joinPath(folder, containerFileName(folder, this.settings.indexNaming, this.settings.indexFileName));
    };

    const freePreview = (draft: { what: CreateKind; title: string }): string =>
      joinPath(
        folderPath,
        sanitizeFileName(draft.title) + (draft.what === 'folder' ? '' : draft.what === 'canvas' ? '.canvas' : '.md'),
      );
    const preview = (draft: { what: CreateKind; title: string }): string =>
      draft.what === 'node' ? nodePreview(draft.title) : freePreview(draft);

    const answer = await askCreate(this.app, {
      location:
        folderPath === ''
          ? 'Корень хранилища — иерархия здесь не действует'
          : canBecomeNode
            ? `${folderPath} — обычная папка внутри пространства`
            : `${folderPath} — свободная папка, иерархия здесь не действует`,
      levelIcon: 'file-text',
      allowed: canBecomeNode ? ['document', 'node', 'canvas', 'folder'] : ['document', 'canvas', 'folder'],
      previewPath: preview,
      isTaken: (draft) => this.pathTaken(preview(draft)),
      // Иконку и описание раньше прятали от файла и канваса — считалось, что
      // хранить их негде. Sidecar `fileMeta` появился, ограничение осталось;
      // теперь его нет: в свободном режиме доступно ровно то же, что у узла.
    });
    if (!answer) return;

    /*
     * Узел прямо здесь: саму папку трогать не надо, она прозрачна.
     * Узел присоединится к ближайшему узлу сверху и получит его уровень + 1.
     */
    if (answer.what === 'node') {
      await this.runOp(async () => {
        const node = await createNodeIn(this.ops(), folderPath, toSpec(answer));
        if (this.settings.generateChildrenBlock) await refreshChildrenBlocks(this.ops(), node);
        for (const view of this.views()) view.revealPath(node.path);
        await this.openNode(node);
        return node;
      }, `Создан узел «${answer.title}»`);
      return;
    }

    if (answer.what === 'folder') {
      await this.runOp(
        () =>
          createStorageFolder(this.ops(), folderPath, answer.title, {
            icon: answer.icon ?? null,
            description: answer.description ?? null,
            label: answer.label ?? null,
            titleColor: answer.titleColor ?? null,
            labelOwn: answer.labelOwn ? true : null,
          }),
        `Создана папка «${answer.title}»`,
      );
      return;
    }

    await this.runOp(async () => {
      const path = await createPlainFile(this.ops(), folderPath, {
        kind: answer.what === 'canvas' ? 'canvas' : 'note',
        title: answer.title,
        form: answer.form,
      });
      if (answer.label || answer.icon || answer.description || answer.titleColor) {
        await patchFile(this.ops(), path, {
          label: answer.label ?? null,
          icon: answer.icon ?? null,
          description: answer.description ?? null,
          titleColor: answer.titleColor ?? null,
          labelOwn: answer.labelOwn ? true : null,
        });
      }
      // Созданное должно быть видно сразу: раскрываем папку и подсвечиваем файл.
      for (const view of this.views()) view.revealPath(path);
      const file = this.app.vault.getFileByPath(path);
      if (file) await this.app.workspace.getLeaf(false).openFile(file);
      return path;
    }, `Создан файл «${answer.title}»`);
  }

  /**
   * Витрина возможностей одной командой: уровни, оба формата, все типы
   * документа, все метки, свободный режим, код, скрытый файл, теги.
   */
  async commandSeedDemo(): Promise<void> {
    const space = await this.pickSpace();
    if (space === null) return;

    if (demoExists(this.ops(), space)) {
      new Notice(`«${DEMO_ROOT}» уже есть в «${space}». Сначала удалите демо.`, 6000);
      return;
    }

    await this.runOp(async () => {
      const report = await seedDemo(this.ops(), space);
      this.index.rebuild();
      const root = this.index.roots().find((n) => n.title === DEMO_ROOT);
      if (root) await refreshSubtreeChildrenBlocks(this.ops(), root);
      for (const view of this.views()) view.revealPath(report.root);
      new Notice(
        `Демо создано в «${report.root}»: узлов ${report.nodes}, папок ${report.folders}, файлов ${report.files}`,
        6000,
      );
    }, '');
  }

  async commandRemoveDemo(): Promise<void> {
    const space = await this.pickSpace();
    if (space === null) return;
    await this.runOp(async () => {
      const removed = await removeDemo(this.ops(), space);
      new Notice(
        removed === 0
          ? `Демо в «${space}» не найдено`
          : `Демо удалено (${removed}) — файлы в корзине vault`,
        4000,
      );
    }, '');
  }

  /** Пространство для узла верхнего уровня. */
  private async pickSpace(): Promise<string | null> {
    const spaces = this.index.getConfig().spaces.filter((s) => s.mode !== 'off');
    if (spaces.length === 0) {
      new Notice('Нет ни одного управляемого пространства. Добавьте корень в настройках.', 6000);
      return null;
    }
    if (spaces.length === 1) return spaces[0].path;
    return choose(
      this.app,
      'В каком пространстве создать?',
      spaces.map((s) => ({ value: s.path, label: s.path, description: `строгость: ${s.mode}` })),
    );
  }

  commandCreateRoot(): Promise<void> {
    return this.commandCreateIn({ type: 'space' });
  }

  commandCreateChild(parentUid: string, kind?: NodeKind): Promise<void> {
    return this.commandCreateIn({ type: 'node', uid: parentUid }, kind);
  }

  /**
   * Импорт цельного markdown. Разметка заголовками становится вложенностью
   * узлов; там, где схема кончается, разделы возвращаются в текст — контент
   * не теряется ни при каких настройках.
   */
  async commandImport(target: CreateTarget): Promise<void> {
    if (target.type === 'folder') {
      new Notice('Импорт работает в иерархии. Выберите узел или корень пространства.', 5000);
      return;
    }
    const parent = target.type === 'node' ? this.index.get(target.uid) : null;
    if (target.type === 'node' && !parent) return;
    const spacePath = parent ? parent.spacePath : await this.pickSpace();
    if (!spacePath) return;

    const location = parent
      ? this.index.breadcrumbs(parent.uid).map((n) => n.title).join(' › ')
      : spacePath;
    const answer = await askImport(this.app, location);
    if (!answer) return;

    await this.runOp(async () => {
      const result = await importMarkdown(this.ops(), {
        plan: answer.plan,
        rootTitle: answer.rootTitle,
        parent,
        spacePath,
      });
      if (this.settings.generateChildrenBlock) {
        await refreshSubtreeChildrenBlocks(this.ops(), this.index.get(result.root.uid) ?? result.root);
      }
      if (result.inlined > 0) {
        new Notice(
          `Схема кончилась: ${result.inlined} раздел(ов) остались текстом внутри узлов, ничего не потеряно.`,
          8000,
        );
      }
      await this.openNode(result.root);
      return result.root;
    }, 'Импорт завершён');
  }

  /** Сменить иконку узла, не трогая ни его уровень, ни тип документа. */
  async commandChangeIcon(uid: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    const level = this.index.schemaFor(node.spacePath).level(node.typeName);
    const fallback =
      node.kind === 'canvas' ? CANVAS_ICON : (formIcon(node.form) ?? level?.icon ?? 'file-text');

    const chosen = await pickIcon(
      this.app,
      node.icon,
      fallback,
      defaultIconLabel({ what: node.kind === 'canvas' ? 'canvas' : 'document', form: node.form }),
    );
    if (chosen === undefined) return; // окно закрыли

    await this.runOp(
      () => patchNode(this.ops(), node, { icon: chosen }),
      chosen === null ? 'Вернулась иконка по умолчанию' : `Иконка: ${chosen}`,
    );
  }

  /** Иконка папки-хранилища: хранится в sidecar, у папки нет frontmatter. */
  async commandChangeFolderIcon(folderPath: string): Promise<void> {
    const storage = this.index.storageAt(folderPath);
    const chosen = await pickIcon(this.app, storage?.icon, FOLDER_ICON, defaultIconLabel({ what: 'folder' }));
    if (chosen === undefined) return;
    await this.runOp(
      () => patchFolder(this.ops(), folderPath, { icon: chosen }),
      chosen === null ? 'Вернулась иконка по умолчанию' : `Иконка: ${chosen}`,
    );
  }

  /**
   * Иконка и описание обычного файла.
   *
   * Тоже sidecar: во frontmatter свободного файла плагину писать нечего —
   * он должен остаться таким, каким был бы без плагина.
   */
  async commandSetFileIcon(path: string): Promise<void> {
    const current = this.meta.get(path)?.icon;
    const chosen = await pickIcon(this.app, current, 'file', 'по расширению файла');
    if (chosen === undefined) return;
    await this.runOp(
      () => patchFile(this.ops(), path, { icon: chosen }),
      chosen === null ? 'Вернулась иконка по умолчанию' : `Иконка: ${chosen}`,
    );
  }

  async commandSetFileDescription(path: string): Promise<void> {
    const current = this.meta.get(path)?.description ?? '';
    const next = await prompt(this.app, 'Описание файла', current, 'Сохранить');
    if (next === null) return;
    await this.runOp(
      () => patchFile(this.ops(), path, { description: next }),
      next.trim() === '' ? 'Описание убрано' : 'Описание сохранено',
    );
  }

  /** Метка узла: цветная точка в дереве. Пусто — точки нет вовсе. */
  async commandSetLabel(uid: string, color: string | null): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    await this.runOp(
      () => patchNode(this.ops(), node, { label: color }),
      color ? `Метка: ${labelTitle(color)}` : 'Метка снята',
    );
  }

  /**
   * Порядок строк для одного уровня. `null` возвращает уровень к умолчанию.
   *
   * Сортировка хранится рядом с папкой и действует только на её прямое
   * содержимое: выбор в одном месте не должен перетряхивать всё дерево.
   */
  /**
   * Порядок строк.
   *
   * Корень — это и есть общая настройка, а не «ещё один уровень со своим
   * порядком». Пока он писался в реестр отдельной записью, эта запись навсегда
   * перекрывала выбор в настройках: человек менял значение в настройках, и
   * ничего не происходило.
   */
  async commandSetSort(scope: string, mode: string | null): Promise<void> {
    if (isVaultRoot(scope)) {
      this.settings.sortMode = isSortMode(mode) ? mode : DEFAULT_SORT;
      this.meta.remove('');
      await this.persist();
      this.requestRender();
      new Notice(`Порядок по умолчанию: ${sortLabel(this.settings.sortMode)}`, 3000);
      return;
    }

    await this.runOp(
      () => patchFolder(this.ops(), scope, { sort: mode }),
      mode && isSortMode(mode) ? `Порядок: ${sortLabel(mode)}` : 'Порядок как по умолчанию',
    );
    this.requestRender();
  }

  /** Папки и узлы, у которых задан свой порядок. */
  ownSortScopes(): string[] {
    return this.meta.paths().filter((path) => path !== '' && isSortMode(this.meta.get(path)?.sort));
  }

  /** Снять персональный порядок со всех уровней разом. */
  async commandResetAllSorts(): Promise<void> {
    const scopes = this.ownSortScopes();
    if (scopes.length === 0) {
      new Notice('Своего порядка нет ни у одной папки', 3000);
      return;
    }
    for (const scope of scopes) this.meta.patch(scope, { sort: null });
    await this.persist();
    this.index.rebuild();
    this.requestRender();
    new Notice(`Свой порядок снят: ${scopes.length}`, 4000);
  }

  /** Метка обычного файла — рядом с ним, чтобы сам файл остался чистым. */
  async commandSetFileLabel(path: string, color: string | null): Promise<void> {
    await this.runOp(
      () => patchFile(this.ops(), path, { label: color }),
      color ? `Метка: ${labelTitle(color)}` : 'Метка снята',
    );
  }

  /** Метка папки — хранится в sidecar и остаётся за ней. */
  async commandSetFolderLabel(folderPath: string, color: string | null): Promise<void> {
    await this.runOp(
      () => patchFolder(this.ops(), folderPath, { label: color }),
      color ? `Метка: ${labelTitle(color)}` : 'Метка снята',
    );
  }

  /** Короткое описание — то, что видно в дереве при наведении. */
  async commandEditDescription(uid: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    const next = await prompt(this.app, 'Описание узла', node.description ?? '', 'Сохранить');
    if (next === null) return;
    await this.runOp(
      () => patchNode(this.ops(), node, { description: next }),
      next.trim() === '' ? 'Описание убрано' : 'Описание сохранено',
    );
  }

  async commandEditFolderDescription(folderPath: string): Promise<void> {
    const storage = this.index.storageAt(folderPath);
    const next = await prompt(this.app, 'Описание папки', storage?.description ?? '', 'Сохранить');
    if (next === null) return;
    await this.runOp(
      () => patchFolder(this.ops(), folderPath, { description: next }),
      next.trim() === '' ? 'Описание убрано' : 'Описание сохранено',
    );
  }

  /**
   * Сменить тип документа. Уровень при этом не меняется: тип — про содержимое,
   * уровень — про положение в дереве.
   */
  async commandChangeForm(uid: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node || node.kind === 'canvas') return;

    const picked = await choose<DocFormName>(
      this.app,
      'Тип документа',
      DOC_FORMS.map((f) => ({ value: f.name, label: f.label, description: f.hint })),
    );
    if (!picked) return;

    await this.runOp(
      () => patchNode(this.ops(), node, { form: picked }),
      `Тип: ${formLabel(picked)}`,
    );
  }

  /**
   * §4.3 — обычная папка внутри узла: вложения, картинки, кодовый проект.
   * `_index.md` она не получает, поэтому узлом не становится.
   */
  async commandCreateFolder(parentUid: string): Promise<void> {
    const parent = this.index.get(parentUid);
    if (!parent) return;
    const name = await prompt(this.app, 'Название папки', '', 'Создать');
    if (!name) return;
    await this.createFolderUnder(parent, name);
  }

  private async createFolderUnder(
    parent: HNode,
    name: string,
    icon?: string,
    description?: string,
    label?: string,
  ): Promise<void> {
    await this.runOp(async () => {
      // Папка обязана лежать внутри контейнера, значит лист сперва становится папкой (§7.1).
      const container = parent.folderPath ? parent : await promote(this.ops(), parent);
      if (!container.folderPath) throw new NsError('PROMOTE_FAILED', parent.path);
      return createStorageFolder(this.ops(), container.folderPath, name, {
        icon: icon ?? null,
        description: description ?? null,
        label: label ?? null,
      });
    }, `Создана папка «${name}»`);
  }

  /** Подпапка внутри уже существующей папки-хранилища. */
  async commandCreateFolderAt(folderPath: string): Promise<void> {
    const name = await prompt(this.app, 'Название папки', '', 'Создать');
    if (!name) return;
    await this.runOp(() => createStorageFolder(this.ops(), folderPath, name), `Создана папка «${name}»`);
  }

  /** Предпросмотр итогового пути — заменяет прежнюю подсказку про уровень схемы. */
  private previewPath(
    spacePath: string,
    parent: HNode | null,
    draft: { what: CreateKind; title: string },
  ): string {
    const space = this.index.spaceFor(parent ? parent.path : spacePath);
    const numberPrefix = space ? space.numberPrefix : this.settings.numberPrefix;
    const siblings = parent ? this.index.children(parent.uid) : this.index.roots();
    const order = nextOrder(siblings.filter((n) => !parent || n.parentUid === parent.uid));
    const base = parent ? (parent.folderPath ?? stripExtension(parent.path)) : normalizePath(spacePath);

    // Папка номера не получает: она не участвует в порядке узлов.
    const name =
      draft.what === 'folder' ? sanitizeFileName(draft.title) : childFileName(draft.title, order, numberPrefix);
    if (draft.what === 'folder') return joinPath(base, name);
    if (draft.what === 'canvas') return joinPath(base, `${name}.canvas`);

    // Своя папка — только у узла. Документ остаётся листом на любом уровне.
    const asContainer = draft.what === 'node';
    if (!asContainer) return joinPath(base, `${name}.md`);
    const folder = joinPath(base, name);
    return joinPath(folder, containerFileName(folder, this.settings.indexNaming, this.settings.indexFileName));
  }

  private pathTaken(path: string): boolean {
    return this.app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
  }

  /**
   * Одно окно свойств для любого объекта дерева.
   *
   * Раньше имя, описание, иконка и цвета правились четырьмя разными диалогами.
   * Здесь всё сразу, с предпросмотром строки, и запись идёт туда, где у этого
   * вида объектов вообще есть место: узлу — во frontmatter, папке и обычному
   * файлу — в реестр.
   */
  async commandProperties(target: CreateTarget): Promise<void> {
    if (target.type === 'node') return this.nodeProperties(target.uid);
    if (target.type === 'folder') return this.pathProperties(target.path, true);
    return undefined;
  }

  private async nodeProperties(uid: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;

    const schema = this.index.schemaFor(node.spacePath);
    const level = schema.level(node.typeName);
    const currentName = node.folderPath ? basename(node.folderPath) : stem(node.path);

    const answer = await askProperties(this.app, {
      title: 'Свойства узла',
      subtitle: `${node.path} · ${level?.label ?? node.typeName}`,
      fallbackIcon: level?.icon ?? 'file-text',
      value: {
        name: currentName,
        description: node.description ?? '',
        icon: node.icon,
        label: node.label,
        titleColor: node.titleColor,
        labelOwn: node.labelOwn === true,
      },
    });
    if (!answer) return;

    // Сперва «мягкие» свойства: переименование меняет путь, и узел пришлось бы
    // перечитывать. Порядок ровно поэтому такой, а не наоборот.
    await this.runOp(
      () =>
        patchNode(this.ops(), node, {
          description: answer.description,
          icon: answer.icon ?? null,
          label: answer.label ?? null,
          titleColor: answer.titleColor ?? null,
          labelOwn: answer.labelOwn ? true : null,
        }),
      '',
    );

    if (answer.name && answer.name !== currentName) await this.renameNodeTo(node.uid, answer.name);
    new Notice('Свойства сохранены', 2500);
  }

  /** Свойства папки или обычного файла: всё хранится в реестре. */
  private async pathProperties(path: string, isFolder: boolean): Promise<void> {
    const meta = this.meta.get(normalizePath(path));
    const storage = isFolder ? this.index.storageAt(path) : null;
    const currentName = isFolder ? basename(path) : stem(path);

    const answer = await askProperties(this.app, {
      title: isFolder ? 'Свойства папки' : 'Свойства файла',
      subtitle: path,
      fallbackIcon: isFolder ? FOLDER_ICON : 'file',
      value: {
        name: currentName,
        description: storage?.description ?? meta?.description ?? '',
        icon: storage?.icon ?? meta?.icon,
        label: storage?.label ?? meta?.label,
        titleColor: storage?.titleColor ?? meta?.titleColor,
        labelOwn: (storage?.labelOwn ?? (meta?.labelOwn === 'true')) === true,
      },
    });
    if (!answer) return;

    const patch = {
      description: answer.description,
      icon: answer.icon ?? null,
      label: answer.label ?? null,
      titleColor: answer.titleColor ?? null,
      labelOwn: answer.labelOwn ? true : null,
    };
    await this.runOp(
      () => (isFolder ? patchFolder(this.ops(), path, patch) : patchFile(this.ops(), path, patch)),
      '',
    );

    if (answer.name && answer.name !== currentName) await this.renamePathTo(path, answer.name, isFolder);
    new Notice('Свойства сохранены', 2500);
  }

  /** Свойства обычного файла — отдельный вход из меню строки. */
  async commandFileProperties(path: string): Promise<void> {
    await this.pathProperties(path, false);
  }

  /**
   * Удаление одного объекта или пачки — как в проводнике Obsidian.
   *
   * Через `fileManager.trashFile`, если он есть: только он уважает настройку
   * «Удалённые файлы» (системная корзина / `.trash` внутри vault / насовсем).
   * Собственный `vault.trash` этой настройки не знает и всегда решает за
   * человека, поэтому он — только запасной путь.
   *
   * Вложенное не удаляем дважды: если в списке есть и папка, и файл внутри неё,
   * файл уйдёт вместе с папкой, а повторное обращение упало бы с ошибкой.
   */
  async commandDelete(paths: string[]): Promise<number> {
    const items = paths
      .map((p) => this.app.vault.getAbstractFileByPath(normalizePath(p)))
      .filter((f): f is TAbstractFile => f !== null)
      .filter((f, _i, all) => !all.some((other) => other !== f && isInside(other.path, f.path)));
    if (items.length === 0) return 0;

    const folders = items.filter((f) => f instanceof TFolder).length;
    const what =
      items.length === 1
        ? `«${basename(items[0].path)}»`
        : `${items.length} ${plural(items.length, 'объект', 'объекта', 'объектов')}`;
    const note = folders > 0 ? ' Папки удаляются вместе с содержимым.' : '';
    const confirmed = await confirmAction(
      this.app,
      'Удалить?',
      `Будет удалено: ${what}.${note} Вернуть можно командой «Отменить последнее действие».`,
      'Удалить',
    );
    if (!confirmed) return 0;

    const moved = await trashItems(this.ops(), items);
    // По префиксу и только после снимка в `TrashedItem`: отмена вернёт файлы
    // вместе с метками, иконками и описаниями — и своих, и вложенных.
    for (const item of moved) this.meta.removeSubtree(normalizePath(item.from));

    await this.persist();
    this.index.rebuild();
    this.requestRender();

    if (moved.length > 0) {
      const label =
        moved.length === 1
          ? `Удалено: «${basename(moved[0].from)}»`
          : `Удалено: ${moved.length} ${plural(moved.length, 'объект', 'объекта', 'объектов')}`;
      this.undoStack.push(label, async () => {
        const back = await restoreItems(this.ops(), moved);
        this.index.rebuild();
        this.requestRender();
        new Notice(back === 0 ? 'Возвращать оказалось нечего' : `Возвращено: ${back}`, 4000);
      });
    }

    new Notice(
      moved.length === 1 ? 'Удалено — можно отменить' : `Удалено объектов: ${moved.length} — можно отменить`,
      4000,
    );
    return moved.length;
  }

  /**
   * Отмена последнего действия с файлами.
   *
   * Obsidian отменяет правки текста, но не перемещение, переименование и
   * удаление: промахнулся папкой — возвращай руками. Стек держит обратное
   * действие для каждой операции, как в IDE.
   */
  async commandUndo(): Promise<void> {
    const next = this.undoStack.peek();
    if (!next) {
      new Notice('Отменять нечего', 3000);
      return;
    }
    try {
      const label = await this.undoStack.undo();
      new Notice(label ? `Отменено: ${label}` : 'Отменено', 4000);
    } catch (err) {
      console.error('[neuro-structure] отмена не удалась', err);
      new Notice(`Отменить не удалось: ${(err as Error).message}`, 6000);
    }
  }

  /**
   * Запомнить переезд, чтобы его можно было отменить.
   *
   * Зовётся из всех мест, меняющих путь по воле человека: перетаскивание,
   * перемещение через окно, переименование.
   */
  rememberMove(label: string, from: string, to: string): void {
    if (from === to) return;
    this.undoStack.push(label, async () => {
      const item = this.app.vault.getAbstractFileByPath(normalizePath(to));
      if (!item) throw new NsError('FILE_NOT_FOUND', to);
      if (item instanceof TFolder && this.index.containerFile(normalizePath(to))) {
        /*
         * Папка-узел: файл-контейнер обязан ехать вместе с папкой («сперва
         * файл, потом папка»). Голый renameFile оставлял внутри файл с новым
         * именем — папка переставала быть контейнером, узел исчезал из дерева.
         */
        await renameFolderNode(this.ops(), normalizePath(to), from);
      } else {
        await this.lock.withSuppressed(() => this.app.fileManager.renameFile(item, from));
      }
      this.index.touch(to);
      this.index.touch(from);
      this.index.rebuild();
      this.requestRender();
    });
  }

  /** Переименование узла: папка и файл-узел идут вместе и в правильном порядке. */
  private async renameNodeTo(uid: string, next: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    await this.runOp(async () => {
      const parentDir = dirname(node.folderPath ?? node.path);
      if (node.folderPath) {
        const from = node.folderPath;
        const container = await renameFolderNode(this.ops(), from, joinPath(parentDir, next));
        this.rememberMove(`Переименование «${basename(from)}»`, from, joinPath(parentDir, next));
        return this.index.byFilePath(container);
      }
      const target = this.app.vault.getFileByPath(node.path);
      if (!target) throw new NsError('FILE_NOT_FOUND', node.path);
      const dest = joinPath(parentDir, `${next}${node.kind === 'canvas' ? '.canvas' : '.md'}`);
      // §15.9 — именно fileManager.renameFile: он чинит [[ссылки]] во всём vault.
      await this.lock.withSuppressed(() => this.app.fileManager.renameFile(target, dest));
      this.index.moveUidHint(node.path, dest);
      this.index.touch(node.path);
      this.index.touch(dest);
      return this.index.byFilePath(dest);
    }, '');
  }

  /** Переименование папки или обычного файла. */
  private async renamePathTo(path: string, next: string, isFolder: boolean): Promise<void> {
    const item = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!item) return;
    const ext = isFolder ? '' : extname(path);
    const dest = joinPath(dirname(path), `${next}${ext}`);
    if (this.app.vault.getAbstractFileByPath(dest)) {
      new Notice(`«${next}» уже существует`, 4000);
      return;
    }
    await this.runOp(async () => {
      // Как и все свои записи — под подавлением: иначе guard принимает
      // собственное переименование за чужое и гонит его через onMoved.
      await this.lock.withSuppressed(() => this.app.fileManager.renameFile(item, dest));
      this.rememberMove(`Переименование «${basename(path)}»`, normalizePath(path), normalizePath(dest));
      this.index.touch(dirname(path));
      this.index.touch(normalizePath(dest));
      return dest;
    }, '');
  }

  async commandRename(uid: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    const currentName = node.folderPath ? basename(node.folderPath) : stem(node.path);
    const next = await prompt(this.app, 'Новое имя', currentName, 'Переименовать');
    if (!next || next === currentName) return;

    await this.runOp(async () => {
      const parentDir = dirname(node.folderPath ?? node.path);

      if (node.folderPath) {
        // Папка и файл-узел внутри переименовываются вместе: сперва файл,
        // иначе папка на миг перестаёт быть контейнером.
        const container = await renameFolderNode(this.ops(), node.folderPath, joinPath(parentDir, next));
        return this.index.byFilePath(container);
      }

      const target = this.app.vault.getFileByPath(node.path);
      if (!target) throw new NsError('FILE_NOT_FOUND', node.path);
      const dest = joinPath(parentDir, `${next}${node.kind === 'canvas' ? '.canvas' : '.md'}`);
      // §15.9 — именно fileManager.renameFile: он чинит [[ссылки]] во всём vault.
      await this.lock.withSuppressed(() => this.app.fileManager.renameFile(target, dest));
      this.index.moveUidHint(node.path, dest);
      this.index.touch(node.path);
      this.index.touch(dest);
      return this.index.byFilePath(dest);
    }, `Переименовано в «${next}»`);
  }

  async commandNudge(uid: string, delta: number): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    await this.runOp(() => nudge(this.ops(), node, delta), '');
  }

  /**
   * §4.3 — «Превратить в узел».
   *
   * Если папка лежит внутри обычной папки, узлом она стать не может, пока
   * узлами не станут все звенья выше (ADR-9). Раньше плагин молча создавал
   * `_index.md` и рапортовал об успехе, которого не было; теперь он честно
   * показывает, что именно придётся превратить, и спрашивает.
   */
  async commandToNode(folderPath: string): Promise<void> {
    const plan = this.index.containerPlan(folderPath);
    if (!plan) {
      new Notice(
        'Папка вне управляемого пространства. Сделайте пространством её саму ' +
          'или папку выше — пункт «Сделать пространством» в меню папки.',
        7000,
      );
      return;
    }

    const schema = this.index.schemaFor(this.index.spaceFor(folderPath)?.path ?? '');
    if (!schema.depthAllowed(plan.depth)) {
      new Notice(
        `Глубина ${plan.depth + 1} выходит за пределы схемы (${schema.levels.length} уровней).`,
        6000,
      );
      return;
    }

    let includeAncestors = false;
    if (plan.missing.length > 0) {
      const names = plan.missing.map((m) => basename(m.path)).join(' → ');
      const answer = await choose<'chain' | 'cancel'>(this.app, 'Цепочка узлов прервана', [
        {
          value: 'chain',
          label: `Превратить вместе с: ${names}`,
          description: 'узел достижим только по непрерывной цепочке от корня пространства',
        },
        { value: 'cancel', label: 'Отмена', description: 'оставить как есть' },
      ]);
      if (answer !== 'chain') return;
      includeAncestors = true;
    }

    await this.runOp(async () => {
      const created = await convertFolderToNode(
        this.ops(),
        folderPath,
        ({ typeName, title, uid }) => noteBody({ uid, type: typeName, order: 10, parentUid: null, title }),
        { includeAncestors },
      );
      // Родитель известен только после реиндексации — дописываем зеркало (§4.2).
      const node = this.index.byFilePath(created);
      if (!node) throw new NsError('CONVERT_FAILED', folderPath);
      if (node.parentUid) await syncMirror(this.ops(), node.path, node.parentUid, node.order);
      await this.repairChildMirrors(node.uid);
      return node;
    }, 'Папка превращена в узел');
  }

  /**
   * Чинит зеркало `ns-parent` у детей, если оно разошлось с путём.
   *
   * Нужно, когда узлом стала папка, внутри которой уже лежали файлы с чужим
   * `ns-parent` — например, оставшиеся от прежнего узла. Правим только то,
   * что индекс сам пометил как расхождение (§4.2).
   */
  private async repairChildMirrors(uid: string): Promise<void> {
    for (const child of this.index.children(uid)) {
      if (child.kind !== 'note') continue;
      if (!child.violations.some((v) => v.code === 'PARENT_MISMATCH')) continue;
      await syncMirror(this.ops(), child.path, child.parentUid, child.order);
    }
  }

  /** §4.3 — обратная операция. Детей не трогаем. */
  async commandToStorage(uid: string): Promise<void> {
    const node = this.index.get(uid);
    if (!node) return;
    await this.runOp(() => convertNodeToStorage(this.ops(), node), 'Узел превращён в хранилище');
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
   * Приём файлов, перетащенных из системы. Копируются как есть, включая
   * двоичные: заметочник должен уметь принять картинку и pdf так же просто,
   * как это делает проводник.
   */
  async importExternalFiles(files: File[], targetFolder: string): Promise<number> {
    let added = 0;
    for (const file of files) {
      const dest = uniquePath(this.app, joinPath(targetFolder, sanitizeFileName(file.name)));
      try {
        const data = await file.arrayBuffer();
        await this.lock.withSuppressed(() => this.app.vault.createBinary(dest, data));
        added++;
      } catch (err) {
        new Notice(`Не удалось добавить «${file.name}»: ${(err as Error).message}`, 6000);
      }
    }
    if (added > 0) {
      this.index.touch(targetFolder);
      this.requestRender();
    }
    return added;
  }

  /**
   * Перенести записи sidecar со старого пути на новый — вместе со всем, что
   * лежало внутри переименованной папки.
   */
  private async remapSidecar(oldPath: string, newPath: string): Promise<void> {
    const from = normalizePath(oldPath);
    const to = normalizePath(newPath);
    if (from === to) return;

    if (!this.meta.remap(from, to)) return;
    await this.persist();
    this.requestRender();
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

  private async openNode(node: HNode | null): Promise<void> {
    if (!node) return;
    const file = this.app.vault.getFileByPath(node.path);
    if (file) await this.app.workspace.getLeaf(false).openFile(file);
  }

  /** Единая обёртка: ошибки операции превращаются в Notice, дерево перерисовывается. */
  private async runOp<T>(fn: () => Promise<T>, successMessage: string): Promise<T | null> {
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

/**
 * Что предложить в окне создания. `kind`, заданный пунктом меню, сужает
 * список до одного варианта; иначе решает схема уровня плюс папка.
 */
function allowedForKind(
  kind: NodeKind | undefined,
  levelKinds: NodeKind[],
  canHaveChildren: boolean,
): CreateKind[] {
  if (kind === 'canvas') return ['canvas'];
  if (kind === 'note') return canHaveChildren ? ['document', 'node'] : ['document'];

  const out: CreateKind[] = ['document'];
  // «Узел» предлагаем только там, где схема разрешает следующий уровень:
  // обещать вложенность, которой не будет, хуже, чем не предлагать её вовсе.
  if (canHaveChildren) out.push('node');
  if (levelKinds.includes('canvas')) out.push('canvas');
  out.push('folder');
  return out;
}

/** Ответ окна создания → спецификация узла для ops. */
function toSpec(answer: CreateResult): NodeSpec {
  return {
    // «Узел» — со своей папкой, «Документ» — лист. Единое правило на всех
    // уровнях, включая верхний: раньше наверху документ молча становился папкой.
    container: answer.what === 'node',
    kind: answer.what === 'canvas' ? 'canvas' : 'note',
    titleColor: answer.titleColor ?? null,
    labelOwn: answer.labelOwn ? true : null,
    title: answer.title,
    form: answer.form,
    icon: answer.icon ?? null,
    description: answer.description ?? null,
    label: answer.label ?? null,
  };
}

/** Чистит тег от решётки, скобок и кавычек, которые приносит YAML. */
function add(set: Set<string>, raw: string): void {
  const tag = raw.trim().replace(/^[#[\]'"]+/, '').replace(/[[\]'",]+$/, '').trim();
  if (tag !== '') set.add(tag);
}

function stripExtension(path: string): string {
  return joinPath(dirname(path), stem(path));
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
