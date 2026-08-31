/**
 * Настройки плагина (§12).
 *
 * Пер-пространственные параметры (строгость, уровни, префиксы) живут в
 * `.neuro/spaces.yaml` (§16.2). Здесь остаётся то, что действительно глобально,
 * плюс `roots` — фолбэк на случай, когда `spaces.yaml` ещё не заведён:
 * без него плагин был бы неработоспособен вне полной сборки «Нейромозга».
 *
 * Ключевой принцип: пока ни одно пространство не объявлено строгим,
 * плагин ничего не запрещает — он просто даёт дерево.
 */
import { App, Notice, PluginSettingTab, Setting, normalizePath } from 'obsidian';
import { DEFAULT_SCHEMA } from './model/schema';
import type { SidecarMeta } from './model/types';
import type { LevelDef } from './model/schema';
import { DEFAULT_HIDDEN_FOLDERS } from './model/index-store';
import { SPACES_FILE, spacesTemplate } from './model/spaces';
import { existsRaw } from './util/adapter-io';
import { DEFAULT_CODE_EXTENSIONS, sanitizeExtensions } from './model/code-languages';
import { DEFAULT_SORT, SORT_OPTIONS, isSortMode, type SortMode } from './model/sort';
import type NeuroStructurePlugin from './main';

export interface NsSettings {
  /** Фолбэк, пока нет spaces.yaml. Пустой список ⇒ плагин ничего не ограничивает. */
  roots: string[];
  /** Строгость для roots-фолбэка. В spaces.yaml задаётся на пространство. */
  fallbackMode: 'off' | 'soft' | 'strict' | 'hard';
  indexFileName: string;
  /**
   * Как называется файл-узел внутри своей папки.
   * `folder` — по имени папки (`Глава A/Глава A.md`): так узел виден в графе,
   * поиске и быстром переключателе под настоящим именем.
   * `fixed` — всегда `_index.md`, как в §4.1.
   */
  indexNaming: 'folder' | 'fixed';
  schema: LevelDef[];
  canvasGuard: 'off' | 'file' | 'live';
  canvasCanBeContainer: boolean;
  autoPromote: boolean;
  autoDemote: boolean;
  numberPrefix: boolean;
  hideNativeExplorer: boolean;
  /**
   * Прятать блок свойств в редакторе. `ns-*` — служебное зеркало (§4.2),
   * человеку оно каждый раз не нужно, поэтому по умолчанию скрыто.
   */
  hideProperties: boolean;
  /** Показывать точки зон рядом с меткой. По умолчанию нет: цвет отдан меткам. */
  showZoneDots: boolean;
  /** Перехватывать Cmd+N: вместо родного окна открывается наше. */
  interceptNewNote: boolean;
  /** Клик по узлу открывает сквозное чтение, а не редактор. */
  readerOnOpen: boolean;
  /** Открывать исходники в собственном вью с подсветкой. */
  codeViewer: boolean;
  /** Расширения, которые плагин берёт на себя. `md` и `canvas` не берутся никогда. */
  codeExtensions: string[];
  generateChildrenBlock: boolean;
  hiddenFolders: string[];
  exceptions: string[];
  /** путь → sidecar-метаданные .canvas: uid, порядок, иконка, описание (§4.2). */
  canvasMeta: Record<string, SidecarMeta & { uid: string }>;
  /** путь → sidecar-метаданные папки-хранилища: иконка, описание, метка. */
  folderMeta: Record<string, SidecarMeta>;
  /**
   * путь → метка обычного файла. В свободном режиме файлы принципиально живут
   * без `ns-*` внутри, поэтому метка хранится рядом, а не в самом файле.
   */
  fileMeta: Record<string, SidecarMeta>;
  /** Порядок строк по умолчанию — для уровней без собственной сортировки. */
  sortMode: SortMode;
  /** Показывать скрытые файлы и папки (те, что с точки). */
  showHidden: boolean;
  /** Чем метка красит строку: точкой, названием или и тем и другим. */
  labelDisplay: 'dot' | 'title' | 'both';
  /**
   * УСТАРЕЛО: раскрытие дерева переехало в vault-scoped localStorage
   * (`plugin/local-state.ts`) — это состояние устройства, а не настройка.
   * Поле осталось ради миграции старых data.json и всегда пусто.
   */
  expanded: string[];
}

export const DEFAULT_SETTINGS: NsSettings = {
  roots: [],
  fallbackMode: 'strict',
  indexFileName: '_index.md',
  indexNaming: 'folder',
  schema: DEFAULT_SCHEMA,
  canvasGuard: 'file',
  canvasCanBeContainer: false,
  autoPromote: true,
  autoDemote: false,
  numberPrefix: false,
  hideNativeExplorer: false,
  hideProperties: true,
  showZoneDots: false,
  interceptNewNote: true,
  readerOnOpen: false,
  codeViewer: true,
  codeExtensions: [...DEFAULT_CODE_EXTENSIONS],
  generateChildrenBlock: true,
  hiddenFolders: [...DEFAULT_HIDDEN_FOLDERS],
  exceptions: [],
  canvasMeta: {},
  folderMeta: {},
  fileMeta: {},
  sortMode: DEFAULT_SORT,
  showHidden: false,
  labelDisplay: 'dot',
  expanded: [],
};

export class NsSettingTab extends PluginSettingTab {
  /**
   * Отложенное сохранение для текстовых полей: `saveSettings` перечитывает
   * пространства и пересобирает индекс, и делать это на каждый введённый
   * символ — значит пересобирать большой vault на каждую букву.
   */
  private saveTimer: number | null = null;

  constructor(
    app: App,
    private plugin: NeuroStructurePlugin,
  ) {
    super(app, plugin);
  }

  private saveSoon(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.plugin.saveSettings();
    }, 600);
  }

  /** Дожать отложенное сохранение немедленно — зовётся и из onunload плагина. */
  flushPending(): void {
    if (this.saveTimer === null) return;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    void this.plugin.saveSettings();
  }

  hide(): void {
    // Уходя из настроек, не теряем недописанное: дожимаем отложенное сохранение.
    this.flushPending();
    super.hide();
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;

    // ── Пространства ─────────────────────────────────────────────
    new Setting(containerEl).setName('Пространства').setHeading();

    const info = containerEl.createDiv({ cls: 'ns-settings-note' });
    info.setText('Проверяю .neuro/spaces.yaml…');
    void existsRaw(this.app.vault.adapter, SPACES_FILE).then((present) => {
      info.setText(
        present
          ? `Строгость и уровни читаются из ${SPACES_FILE}. Список ниже используется только когда этого файла нет.`
          : `Файла ${SPACES_FILE} нет — работает список корней ниже. Когда появится spaces.yaml, он станет главным (§16.2).`,
      );
    });

    const problems = this.plugin.spacesConfigProblems();
    if (problems.length > 0) {
      const box = containerEl.createDiv({ cls: 'ns-settings-note ns-settings-problems' });
      box.setText(`Замечания к spaces.yaml: ${problems.join('; ')}`);
    }

    new Setting(containerEl)
      .setName('Создать spaces.yaml')
      .setDesc('Заготовка с одним строгим пространством. Существующий файл не перезаписывается.')
      .addButton((b) =>
        b.setButtonText('Создать').onClick(async () => {
          await this.plugin.createSpacesFile();
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName('Управляемые корни (фолбэк)')
      .setDesc('По одному пути в строке. Каждый корень — пространство, его прямые дети становятся узлами верхнего уровня.')
      .addTextArea((t) => {
        t.setPlaceholder('Знания/Книги')
          .setValue(s.roots.join('\n'))
          .onChange(async (value) => {
            s.roots = value
              .split('\n')
              .map((line) => normalizePath(line.trim()))
              .filter((line) => line !== '');
            this.saveSoon();
          });
        t.inputEl.rows = 4;
        t.inputEl.addClass('ns-settings-textarea');
      });

    new Setting(containerEl)
      .setName('Строгость для корней-фолбэка')
      .setDesc('off — только дерево. soft — Notice и бейдж. strict — модалка с выбором. hard — молчаливый откат (опасно).')
      .addDropdown((d) =>
        d
          .addOptions({ off: 'off — ничего не запрещать', soft: 'soft — предупреждать', strict: 'strict — спрашивать', hard: 'hard — откатывать молча' })
          .setValue(s.fallbackMode)
          .onChange(async (v) => {
            s.fallbackMode = v as NsSettings['fallbackMode'];
            await this.plugin.saveSettings();
          }),
      );

    // ── Структура ─────────────────────────────────────────────
    new Setting(containerEl).setName('Структура').setHeading();

    new Setting(containerEl)
      .setName('Имя фиксированного файла-узла')
      .setDesc('Используется в режиме «Всегда _index.md» и признаётся в любом режиме. Должно оканчиваться на .md.')
      .addText((t) =>
        t.setValue(s.indexFileName).onChange((v) => {
          const name = v.trim();
          if (name === '' || !name.endsWith('.md')) {
            // Молчаливый отказ сбивает с толку — подсвечиваем, как у схемы.
            t.inputEl.addClass('ns-invalid');
            return;
          }
          t.inputEl.removeClass('ns-invalid');
          s.indexFileName = name;
          this.saveSoon();
        }),
      );

    new Setting(containerEl)
      .setName('Именование файла-узла')
      .setDesc('«По имени папки» — узел виден в графе и поиске под настоящим именем, а не как _index. После смены выполните команду «Привести имена файлов-узлов к папкам».')
      .addDropdown((d) =>
        d
          .addOptions({ folder: 'По имени папки', fixed: 'Всегда _index.md' })
          .setValue(s.indexNaming ?? 'folder')
          .onChange(async (v) => {
            s.indexNaming = v === 'fixed' ? 'fixed' : 'folder';
            await this.plugin.saveSettings();
            new Notice('Выполните команду «Привести имена файлов-узлов к папкам»', 6000);
          }),
      );

    new Setting(containerEl)
      .setName('Схема уровней (JSON)')
      .setDesc('Другой набор уровней = другая предметная модель без правки кода (§4.5).')
      .addTextArea((t) => {
        t.setValue(JSON.stringify(s.schema, null, 2)).onChange(async (value) => {
          try {
            const parsed = JSON.parse(value) as LevelDef[];
            if (!Array.isArray(parsed) || parsed.length === 0) {
              // «Валидный JSON, но не схема» — такая же ошибка, как битый JSON.
              t.inputEl.addClass('ns-invalid');
              return;
            }
            s.schema = parsed;
            t.inputEl.removeClass('ns-invalid');
            this.saveSoon();
          } catch {
            t.inputEl.addClass('ns-invalid');
          }
        });
        t.inputEl.rows = 12;
        t.inputEl.addClass('ns-settings-textarea');
      });

    new Setting(containerEl)
      .setName('Числовые префиксы')
      .setDesc('Имена вида «01 Глава A» — порядок виден и в нативном проводнике.')
      .addToggle((t) =>
        t.setValue(s.numberPrefix).onChange(async (v) => {
          s.numberPrefix = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('Автоматический promote')
      .setDesc('Лист сам становится папкой с _index.md, когда у него появляется первый ребёнок (§7.1).')
      .addToggle((t) =>
        t.setValue(s.autoPromote).onChange(async (v) => {
          s.autoPromote = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('Автоматический demote')
      .setDesc('Сворачивать папку обратно в файл, когда удалён последний ребёнок. Выключено: мигающая структура раздражает (§7.2).')
      .addToggle((t) =>
        t.setValue(s.autoDemote).onChange(async (v) => {
          s.autoDemote = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('Канвас может быть контейнером')
      .setDesc('По умолчанию выключено: канвас — визуализация, а не контейнер (§7.1).')
      .addToggle((t) =>
        t.setValue(s.canvasCanBeContainer).onChange(async (v) => {
          s.canvasCanBeContainer = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('Оглавление детей в _index.md')
      .setDesc('Управляемый блок %% ns:children %% — навигация и связи между узлами в графе Obsidian. Без него граф не знает про вложенность.')
      .addToggle((t) =>
        t.setValue(s.generateChildrenBlock).onChange(async (v) => {
          s.generateChildrenBlock = v;
          await this.plugin.saveSettings();
        }),
      );

    // ── Canvas guard ─────────────────────────────────────────────
    new Setting(containerEl).setName('Canvas guard').setHeading();

    new Setting(containerEl)
      .setName('Режим')
      .setDesc('file — файловая валидация, работает всегда. live — плюс патч вью: быстрее, но недокументированный API (§9.3).')
      .addDropdown((d) =>
        d
          .addOptions({ off: 'off — выключен', file: 'file — файловая валидация', live: 'live — файловая + патч вью' })
          .setValue(s.canvasGuard)
          .onChange(async (v) => {
            s.canvasGuard = v as NsSettings['canvasGuard'];
            await this.plugin.saveSettings();
            this.plugin.refreshCanvasGuard();
          }),
      );

    // ── Вид ─────────────────────────────────────────────
    new Setting(containerEl).setName('Вид').setHeading();

    new Setting(containerEl)
      .setName('Скрыть нативный проводник')
      .setDesc('Прячется CSS-классом, ничего не отсоединяется — обратимо мгновенно (ADR-4).')
      .addToggle((t) =>
        t.setValue(s.hideNativeExplorer).onChange(async (v) => {
          s.hideNativeExplorer = v;
          await this.plugin.saveSettings();
          this.plugin.applyNativeExplorerVisibility();
        }),
      );

    new Setting(containerEl)
      .setName('Перехватывать «Создать новую заметку»')
      .setDesc('Cmd+N открывает окно плагина: с типом, меткой и иконкой. Выключите, чтобы вернуть родное поведение Obsidian.')
      .addToggle((t) =>
        t.setValue(s.interceptNewNote).onChange(async (v) => {
          s.interceptNewNote = v;
          await this.plugin.saveSettings();
          // Выключение действует сразу: патч проверяет настройку при каждом
          // вызове. Перезапуск нужен только чтобы поставить патч, которого нет.
          if (v && !this.plugin.newNotePatched()) {
            new Notice('Перезапустите плагин, чтобы включить перехват', 5000);
          }
        }),
      );

    new Setting(containerEl)
      .setName('Метка без своего цвета названия')
      .setDesc(
        'Что делать с объектами, которым цвет названия не задавали отдельно. ' +
          'У каждого объекта цвет названия настраивается в его свойствах и важнее этого.',
      )
      .addDropdown((d) =>
        d
          .addOptions({ dot: 'Точкой', title: 'Цветом названия', both: 'И тем и другим' })
          .setValue(s.labelDisplay ?? 'dot')
          .onChange(async (v) => {
            s.labelDisplay = v === 'title' || v === 'both' ? v : 'dot';
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Порядок строк по умолчанию')
      .setDesc('Действует там, где для папки не задан свой порядок. Сортировка папки на её содержимое вглубь не распространяется.')
      .addDropdown((d) => {
        for (const option of SORT_OPTIONS) d.addOption(option.mode, option.label);
        d.setValue(s.sortMode ?? DEFAULT_SORT).onChange(async (v) => {
          s.sortMode = isSortMode(v) ? v : DEFAULT_SORT;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName('Показывать точки зон')
      .setDesc('Цвет в дереве по умолчанию означает метку, которую вы поставили. Точки зон можно вернуть — они встанут рядом.')
      .addToggle((t) =>
        t.setValue(s.showZoneDots).onChange(async (v) => {
          s.showZoneDots = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('Скрывать свойства документа')
      .setDesc('Блок ns-uid / ns-type / ns-order — служебное зеркало пути. Прячется CSS-классом, файлы не меняются.')
      .addToggle((t) =>
        t.setValue(s.hideProperties).onChange(async (v) => {
          s.hideProperties = v;
          await this.plugin.saveSettings();
          this.plugin.applyPropertiesVisibility();
        }),
      );

    new Setting(containerEl).setName('Чтение').setHeading();

    new Setting(containerEl)
      .setName('Открывать узлы в режиме чтения')
      .setDesc('Клик по узлу открывает его вместе со всеми потомками одним прокручиваемым документом, а не редактор.')
      .addToggle((t) =>
        t.setValue(s.readerOnOpen).onChange(async (v) => {
          s.readerOnOpen = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl).setName('Просмотр кода').setHeading();

    new Setting(containerEl)
      .setName('Открывать исходники в Obsidian')
      .setDesc('Свой вью с подсветкой синтаксиса, только для чтения. Требует перезапуска плагина.')
      .addToggle((t) =>
        t.setValue(s.codeViewer).onChange(async (v) => {
          s.codeViewer = v;
          await this.plugin.saveSettings();
          new Notice('Перезапустите плагин, чтобы применить', 5000);
        }),
      );

    new Setting(containerEl)
      .setName('Расширения')
      .setDesc('Через пробел или запятую. md, canvas, картинки и медиа не перехватываются никогда.')
      .addTextArea((t) => {
        t.setValue(s.codeExtensions.join(' ')).onChange((value) => {
          s.codeExtensions = sanitizeExtensions(value.split(/[\s,]+/));
          this.saveSoon();
        });
        t.inputEl.rows = 4;
        t.inputEl.addClass('ns-settings-textarea');
      });

    new Setting(containerEl)
      .setName('Вернуть список по умолчанию')
      .addButton((b) =>
        b.setButtonText('Сбросить').onClick(async () => {
          s.codeExtensions = [...DEFAULT_CODE_EXTENSIONS];
          await this.plugin.saveSettings();
          this.display();
        }),
      );

    new Setting(containerEl).setName('Скрытые папки').setHeading();

    new Setting(containerEl)
      .setName('Список папок')
      .setDesc('По одной в строке. Всё, что начинается с точки, скрывается всегда.')
      .addTextArea((t) => {
        t.setValue(s.hiddenFolders.join('\n')).onChange((value) => {
          s.hiddenFolders = value
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l !== '');
          this.saveSoon();
        });
        t.inputEl.rows = 4;
        t.inputEl.addClass('ns-settings-textarea');
      });

    // ── Исключения ─────────────────────────────────────────────
    new Setting(containerEl).setName('Исключения').setHeading();

    const exCount = s.exceptions.length;
    new Setting(containerEl)
      .setName('Узлы, помеченные «оставить как есть»')
      .setDesc(exCount === 0 ? 'Пока пусто.' : `${exCount} шт. Их нарушения не показываются.`)
      .addButton((b) =>
        b
          .setButtonText('Очистить')
          .setDisabled(exCount === 0)
          .onClick(async () => {
            s.exceptions = [];
            await this.plugin.saveSettings();
            this.plugin.rebuildIndex();
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName('Пересобрать индекс')
      .setDesc('Полная пересборка дерева из файловой системы.')
      .addButton((b) =>
        b.setButtonText('Пересобрать').onClick(() => {
          this.plugin.rebuildIndex();
        }),
      );

    containerEl.createDiv({ cls: 'ns-settings-note' }).setText(
      'Приёмочное свойство (§15.10): выключите плагин — структура останется валидным Obsidian-vault. Иерархия хранится в файловой системе, а не в базе плагина.',
    );
  }
}

export { spacesTemplate };
