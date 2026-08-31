/**
 * Общие элементы окон создания и свойств: ряд из восьми цветов темы
 * («без цвета» + метки) и сетка быстрых иконок.
 *
 * Раньше оба окна держали по собственной копии этих рядов, и любая правка
 * (новая грамматика клавиш, новый цвет) делалась дважды — с расхождениями.
 */
import { setIcon } from 'obsidian';
import { LABEL_COLORS, labelTitle } from '../model/labels';

/**
 * Быстрый ряд иконок под полем имени. Подобран нарочно разнородным, по одной
 * штуке из каждой смысловой группы: если взять первые двенадцать из общего
 * каталога, весь ряд окажется вариациями документа, и смысл быстрого выбора
 * пропадёт.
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

/** Клик и клавиатура (Enter/Space) — одинаково для всех ячеек-кнопок окон. */
export function pressable(el: HTMLElement, choose: () => void): void {
  el.tabIndex = 0;
  el.onclick = choose;
  el.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      choose();
    }
  };
}

export interface ColorStripHandle {
  /** Подсветить текущий выбор и обновить подпись рядом с заголовком. */
  setCurrent(name: string | undefined): void;
}

/**
 * Один ряд из восьми цветов темы плюс «без цвета».
 * `onPick` получает имя цвета (undefined = снять); подсветку текущего выбора
 * вызывающий делает через `setCurrent` — обычно из своего `refresh()`.
 */
export function colorStrip(
  parent: HTMLElement,
  label: string,
  initial: string | undefined,
  onPick: (name: string | undefined) => void,
): ColorStripHandle {
  const head = parent.createDiv({ cls: 'ns-create-icons-head' });
  head.createEl('label', { cls: 'ns-create-label', text: label });
  const nameEl = head.createDiv({ cls: 'ns-create-preview', text: labelTitle(initial) });

  const strip = parent.createDiv({ cls: 'ns-label-strip' });
  const none = strip.createDiv({ cls: 'ns-label-dot ns-label-none', attr: { title: 'Без цвета' } });
  setIcon(none, 'ban');
  const cells: { name: string | undefined; el: HTMLElement }[] = [{ name: undefined, el: none }];

  for (const color of LABEL_COLORS) {
    const dot = strip.createDiv({ cls: 'ns-label-dot', attr: { title: color.title } });
    dot.style.setProperty('--ns-label', color.token);
    cells.push({ name: color.name, el: dot });
  }

  const setCurrent = (name: string | undefined): void => {
    for (const cell of cells) cell.el.toggleClass('ns-label-dot-current', cell.name === name);
    nameEl.setText(labelTitle(name));
  };

  for (const cell of cells) pressable(cell.el, () => onPick(cell.name));
  setCurrent(initial);
  return { setCurrent };
}

export interface IconGridHandle {
  setCurrent(id: string | undefined): void;
}

/**
 * Сетка быстрых иконок. `onToggle` получает id нажатой ячейки; повторный клик
 * по текущей вызывающий трактует как «снять выбор».
 */
export function quickIconGrid(parent: HTMLElement, onToggle: (id: string) => void): IconGridHandle {
  const grid = parent.createDiv({ cls: 'ns-icon-grid ns-icon-grid-compact' });
  const cells: { id: string; el: HTMLElement }[] = [];
  for (const id of QUICK_ICONS) {
    const cell = grid.createDiv({ cls: 'ns-icon-cell', attr: { title: id } });
    setIcon(cell.createSpan({ cls: 'ns-icon-cell-glyph' }), id);
    pressable(cell, () => onToggle(id));
    cells.push({ id, el: cell });
  }
  return {
    setCurrent(id: string | undefined): void {
      for (const cell of cells) cell.el.toggleClass('ns-icon-cell-current', cell.id === id);
    },
  };
}
