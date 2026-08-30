/**
 * Выбор иконки узла.
 *
 * Схема (§4.5) даёт иконку уровня — разумное умолчание. Но два узла одного
 * уровня вполне могут заслуживать разных значков: «Книга» и «Справочник»
 * стоят рядом и читаются по-разному. Поэтому уровень задаёт умолчание,
 * а пользователь его перекрывает.
 */
import { Modal, getIconIds, setIcon, type App } from 'obsidian';
import { docForm, type CreateKind, type DocFormName } from '../model/forms';

/**
 * Часто нужные иконки — показываются сразу, без поиска.
 * Полный список lucide доступен через строку поиска.
 */
export const CURATED_ICONS: string[] = [
  'book', 'book-open', 'book-marked', 'library', 'notebook', 'notebook-pen',
  'file-text', 'file', 'files', 'scroll', 'clipboard-list', 'quote',
  'list-checks', 'list-todo', 'square-check', 'calendar-days', 'notebook-tabs', 'text',
  'folder', 'folder-open', 'archive', 'package', 'box', 'layers',
  'layout-dashboard', 'list-tree', 'workflow', 'git-branch', 'network', 'share-2',
  'graduation-cap', 'brain', 'lightbulb', 'sparkles', 'puzzle', 'target',
  'flask-conical', 'microscope', 'atom', 'calculator', 'ruler', 'compass',
  'code', 'terminal', 'database', 'server', 'cpu', 'binary',
  'globe', 'map', 'flag', 'milestone', 'route', 'landmark',
  'briefcase', 'building', 'home', 'users', 'user', 'handshake',
  'calendar', 'clock', 'timer', 'history', 'bell', 'hourglass',
  'star', 'heart', 'bookmark', 'tag', 'hash', 'gem',
  'image', 'camera', 'film', 'music', 'palette', 'pen-tool',
  'wrench', 'settings', 'sliders-horizontal', 'shield', 'lock', 'key',
  'zap', 'rocket', 'trophy', 'coffee', 'leaf', 'mountain',
];

export type IconChoice = string | null;

/**
 * Модалка выбора. Резолвится в id иконки, в `null` (вернуть иконку уровня)
 * либо в `undefined`, если пользователь закрыл окно.
 */
export class IconPickerModal extends Modal {
  private picked = false;
  private query = '';
  private gridEl!: HTMLElement;
  private countEl!: HTMLElement;

  constructor(
    app: App,
    private current: string | undefined,
    private defaultIcon: string,
    /** Родительный падеж: «уровня „Глава“» либо «канваса» — подставляется в «По умолчанию для …». */
    private defaultLabel: string,
    private resolve: (icon: IconChoice | undefined) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('ns-icon-picker');
    contentEl.createEl('h3', { text: 'Иконка узла' });

    const search = contentEl.createEl('input', {
      cls: 'ns-icon-search',
      attr: { type: 'text', placeholder: 'Поиск: book, code, brain…' },
    });
    search.addEventListener('input', () => {
      this.query = search.value.trim().toLowerCase();
      this.renderGrid();
    });

    // Возврат к умолчанию — отдельной строкой, а не иконкой в сетке:
    // это не «ещё один значок», а снятие переопределения.
    const reset = contentEl.createDiv({ cls: 'ns-icon-reset' });
    reset.tabIndex = 0;
    const resetIcon = reset.createSpan({ cls: 'ns-icon-cell-glyph' });
    setIcon(resetIcon, this.defaultIcon);
    reset.createSpan({ text: `По умолчанию для ${this.defaultLabel}` });
    if (this.current === undefined) reset.addClass('ns-icon-cell-current');
    const doReset = () => this.finish(null);
    reset.onclick = doReset;
    reset.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        doReset();
      }
    };

    this.countEl = contentEl.createDiv({ cls: 'ns-icon-count' });
    this.gridEl = contentEl.createDiv({ cls: 'ns-icon-grid' });
    this.renderGrid();

    window.setTimeout(() => search.focus(), 0);
  }

  private candidates(): string[] {
    if (this.query === '') return CURATED_ICONS;
    // Полный список lucide — только когда пользователь начал искать:
    // рисовать полторы тысячи значков сразу незачем.
    return allIconIds()
      .filter((id) => id.includes(this.query))
      .slice(0, 300);
  }

  private renderGrid(): void {
    const icons = this.candidates();
    this.gridEl.empty();
    this.countEl.setText(
      this.query === ''
        ? 'Часто используемые. Начните печатать, чтобы искать среди всех.'
        : icons.length === 0
          ? 'Ничего не найдено'
          : `Найдено: ${icons.length}${icons.length === 300 ? '+' : ''}`,
    );

    for (const id of icons) {
      const cell = this.gridEl.createDiv({ cls: 'ns-icon-cell', attr: { title: id } });
      cell.tabIndex = 0;
      const glyph = cell.createSpan({ cls: 'ns-icon-cell-glyph' });
      setIcon(glyph, id);
      if (id === this.current) cell.addClass('ns-icon-cell-current');
      const choose = () => this.finish(id);
      cell.onclick = choose;
      cell.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          choose();
        }
      };
    }
  }

  private finish(icon: IconChoice): void {
    this.picked = true;
    this.close();
    this.resolve(icon);
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.picked) this.resolve(undefined);
  }
}

/** Все доступные id без префикса `lucide-`; при отсутствии API — курированный список. */
export function allIconIds(): string[] {
  try {
    const ids = getIconIds();
    if (Array.isArray(ids) && ids.length > 0) {
      return [...new Set(ids.map((id) => id.replace(/^lucide-/, '')))].sort();
    }
  } catch {
    // getIconIds появился не во всех версиях — молча падаем на курированный список
  }
  return CURATED_ICONS;
}

export function pickIcon(
  app: App,
  current: string | undefined,
  defaultIcon: string,
  defaultLabel: string,
): Promise<IconChoice | undefined> {
  return new Promise((resolve) => new IconPickerModal(app, current, defaultIcon, defaultLabel, resolve).open());
}

/**
 * Подпись умолчания — общая для окна выбора и превью.
 * Про уровень схемы намеренно не говорим: пользователь его не выбирает,
 * и для него это не объяснение, а шум.
 */
export function defaultIconLabel(args: { what: CreateKind; form?: DocFormName }): string {
  if (args.what === 'folder') return 'папки';
  if (args.what === 'canvas') return 'канваса';
  const form = docForm(args.form);
  return form.icon ? `типа «${form.label}»` : 'документа';
}
