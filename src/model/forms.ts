/**
 * Форма документа — третья, независимая ось модели.
 *
 * Их легко перепутать, поэтому зафиксируем явно:
 *
 *   • **Уровень** (§4.5) — где узел стоит в иерархии: книга, глава, тема.
 *     Вычисляется из глубины, пользователь его не выбирает.
 *   • **Kind** (§4.4) — что это за файл: `.md` или `.canvas`. Формат.
 *   • **Форма** (этот модуль) — что это за документ по смыслу: заметка,
 *     чек-лист, справка. Внутри одного уровня и одного формата.
 *
 * Раньше формы не было, и её роль пытался играть уровень: окно создания
 * называлось «Добавить книгу», хотя книга — это позиция, а не содержимое.
 * Форма закрывает эту дыру и заодно даёт осмысленную иконку по умолчанию
 * и заготовку содержимого.
 */
import type { NodeKind } from './types';

/**
 * Что вообще можно создать в дереве.
 *
 * `node` — тот же документ, но сразу с собственной папкой, готовой принимать
 * детей. Отдельным пунктом он появился потому, что «документ, который потом
 * сам станет папкой, когда в него что-нибудь положат» — правда про устройство,
 * а не про намерение: человек с самого начала знает, заводит он раздел или лист.
 */
export type CreateKind = 'document' | 'node' | 'canvas' | 'folder';

export type DocFormName = 'plain' | 'note' | 'checklist' | 'reference' | 'log';

export interface DocFormDef {
  name: DocFormName;
  label: string;
  /** Одна строка под подписью в окне создания. */
  hint: string;
  /**
   * Иконка по умолчанию. `undefined` у базовой формы — тогда работает
   * иконка уровня: «книга» информативнее обобщённого «документа».
   */
  icon?: string;
  /** Заготовка тела файла после frontmatter. */
  template(title: string, now: Date): string;
}

export const DOC_FORMS: DocFormDef[] = [
  {
    name: 'plain',
    label: 'Пустой',
    hint: 'без заготовки',
    // Ни иконки, ни шаблона: документ, который ничего про себя не заявляет.
    // Это умолчание — типизация должна быть выбором, а не повинностью.
    template: () => '',
  },
  {
    name: 'note',
    label: 'Заметка',
    hint: 'с заголовком',
    // Иконки нет намеренно: базовая форма наследует иконку уровня.
    template: (title) => `# ${title}\n`,
  },
  {
    name: 'checklist',
    label: 'Чек-лист',
    hint: 'список задач',
    icon: 'list-checks',
    template: (title) => `# ${title}\n\n- [ ] \n`,
  },
  {
    name: 'reference',
    label: 'Справка',
    hint: 'выжимка по теме',
    icon: 'book-marked',
    template: (title) => `# ${title}\n\n## Кратко\n\n## Подробно\n\n## Источники\n`,
  },
  {
    name: 'log',
    label: 'Журнал',
    hint: 'записи по датам',
    icon: 'calendar-days',
    template: (title, now) => `# ${title}\n\n## ${isoDate(now)}\n\n`,
  },
];

export const DEFAULT_FORM: DocFormName = 'plain';

function isoDate(now: Date): string {
  // Локальный день, а не UTC: вечером `toISOString` давал бы завтрашнюю дату.
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${mm}-${dd}`;
}

export function docForm(name: string | undefined): DocFormDef {
  return DOC_FORMS.find((f) => f.name === name) ?? DOC_FORMS[0];
}

export function isDocFormName(value: unknown): value is DocFormName {
  return typeof value === 'string' && DOC_FORMS.some((f) => f.name === value);
}

/**
 * Иконка формы. Для базовой заметки — `undefined`: пусть работает уровень.
 * Именно поэтому «Глава A» остаётся раскрытой книгой, а чек-лист внутри неё
 * получает свой значок.
 */
export function formIcon(form: DocFormName | undefined): string | undefined {
  return docForm(form).icon;
}

/** Иконка канваса не зависит от формы: канвас — отдельный формат (§7.1). */
export const CANVAS_ICON = 'layout-dashboard';
export const FOLDER_ICON = 'folder';
export const FOLDER_ICON_OPEN = 'folder-open';

/**
 * Иконка, которую в итоге видит пользователь.
 *
 * Порядок намеренный: явный выбор пользователя → иконка формы → иконка уровня.
 * Форма стоит выше уровня, потому что она конкретнее: чек-лист остаётся
 * чек-листом на любой глубине, а «книга» — это только про положение в дереве.
 */
export function effectiveIcon(args: {
  explicit?: string;
  kind: NodeKind;
  form?: DocFormName;
  levelIcon?: string;
}): string {
  if (args.explicit) return args.explicit;
  if (args.kind === 'canvas') return CANVAS_ICON;
  return formIcon(args.form) ?? args.levelIcon ?? 'file-text';
}

/** Тело нового документа по его форме. */
export function formTemplate(form: DocFormName | undefined, title: string, now = new Date()): string {
  return docForm(form).template(title, now);
}
