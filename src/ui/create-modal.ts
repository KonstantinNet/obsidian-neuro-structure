/**
 * Окно создания.
 *
 * Первый выбор — **что** создаём: документ, канвас или папка. Это язык самого
 * Obsidian, и он честнее прежнего: раньше окно называлось «Добавить книгу»,
 * то есть говорило о позиции в иерархии, а не о том, что человек создаёт.
 *
 * Дальше — тип документа (заметка, чек-лист, справка, журнал), имя, описание
 * и иконка. Всё на одном экране с прогрессивным раскрытием: блок «Тип»
 * появляется только для документа. Мастер из трёх шагов дал бы то же самое,
 * но заставлял бы ходить назад, чтобы увидеть уже сделанный выбор.
 *
 * Уровень схемы в окне не упоминается вовсе: он не выбирается пользователем.
 * Вместо него — путь, по которому файл появится: это тот же смысл, но проверяемый.
 */
import { Modal, setIcon, type App } from 'obsidian';
import {
  CANVAS_ICON,
  DEFAULT_FORM,
  DOC_FORMS,
  FOLDER_ICON,
  docForm,
  formIcon,
  type CreateKind,
  type DocFormName,
} from '../model/forms';
import { defaultIconLabel, pickIcon } from './icon-picker';
import { LABEL_COLORS, labelTitle } from '../model/labels';

/**
 * Быстрый ряд под полем имени. Подобран нарочно разнородным, по одной штуке
 * из каждой смысловой группы: если взять первые двенадцать из общего каталога,
 * весь ряд окажется вариациями документа, и смысл быстрого выбора пропадёт.
 */
export const QUICK_ICONS = [
  'book',
  'book-open',
  'library',
  'notebook',
  'file-text',
  'list-checks',
  'folder',
  'layout-dashboard',
  'code',
  'brain',
  'lightbulb',
  'star',
];

export interface CreateResult {
  what: CreateKind;
  title: string;
  /** Цветная метка; пусто ⇒ строка в дереве не красится. */
  label?: string;
  /** Цвет названия и иконки — отдельная ось от метки. */
  titleColor?: string;
  /** Точка сохраняет свой цвет вопреки цвету названия. */
  labelOwn?: boolean;
  /** Только для документа. */
  form?: DocFormName;
  /** Явный выбор пользователя; пусто ⇒ работает иконка по умолчанию. */
  icon?: string;
  description?: string;
}

export interface CreateOptions {
  /** Куда попадёт: «Знания › Справочник Docker». Заменяет прежнюю метку уровня. */
  location: string;
  /** Иконка уровня — умолчание для базовой заметки. */
  levelIcon: string;
  /**
   * Что здесь вообще можно создать. Список считает вызывающий: он знает и схему
   * уровня (§4.5), и то, не задан ли вид жёстко пунктом меню «Создать канвас».
   * Единственный элемент означает, что выбора нет — ряд просто не показывается.
   */
  allowed: CreateKind[];
  /** Живой предпросмотр итогового пути. */
  previewPath?(draft: { what: CreateKind; title: string }): string;
  /** Занято ли имя — показываем до нажатия «Создать», а не после. */
  isTaken?(draft: { what: CreateKind; title: string }): boolean;
  /**
   * Есть ли куда сохранить иконку и описание. В свободном режиме у обычного
   * файла такого места нет, и показывать эти поля значило бы обещать зря.
   */
  metaAllowed?(what: CreateKind): boolean;
  /**
   * Есть ли куда сохранить метку. Она умещается в sidecar рядом с чем угодно,
   * поэтому по умолчанию доступна всегда — в отличие от иконки и описания.
   */
  labelAllowed?(what: CreateKind): boolean;
}

interface Segment<T> {
  value: T;
  label: string;
  hint?: string;
  icon: string;
}

export class CreateModal extends Modal {
  private submitted = false;
  private what: CreateKind = 'document';
  private form: DocFormName = DEFAULT_FORM;
  private title = '';
  private description = '';
  private icon: string | undefined;
  private label: string | undefined;

  private formRow!: HTMLElement;
  private labelRow!: HTMLElement;
  private ownRow!: HTMLElement;
  private ownToggle!: HTMLInputElement;
  private titleCells: { name: string | undefined; el: HTMLElement }[] = [];
  private labelCells: { name: string | undefined; el: HTMLElement }[] = [];
  private titleColor: string | undefined;
  private labelOwn = false;
  private descriptionRow!: HTMLElement;
  private iconRow!: HTMLElement;
  private pathEl!: HTMLElement;
  private previewEl!: HTMLElement;
  private createBtn!: HTMLButtonElement;
  private quickCells: { id: string; el: HTMLElement }[] = [];

  constructor(
    app: App,
    private opts: CreateOptions,
    private resolve: (result: CreateResult | null) => void,
  ) {
    super(app);
    // Начинаем с первого разрешённого: если вид задан жёстко, окно сразу в нём.
    this.what = opts.allowed[0] ?? 'document';
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('ns-create');
    // Ширину задаём самому окну, а не его содержимому: иначе контент
    // оказывается шире модалки и вылезает за её границу.
    this.modalEl.addClass('ns-create-modal');

    contentEl.createEl('h3', { text: 'Добавить' });
    contentEl.createDiv({ cls: 'ns-create-hint', text: this.opts.location });

    this.renderWhat(contentEl);
    this.renderForm(contentEl);
    const input = this.renderName(contentEl);
    this.renderDescription(contentEl);
    this.renderLabels(contentEl);
    this.renderIcons(contentEl);

    const buttons = contentEl.createDiv({ cls: 'ns-create-buttons' });
    this.createBtn = buttons.createEl('button', { cls: 'mod-cta', text: 'Создать' });
    this.createBtn.onclick = () => this.submit();
    buttons.createEl('button', { text: 'Отмена' }).onclick = () => this.close();

    this.refresh();
    window.setTimeout(() => input.focus(), 0);
  }

  // ── что создаём ──────────────────────────────────────────────

  private renderWhat(parent: HTMLElement): void {
    const all: Segment<CreateKind>[] = [
      { value: 'document', label: 'Документ', hint: 'текст в markdown', icon: 'file-text' },
      { value: 'node', label: 'Узел', hint: 'раздел с вложенностью', icon: 'folder-tree' },
      { value: 'canvas', label: 'Канвас', hint: 'визуальная схема', icon: CANVAS_ICON },
      { value: 'folder', label: 'Папка', hint: 'вложения и файлы', icon: FOLDER_ICON },
    ];
    const options = all.filter((o) => this.opts.allowed.includes(o.value));

    const row = parent.createDiv({ cls: 'ns-create-row' });
    // Выбирать не из чего — ряд не рисуем: пустой вопрос хуже отсутствующего.
    if (options.length < 2) return;
    row.createEl('label', { cls: 'ns-create-label', text: 'Что создаём' });
    this.segments(row, options, () => this.what, (v) => {
      this.what = v;
      this.refresh();
    }, 'ns-create-what');
  }

  // ── тип документа ─────────────────────────────────────────────

  private renderForm(parent: HTMLElement): void {
    this.formRow = parent.createDiv({ cls: 'ns-create-row' });
    this.formRow.createEl('label', { cls: 'ns-create-label', text: 'Тип документа' });
    this.segments(
      this.formRow,
      DOC_FORMS.map((f) => ({
        value: f.name,
        label: f.label,
        hint: f.hint,
        icon: f.icon ?? this.opts.levelIcon,
      })),
      () => this.form,
      (v) => {
        this.form = v;
        this.refresh();
      },
      'ns-create-forms',
    );
  }

  private segments<T>(
    parent: HTMLElement,
    options: Segment<T>[],
    get: () => T,
    set: (value: T) => void,
    cls: string,
  ): void {
    const group = parent.createDiv({ cls: `ns-create-segments ${cls}` });
    const cells: { value: T; el: HTMLElement }[] = [];
    for (const option of options) {
      const cell = group.createDiv({ cls: 'ns-create-segment' });
      cell.tabIndex = 0;
      const head = cell.createDiv({ cls: 'ns-create-segment-head' });
      setIcon(head.createSpan({ cls: 'ns-icon' }), option.icon);
      head.createSpan({ text: option.label });
      if (option.hint) cell.createDiv({ cls: 'ns-create-segment-hint', text: option.hint });

      const choose = () => {
        set(option.value);
        for (const c of cells) c.el.toggleClass('ns-create-segment-active', c.value === get());
      };
      cell.onclick = choose;
      cell.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          choose();
        }
      };
      cells.push({ value: option.value, el: cell });
    }
    for (const c of cells) c.el.toggleClass('ns-create-segment-active', c.value === get());
  }

  // ── имя, описание, иконка ─────────────────────────────────────

  private renderName(parent: HTMLElement): HTMLInputElement {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    row.createEl('label', { cls: 'ns-create-label', text: 'Название' });
    const input = row.createEl('input', {
      cls: 'ns-prompt-input',
      attr: { type: 'text', placeholder: 'Например: Сети Docker' },
    });
    input.addEventListener('input', () => {
      this.title = input.value;
      this.refresh();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submit();
      }
    });
    this.pathEl = row.createDiv({ cls: 'ns-create-path' });
    return input;
  }

  private renderDescription(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    this.descriptionRow = row;
    row.createEl('label', { cls: 'ns-create-label', text: 'Описание — необязательно' });
    const input = row.createEl('input', {
      cls: 'ns-prompt-input',
      attr: { type: 'text', placeholder: 'Что внутри — видно в дереве при наведении' },
    });
    input.addEventListener('input', () => {
      this.description = input.value;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submit();
      }
    });
  }

  /**
   * Два ряда цветов: метка (точка справа) и цвет названия (красит имя с иконкой).
   *
   * По умолчанию цвета нет вовсе: цвет должен что-то значить, а «у всех
   * одинаковый кружок» не значит ничего. Если задать оба, точка по умолчанию
   * следует за цветом названия — два разных цвета на строке читаются как сбой;
   * галочка возвращает точке её собственный цвет.
   */
  private renderLabels(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    this.labelRow = row;

    this.titleCells = this.colorStrip(row, 'Цвет названия — необязательно', (name) => {
      this.titleColor = name;
    });
    this.labelCells = this.colorStrip(row, 'Метка — необязательно', (name) => {
      this.label = name;
    });

    const own = row.createDiv({ cls: 'ns-props-own' });
    this.ownRow = own;
    const wrap = own.createEl('label', { cls: 'ns-props-check' });
    this.ownToggle = wrap.createEl('input', { attr: { type: 'checkbox' } });
    wrap.createSpan({ text: 'Точка сохраняет свой цвет' });
    this.ownToggle.addEventListener('change', () => {
      this.labelOwn = this.ownToggle.checked;
      this.refresh();
    });
  }

  /** Один ряд из восьми цветов темы плюс «без цвета». */
  private colorStrip(
    parent: HTMLElement,
    label: string,
    onPick: (name: string | undefined) => void,
  ): { name: string | undefined; el: HTMLElement }[] {
    const head = parent.createDiv({ cls: 'ns-create-icons-head' });
    head.createEl('label', { cls: 'ns-create-label', text: label });
    const nameEl = head.createDiv({ cls: 'ns-create-preview', text: labelTitle(undefined) });

    const strip = parent.createDiv({ cls: 'ns-label-strip' });
    const none = strip.createDiv({ cls: 'ns-label-dot ns-label-none', attr: { title: 'Без цвета' } });
    none.tabIndex = 0;
    setIcon(none, 'ban');
    const cells: { name: string | undefined; el: HTMLElement }[] = [{ name: undefined, el: none }];

    for (const color of LABEL_COLORS) {
      const dot = strip.createDiv({ cls: 'ns-label-dot', attr: { title: color.title } });
      dot.tabIndex = 0;
      dot.style.setProperty('--ns-label', color.token);
      cells.push({ name: color.name, el: dot });
    }

    for (const cell of cells) {
      const choose = () => {
        onPick(cell.name);
        nameEl.setText(labelTitle(cell.name));
        this.refresh();
      };
      cell.el.onclick = choose;
      cell.el.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          choose();
        }
      };
    }
    none.addClass('ns-label-dot-current');
    return cells;
  }

  private renderIcons(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    this.iconRow = row;
    // Превью стоит в заголовке секции, а не под ней: внизу длинного окна
    // его закрывала бы липкая панель кнопок ровно тогда, когда оно нужно.
    const head = row.createDiv({ cls: 'ns-create-icons-head' });
    head.createEl('label', { cls: 'ns-create-label', text: 'Иконка' });
    this.previewEl = head.createDiv({ cls: 'ns-create-preview' });
    const box = row.createDiv({ cls: 'ns-create-icons' });

    const grid = box.createDiv({ cls: 'ns-icon-grid ns-icon-grid-compact' });
    this.quickCells = [];
    for (const id of QUICK_ICONS) {
      const cell = grid.createDiv({ cls: 'ns-icon-cell', attr: { title: id } });
      cell.tabIndex = 0;
      setIcon(cell.createSpan({ cls: 'ns-icon-cell-glyph' }), id);
      const choose = () => {
        this.icon = this.icon === id ? undefined : id; // повторный клик снимает выбор
        this.refresh();
      };
      cell.onclick = choose;
      cell.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          choose();
        }
      };
      this.quickCells.push({ id, el: cell });
    }

    const more = box.createEl('button', { cls: 'ns-create-more', text: 'Все иконки…' });
    more.onclick = async () => {
      const chosen = await pickIcon(this.app, this.icon, this.defaultIcon(), this.defaultLabel());
      if (chosen === undefined) return; // окно закрыли — ничего не меняем
      this.icon = chosen ?? undefined;
      this.refresh();
    };

  }

  // ── состояние ─────────────────────────────────────────────────

  /** Иконка, которая будет использована, если пользователь ничего не выбрал. */
  private defaultIcon(): string {
    if (this.what === 'folder') return FOLDER_ICON;
    if (this.what === 'canvas') return CANVAS_ICON;
    return formIcon(this.form) ?? this.opts.levelIcon;
  }

  private defaultLabel(): string {
    return defaultIconLabel({ what: this.what, form: this.form });
  }

  private refresh(): void {
    // Тип документа спрашиваем только у документа: у канваса и папки его нет.
    this.formRow.toggleClass('ns-hidden', this.what !== 'document' && this.what !== 'node');
    const meta = this.opts.metaAllowed?.(this.what) ?? true;
    this.descriptionRow.toggleClass('ns-hidden', !meta);
    this.iconRow.toggleClass('ns-hidden', !meta);
    this.labelRow.toggleClass('ns-hidden', !(this.opts.labelAllowed?.(this.what) ?? true));

    const title = this.title.trim();
    const draft = { what: this.what, title };
    const path = title === '' ? '' : (this.opts.previewPath?.(draft) ?? '');
    const taken = title !== '' && (this.opts.isTaken?.(draft) ?? false);

    this.pathEl.empty();
    if (path !== '') {
      this.pathEl.setText(taken ? `${path} — уже занято, будет добавлен номер` : path);
      this.pathEl.toggleClass('ns-create-path-warn', taken);
    }

    const effective = this.icon ?? this.defaultIcon();
    this.previewEl.empty();
    setIcon(this.previewEl.createSpan({ cls: 'ns-icon-cell-glyph' }), effective);
    this.previewEl.createSpan({
      text: this.icon ? `Иконка: ${this.icon}` : `Иконка по умолчанию для ${this.defaultLabel()}`,
    });
    for (const cell of this.quickCells) cell.el.toggleClass('ns-icon-cell-current', cell.id === this.icon);
    for (const c of this.titleCells) c.el.toggleClass('ns-label-dot-current', c.name === this.titleColor);
    for (const c of this.labelCells) c.el.toggleClass('ns-label-dot-current', c.name === this.label);
    // Галочка появляется, только когда есть о чём спрашивать: и цвет, и метка.
    this.ownRow.toggleClass('ns-hidden', !(this.titleColor && this.label));
    this.ownToggle.checked = this.labelOwn;

    if (this.createBtn) this.createBtn.disabled = title === '';
  }

  private submit(): void {
    const title = this.title.trim();
    if (title === '') return;
    this.submitted = true;
    this.close();
    const meta = this.opts.metaAllowed?.(this.what) ?? true;
    this.resolve({
      what: this.what,
      title,
      // Тип есть и у документа, и у узла — ряд «Тип документа» показывается
      // обоим, и выбранное не должно молча теряться для узла.
      form: this.what === 'document' || this.what === 'node' ? this.form : undefined,
      icon: meta ? this.icon : undefined,
      description: meta ? this.description.trim() || undefined : undefined,
      label: (this.opts.labelAllowed?.(this.what) ?? true) ? this.label : undefined,
      titleColor: (this.opts.labelAllowed?.(this.what) ?? true) ? this.titleColor : undefined,
      labelOwn: this.labelOwn,
    });
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.submitted) this.resolve(null);
  }
}

export function askCreate(app: App, opts: CreateOptions): Promise<CreateResult | null> {
  return new Promise((resolve) => new CreateModal(app, opts, resolve).open());
}

/** Подпись формы для меню «Тип документа…». */
export function formLabel(form: DocFormName | undefined): string {
  return docForm(form).label;
}
