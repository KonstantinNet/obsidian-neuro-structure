/**
 * Цветные метки.
 *
 * §10.2 закреплял цвет за зонами (`local/sync/shared/public`), но на практике
 * зона у всех узлов пространства одна, и точка справа превращалась в постоянный
 * шум, который ничего не сообщает. Метку человек ставит сам и только там, где
 * она ему нужна, — поэтому цветовой канал отдан ей. Зона осталась в модели и
 * показывается в подсказке; вернуть её точки можно настройкой.
 */

export interface LabelColor {
  name: string;
  title: string;
  /** CSS-переменная темы: метки должны выглядеть своими в любой теме. */
  token: string;
}

export const LABEL_COLORS: LabelColor[] = [
  { name: 'red', title: 'Красная', token: 'var(--color-red)' },
  { name: 'orange', title: 'Оранжевая', token: 'var(--color-orange)' },
  { name: 'yellow', title: 'Жёлтая', token: 'var(--color-yellow)' },
  { name: 'green', title: 'Зелёная', token: 'var(--color-green)' },
  { name: 'cyan', title: 'Бирюзовая', token: 'var(--color-cyan)' },
  { name: 'blue', title: 'Синяя', token: 'var(--color-blue)' },
  { name: 'purple', title: 'Фиолетовая', token: 'var(--color-purple)' },
  { name: 'pink', title: 'Розовая', token: 'var(--color-pink)' },
];

export function isLabelColor(value: unknown): value is string {
  return typeof value === 'string' && LABEL_COLORS.some((c) => c.name === value);
}

/** Нормализация из frontmatter: чужое значение метки не должно ломать дерево. */
export function readLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim().toLowerCase();
  return isLabelColor(value) ? value : undefined;
}

export function labelColor(name: string | undefined): LabelColor | null {
  if (!name) return null;
  return LABEL_COLORS.find((c) => c.name === name) ?? null;
}

export function labelTitle(name: string | undefined): string {
  return labelColor(name)?.title ?? 'Без метки';
}

/**
 * Цвет названия объекта — отдельная ось от метки.
 *
 * Метка — точка справа, цвет названия красит имя и иконку. Их разделили, потому
 * что это разные высказывания: «этот раздел помечен» и «этот раздел выглядит
 * так». Один и тот же набор из восьми цветов темы.
 */
export function readTitleColor(raw: unknown): string | undefined {
  return readLabel(raw);
}

/**
 * Какого цвета точка на строке.
 *
 * Если у объекта задан цвет названия, точка по умолчанию **следует за ним**:
 * два разных цвета на одной строке читаются как ошибка. Оставить точке
 * собственный цвет можно явно — `keepOwn`.
 */
export function effectiveLabel(
  label: string | undefined,
  titleColor: string | undefined,
  keepOwn: boolean,
): string | undefined {
  if (!label) return undefined;
  if (!titleColor || keepOwn) return label;
  return titleColor;
}
