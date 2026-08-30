/**
 * Поиск и фильтры по дереву.
 *
 * Иерархия отвечает на вопрос «где это лежит». Теги и даты — на вопрос
 * «что похожего есть», не считаясь с положением в дереве. Это разные способы
 * смотреть на одну базу, и второй не должен ломать первый: результат
 * показывается тем же деревом, с сохранёнными предками, а не плоским списком.
 */

export interface TreeQuery {
  /** Текст поиска. Пусто — по тексту не фильтруем. */
  text: string;
  /** Строгое вхождение: искать фразу целиком, а не слова вразнобой. */
  strict: boolean;
  /** Теги; узел проходит, если несёт хотя бы один (ИЛИ). */
  tags: string[];
  /** Показывать изменённое не раньше этой отметки времени. */
  since: number | null;
  /** …и не позже этой. Вместе дают произвольный диапазон «от и до». */
  until: number | null;
}

export type MatchKind = 'title' | 'description' | 'tag' | 'content';

export const MATCH_LABELS: Record<MatchKind, string> = {
  title: 'в названии',
  description: 'в описании',
  tag: 'по тегу',
  content: 'в тексте',
};

export function emptyQuery(): TreeQuery {
  return { text: '', strict: false, tags: [], since: null, until: null };
}

export function isActive(query: TreeQuery): boolean {
  return (
    query.text.trim() !== '' || query.tags.length > 0 || query.since !== null || query.until !== null
  );
}

/**
 * Строгий режим — фраза целиком; свободный — все слова в любом порядке.
 * Регистр не учитывается в обоих: «строгое» здесь про порядок слов,
 * а не про раскладку, и требовать совпадения регистра было бы неожиданно.
 */
export function matchText(haystack: string, needle: string, strict: boolean): boolean {
  const text = haystack.toLocaleLowerCase();
  const query = needle.trim().toLocaleLowerCase();
  if (query === '') return true;
  if (strict) return text.includes(query);
  return query
    .split(/\s+/)
    .filter((w) => w !== '')
    .every((word) => text.includes(word));
}

export interface Candidate {
  title: string;
  description?: string;
  tags: string[];
  /** Время последнего изменения файла. */
  mtime: number;
  /** Нашёлся ли текст внутри файла — считается асинхронно и приходит готовым. */
  contentHit?: boolean;
}

/**
 * Проверка одного узла. Возвращает, *где* нашлось, — эту метку дерево
 * показывает рядом со строкой: иначе непонятно, почему узел в выдаче.
 * `null` — узел под запрос не подходит.
 */
export function matchNode(candidate: Candidate, query: TreeQuery): MatchKind | null {
  if (query.since !== null && candidate.mtime < query.since) return null;
  if (query.until !== null && candidate.mtime > query.until) return null;

  if (query.tags.length > 0) {
    const own = candidate.tags.map((t) => normalizeTag(t));
    const wanted = query.tags.map((t) => normalizeTag(t));
    if (!wanted.some((t) => own.includes(t))) return null;
  }

  const text = query.text.trim();
  if (text === '') return query.tags.length > 0 ? 'tag' : 'title';

  if (matchText(candidate.title, text, query.strict)) return 'title';
  if (candidate.description && matchText(candidate.description, text, query.strict)) return 'description';
  if (candidate.tags.some((tag) => matchText(tag, text, query.strict))) return 'tag';
  if (candidate.contentHit) return 'content';
  return null;
}

export function normalizeTag(tag: string): string {
  return tag.replace(/^#/, '').trim().toLocaleLowerCase();
}

/** Готовые диапазоны для панели фильтров. */
export const DATE_RANGES: { label: string; days: number | null }[] = [
  { label: 'За всё время', days: null },
  { label: 'Неделя', days: 7 },
  { label: 'Месяц', days: 30 },
  { label: 'Квартал', days: 90 },
  { label: 'Год', days: 365 },
];

export function sinceFromDays(days: number | null, now = Date.now()): number | null {
  return days === null ? null : now - days * 24 * 60 * 60 * 1000;
}

/** Начало дня по строке `YYYY-MM-DD` из поля даты. Пусто ⇒ границы нет. */
export function dayStart(value: string): number | null {
  const parsed = Date.parse(`${value}T00:00:00`);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Конец дня: верхняя граница включает сам день целиком.
 * Иначе «до 5 марта» отсекало бы всё, что изменено пятого числа.
 */
export function dayEnd(value: string): number | null {
  const parsed = Date.parse(`${value}T23:59:59.999`);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Обратно в `YYYY-MM-DD` для поля ввода. */
export function toDateInput(stamp: number | null): string {
  if (stamp === null) return '';
  const d = new Date(stamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
