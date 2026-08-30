/**
 * Панель импорта markdown.
 *
 * Вставили текст — сразу видно, во что он превратится: дерево показывается до
 * нажатия «Импортировать», а не после. Глубину резки можно менять, и превью
 * пересобирается на лету.
 */
import { Modal, Notice, setIcon, type App } from 'obsidian';
import { countNodes, previewLines, splitMarkdown, type ImportPlan } from '../model/import-md';

export interface ImportAnswer {
  plan: ImportPlan;
  rootTitle: string;
  maxLevel: number;
}

const LEVELS: { value: number; label: string; hint: string }[] = [
  { value: 0, label: 'Не резать', hint: 'один документ целиком' },
  { value: 1, label: 'До #', hint: 'по разделам верхнего уровня' },
  { value: 2, label: 'До ##', hint: 'обычный выбор' },
  { value: 3, label: 'До ###', hint: 'подробно' },
  { value: 6, label: 'До ######', hint: 'все заголовки' },
];

export class ImportModal extends Modal {
  private submitted = false;
  private text = '';
  private rootTitle = '';
  private maxLevel = 2;

  private previewEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private titleInput!: HTMLInputElement;
  private submitBtn!: HTMLButtonElement;

  constructor(
    app: App,
    private location: string,
    private resolve: (answer: ImportAnswer | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('ns-create');
    this.modalEl.addClass('ns-create-modal');

    contentEl.createEl('h3', { text: 'Импорт markdown' });
    contentEl.createDiv({ cls: 'ns-create-hint', text: this.location });

    const textRow = contentEl.createDiv({ cls: 'ns-create-row' });
    textRow.createEl('label', { cls: 'ns-create-label', text: 'Текст документа' });
    const area = textRow.createEl('textarea', {
      cls: 'ns-import-text',
      attr: { placeholder: 'Вставьте сюда markdown целиком…', rows: '8' },
    });
    area.addEventListener('input', () => {
      this.text = area.value;
      this.refresh();
    });
    // Вставка из буфера приходит отдельным событием — иначе превью отстаёт на шаг.
    area.addEventListener('paste', () => window.setTimeout(() => {
      this.text = area.value;
      this.refresh();
    }, 0));

    const levelRow = contentEl.createDiv({ cls: 'ns-create-row' });
    levelRow.createEl('label', { cls: 'ns-create-label', text: 'Разбивать по заголовкам' });
    const group = levelRow.createDiv({ cls: 'ns-create-segments' });
    const cells: { value: number; el: HTMLElement }[] = [];
    for (const option of LEVELS) {
      const cell = group.createDiv({ cls: 'ns-create-segment' });
      cell.tabIndex = 0;
      cell.createDiv({ cls: 'ns-create-segment-head', text: option.label });
      cell.createDiv({ cls: 'ns-create-segment-hint', text: option.hint });
      const choose = () => {
        this.maxLevel = option.value;
        for (const c of cells) c.el.toggleClass('ns-create-segment-active', c.value === this.maxLevel);
        this.refresh();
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
    for (const c of cells) c.el.toggleClass('ns-create-segment-active', c.value === this.maxLevel);

    const titleRow = contentEl.createDiv({ cls: 'ns-create-row' });
    titleRow.createEl('label', { cls: 'ns-create-label', text: 'Название корневого документа' });
    this.titleInput = titleRow.createEl('input', {
      cls: 'ns-prompt-input',
      attr: { type: 'text', placeholder: 'Возьмётся из первого заголовка' },
    });
    this.titleInput.addEventListener('input', () => {
      this.rootTitle = this.titleInput.value;
      this.refresh();
    });

    const previewRow = contentEl.createDiv({ cls: 'ns-create-row' });
    const head = previewRow.createDiv({ cls: 'ns-create-icons-head' });
    head.createEl('label', { cls: 'ns-create-label', text: 'Что получится' });
    this.summaryEl = head.createDiv({ cls: 'ns-create-preview' });
    this.previewEl = previewRow.createDiv({ cls: 'ns-import-preview' });

    const buttons = contentEl.createDiv({ cls: 'ns-create-buttons' });
    this.submitBtn = buttons.createEl('button', { cls: 'mod-cta', text: 'Импортировать' });
    this.submitBtn.onclick = () => this.submit();
    buttons.createEl('button', { text: 'Отмена' }).onclick = () => this.close();

    this.refresh();
    window.setTimeout(() => area.focus(), 0);
  }

  private plan(): ImportPlan {
    return splitMarkdown(this.text, { maxLevel: this.maxLevel });
  }

  private effectiveTitle(plan: ImportPlan): string {
    return plan.title ?? (this.rootTitle.trim() || 'Импортированный документ');
  }

  private refresh(): void {
    const plan = this.plan();
    const title = this.effectiveTitle(plan);
    const lines = previewLines(plan, title);

    this.previewEl.empty();
    for (const line of lines.slice(0, 200)) {
      const row = this.previewEl.createDiv({ cls: 'ns-import-line' });
      row.style.paddingLeft = `${line.depth * 16}px`;
      setIcon(row.createSpan({ cls: 'ns-icon-cell-glyph' }), line.depth === 0 ? 'file-text' : 'corner-down-right');
      row.createSpan({ cls: 'ns-import-line-title', text: line.title });
      row.createSpan({ cls: 'ns-import-line-size', text: line.size === 0 ? 'пусто' : `${line.size} симв.` });
    }
    if (lines.length > 200) {
      this.previewEl.createDiv({ cls: 'ns-import-line', text: `…ещё ${lines.length - 200}` });
    }

    const count = countNodes(plan);
    this.summaryEl.setText(
      this.text.trim() === ''
        ? 'вставьте текст'
        : count === 1
          ? 'один документ, без разбивки'
          : `узлов: ${count}`,
    );
    // Название спрашиваем, только если исходник его не дал.
    this.titleInput.parentElement?.toggleClass('ns-hidden', plan.title !== null);
    this.submitBtn.disabled = this.text.trim() === '';
  }

  private submit(): void {
    const plan = this.plan();
    if (this.text.trim() === '') return;
    const rootTitle = this.effectiveTitle(plan);
    if (rootTitle.trim() === '') {
      new Notice('Задайте название корневого документа', 4000);
      return;
    }
    this.submitted = true;
    this.close();
    this.resolve({ plan, rootTitle, maxLevel: this.maxLevel });
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.submitted) this.resolve(null);
  }
}

export function askImport(app: App, location: string): Promise<ImportAnswer | null> {
  return new Promise((resolve) => new ImportModal(app, location, resolve).open());
}
