/**
 * Просмотр исходного кода прямо в Obsidian.
 *
 * Obsidian такие файлы не открывает вовсе, поэтому вью регистрируется на
 * расширения (`registerExtensions`). Он **только читает**: писать код из
 * заметочника никто не просит, а возможность случайно сохранить испорченный
 * файл проекта — риск, который брать незачем.
 *
 * Файлы лежат в папках-хранилищах (§4.3): узлами не являются, схеме не
 * подчиняются, guard на них не смотрит.
 */
import { Notice, TextFileView, setIcon, type WorkspaceLeaf } from 'obsidian';
import { labelFor, languageFor } from '../model/code-languages';
import { highlight } from './prism-languages';

export const VIEW_TYPE_CODE = 'neuro-structure-code';

/** Выше этого объёма подсветка стоит дороже, чем помогает. */
const HIGHLIGHT_LIMIT = 300_000;
/** Выше этого объёма файл не разворачиваем вовсе: браузер ляжет. */
const RENDER_LIMIT = 3_000_000;

export class CodeView extends TextFileView {
  private wrap = false;
  private bodyEl!: HTMLElement;
  private headEl!: HTMLElement;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_CODE;
  }

  getIcon(): string {
    return 'code';
  }

  getDisplayText(): string {
    return this.file?.basename ?? 'Код';
  }

  /**
   * TextFileView может попросить содержимое для сохранения. Отдаём ровно то,
   * что прочитали: вью не редактирует, и запись обязана быть тождественной.
   */
  getViewData(): string {
    return this.data;
  }

  setViewData(data: string, _clear: boolean): void {
    void _clear;
    this.data = data;
    this.render();
  }

  clear(): void {
    this.data = '';
    this.contentEl.empty();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('ns-code');
  }

  async onClose(): Promise<void> {
    this.contentEl.removeClass('ns-code');
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const extension = this.file?.extension ?? '';
    const language = languageFor(extension);
    const lines = this.data === '' ? 0 : this.data.split('\n').length;

    this.headEl = contentEl.createDiv({ cls: 'ns-code-head' });
    setIcon(this.headEl.createSpan({ cls: 'ns-code-icon' }), 'code');
    this.headEl.createSpan({ cls: 'ns-code-lang', text: labelFor(extension) });
    this.headEl.createSpan({
      cls: 'ns-code-meta',
      text: `${lines} стр. · ${formatSize(this.data.length)}`,
    });
    this.headEl.createSpan({ cls: 'ns-code-readonly', text: 'только чтение' });

    const actions = this.headEl.createDiv({ cls: 'ns-code-actions' });
    this.actionButton(actions, 'wrap-text', 'Переносить длинные строки', () => {
      this.wrap = !this.wrap;
      this.bodyEl.toggleClass('ns-code-wrap', this.wrap);
    });
    this.actionButton(actions, 'copy', 'Скопировать всё', () => {
      void navigator.clipboard
        .writeText(this.data)
        .then(() => new Notice('Скопировано', 2000))
        .catch(() => new Notice('Буфер обмена недоступен', 3000));
    });

    this.bodyEl = contentEl.createDiv({ cls: 'ns-code-body' });
    this.bodyEl.toggleClass('ns-code-wrap', this.wrap);

    if (this.data.length > RENDER_LIMIT) {
      this.bodyEl.createDiv({ cls: 'ns-code-notice' }).setText(
        `Файл слишком большой (${formatSize(this.data.length)}), чтобы показать целиком.`,
      );
      return;
    }

    const highlighted = this.data.length <= HIGHLIGHT_LIMIT && language?.prism
      ? highlight(this.data, language.prism)
      : null;
    if (this.data.length > HIGHLIGHT_LIMIT && language?.prism) {
      this.bodyEl.createDiv({ cls: 'ns-code-notice' }).setText(
        'Файл большой — показан без подсветки.',
      );
    }

    const gutter = this.bodyEl.createDiv({ cls: 'ns-code-gutter' });
    for (let i = 1; i <= Math.max(lines, 1); i++) gutter.createDiv({ text: String(i) });

    const pre = this.bodyEl.createEl('pre', { cls: 'ns-code-pre' });
    const code = pre.createEl('code');
    if (highlighted !== null) {
      // Разметку строит Prism из текста файла: сторонних источников здесь нет.
      // eslint-disable-next-line no-unsanitized/property -- вывод Prism.highlight: текст уже экранирован
    code.innerHTML = highlighted;
    } else {
      code.setText(this.data);
    }
  }

  private actionButton(parent: HTMLElement, icon: string, title: string, onClick: () => void): void {
    const button = parent.createEl('button', { cls: 'ns-code-btn', attr: { 'aria-label': title, title } });
    setIcon(button, icon);
    button.onclick = onClick;
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}
