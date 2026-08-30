/**
 * Одно окно свойств вместо шести пунктов меню.
 *
 * Раньше имя, описание, иконка и метка правились по отдельности, каждое своим
 * диалогом: чтобы оформить один узел, приходилось открыть меню четыре раза.
 * Здесь всё сразу и с предпросмотром — видно, как строка будет выглядеть.
 */
import { App, Modal, setIcon } from 'obsidian';
import { effectiveLabel, labelColor } from '../model/labels';
import { pickIcon } from './icon-picker';
import { colorStrip, quickIconGrid, type ColorStripHandle, type IconGridHandle } from './color-strip';

export interface PropertiesValue {
  /** Имя без расширения; `null` — переименование для этого объекта недоступно. */
  name: string | null;
  description: string;
  /** Явно выбранная иконка; пусто — работает иконка по умолчанию. */
  icon: string | undefined;
  label: string | undefined;
  titleColor: string | undefined;
  /** Точка сохраняет свой цвет, даже когда задан цвет названия. */
  labelOwn: boolean;
}

export interface PropertiesOptions {
  title: string;
  /** Что за объект — показывается под заголовком. */
  subtitle: string;
  /** Иконка по умолчанию: та, что будет, если своей не выбрано. */
  fallbackIcon: string;
  /** Описание хранить негде — скрываем поле (сейчас таких нет, но пусть будет). */
  descriptionAllowed?: boolean;
  value: PropertiesValue;
}

export function askProperties(app: App, opts: PropertiesOptions): Promise<PropertiesValue | null> {
  return new Promise((resolve) => new PropertiesModal(app, opts, resolve).open());
}

class PropertiesModal extends Modal {
  private value: PropertiesValue;
  private decided = false;

  private previewIcon!: HTMLElement;
  private previewTitle!: HTMLElement;
  private previewDot!: HTMLElement;
  private labelStrip!: ColorStripHandle;
  private titleStrip!: ColorStripHandle;
  private iconGrid!: IconGridHandle;
  private ownRow!: HTMLElement;
  private ownToggle!: HTMLInputElement;

  constructor(
    app: App,
    private opts: PropertiesOptions,
    private done: (value: PropertiesValue | null) => void,
  ) {
    super(app);
    this.value = { ...opts.value };
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass('ns-props');
    contentEl.empty();
    contentEl.createEl('h3', { text: this.opts.title });
    contentEl.createDiv({ cls: 'ns-create-location', text: this.opts.subtitle });

    this.renderPreview(contentEl);
    if (this.value.name !== null) this.renderName(contentEl);
    if (this.opts.descriptionAllowed !== false) this.renderDescription(contentEl);
    this.renderIcons(contentEl);
    this.renderColors(contentEl, 'Цвет названия', 'title');
    this.renderColors(contentEl, 'Метка — точка справа', 'label');
    this.renderOwnToggle(contentEl);
    this.renderButtons(contentEl);
    this.refresh();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.decided) this.done(null);
  }

  // ── предпросмотр строки ──────────────────────────────────────────

  private renderPreview(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    row.createEl('label', { cls: 'ns-create-label', text: 'Как будет выглядеть' });
    const preview = row.createDiv({ cls: 'ns-props-preview' });
    this.previewIcon = preview.createSpan({ cls: 'ns-icon ns-type-icon' });
    this.previewTitle = preview.createSpan({ cls: 'ns-title' });
    this.previewDot = preview.createDiv({ cls: 'ns-label-dot ns-props-preview-dot' });
  }

  private renderName(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    row.createEl('label', { cls: 'ns-create-label', text: 'Название' });
    const input = row.createEl('input', { cls: 'ns-prompt-input', attr: { type: 'text' } });
    input.value = this.value.name ?? '';
    input.addEventListener('input', () => {
      this.value.name = input.value;
      this.refresh();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submit();
      }
    });
    window.setTimeout(() => input.focus(), 0);
  }

  private renderDescription(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    row.createEl('label', { cls: 'ns-create-label', text: 'Описание — видно в дереве при наведении' });
    const input = row.createEl('input', { cls: 'ns-prompt-input', attr: { type: 'text' } });
    input.value = this.value.description;
    input.addEventListener('input', () => {
      this.value.description = input.value;
    });
  }

  private renderIcons(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    const head = row.createDiv({ cls: 'ns-create-icons-head' });
    head.createEl('label', { cls: 'ns-create-label', text: 'Иконка' });
    const more = head.createEl('button', { cls: 'ns-props-more', text: 'Все иконки…' });
    more.onclick = async () => {
      const chosen = await pickIcon(this.app, this.value.icon, this.opts.fallbackIcon, 'по умолчанию');
      if (chosen === undefined) return;
      this.value.icon = chosen ?? undefined;
      this.refresh();
    };

    // Повторный клик снимает выбор — возвращается иконка по умолчанию.
    this.iconGrid = quickIconGrid(row, (id) => {
      this.value.icon = this.value.icon === id ? undefined : id;
      this.refresh();
    });
  }

  /** Оба ряда цветов устроены одинаково, различается только назначение. */
  private renderColors(parent: HTMLElement, label: string, which: 'title' | 'label'): void {
    const row = parent.createDiv({ cls: 'ns-create-row' });
    const initial = which === 'title' ? this.value.titleColor : this.value.label;
    const handle = colorStrip(row, label, initial, (name) => {
      if (which === 'title') this.value.titleColor = name;
      else this.value.label = name;
      this.refresh();
    });
    if (which === 'title') this.titleStrip = handle;
    else this.labelStrip = handle;
  }

  /**
   * Галочка появляется только когда есть о чём спрашивать: и цвет названия,
   * и метка. В остальных случаях вопрос был бы бессмысленным.
   */
  private renderOwnToggle(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'ns-create-row ns-props-own' });
    this.ownRow = row;
    const wrap = row.createEl('label', { cls: 'ns-props-check' });
    this.ownToggle = wrap.createEl('input', { attr: { type: 'checkbox' } });
    wrap.createSpan({ text: 'Точка сохраняет свой цвет' });
    this.ownToggle.checked = this.value.labelOwn;
    this.ownToggle.addEventListener('change', () => {
      this.value.labelOwn = this.ownToggle.checked;
      this.refresh();
    });
    row.createDiv({
      cls: 'ns-create-path',
      text: 'Без галочки точка красится в цвет названия — два разных цвета на строке читаются как ошибка.',
    });
  }

  private renderButtons(parent: HTMLElement): void {
    const buttons = parent.createDiv({ cls: 'ns-create-buttons' });
    const cancel = buttons.createEl('button', { text: 'Отмена' });
    cancel.onclick = () => this.close();
    const ok = buttons.createEl('button', { cls: 'mod-cta', text: 'Сохранить' });
    ok.onclick = () => this.submit();
  }

  private refresh(): void {
    const dot = effectiveLabel(this.value.label, this.value.titleColor, this.value.labelOwn);
    const titleToken = labelColor(this.value.titleColor)?.token;

    this.previewTitle.setText(this.value.name || '(без имени)');
    this.previewTitle.style.color = titleToken ?? '';
    this.previewIcon.style.color = titleToken ?? '';
    this.previewIcon.empty();
    setIcon(this.previewIcon, this.value.icon || this.opts.fallbackIcon);

    const dotToken = labelColor(dot)?.token;
    this.previewDot.toggleClass('ns-hidden', !dotToken);
    if (dotToken) this.previewDot.style.setProperty('--ns-label', dotToken);

    this.titleStrip.setCurrent(this.value.titleColor);
    this.labelStrip.setCurrent(this.value.label);
    this.iconGrid.setCurrent(this.value.icon);

    this.ownRow.toggleClass('ns-hidden', !(this.value.titleColor && this.value.label));
  }

  private submit(): void {
    if (this.value.name !== null && this.value.name.trim() === '') return;
    this.decided = true;
    this.done({ ...this.value, name: this.value.name === null ? null : this.value.name.trim() });
    this.close();
  }
}
