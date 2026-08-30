/**
 * Порядок строк в дереве.
 *
 * По умолчанию действует ручной порядок (`ns-order` и числовые префиксы) — он
 * и есть смысл иерархии: главы идут так, как их выстроил человек. Остальные
 * режимы — временный взгляд на ту же структуру, как вкладка сортировки
 * в файловом менеджере; на файлы они не влияют.
 */

export type SortMode =
  | 'manual'
  | 'name-asc'
  | 'name-desc'
  | 'mtime-desc'
  | 'mtime-asc'
  | 'ctime-desc'
  | 'ctime-asc';

export const DEFAULT_SORT: SortMode = 'manual';

export const SORT_OPTIONS: { mode: SortMode; label: string; icon: string }[] = [
  { mode: 'manual', label: 'Ручной порядок', icon: 'list-ordered' },
  { mode: 'name-asc', label: 'Название: А → Я', icon: 'arrow-down-a-z' },
  { mode: 'name-desc', label: 'Название: Я → А', icon: 'arrow-up-a-z' },
  { mode: 'mtime-desc', label: 'Изменён: новые сверху', icon: 'clock' },
  { mode: 'mtime-asc', label: 'Изменён: старые сверху', icon: 'clock' },
  { mode: 'ctime-desc', label: 'Создан: новые сверху', icon: 'calendar-plus' },
  { mode: 'ctime-asc', label: 'Создан: старые сверху', icon: 'calendar-plus' },
];

/**
 * Ключ корневого уровня в карте переопределений: у корня vault пути нет,
 * а сортировку задавать ему надо.
 */
export const ROOT_SCOPE = '';

export function sortLabel(mode: SortMode): string {
  return SORT_OPTIONS.find((o) => o.mode === mode)?.label ?? SORT_OPTIONS[0].label;
}

export function isSortMode(value: unknown): value is SortMode {
  return typeof value === 'string' && SORT_OPTIONS.some((o) => o.mode === value);
}

/** Минимум, который нужен сортировке от строки дерева. */
export interface Sortable {
  /** Заголовок для сортировки по имени. */
  title: string;
  /** Ручной порядок; у файлов и папок его нет. */
  order?: number;
  mtime?: number;
  ctime?: number;
}

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

/**
 * Сортировка. Стабильная и всегда с добором по имени: при равных датах
 * произвольная перестановка соседей на каждой перерисовке раздражала бы больше,
 * чем неверный порядок.
 *
 * Важное: список всегда **один**. Раньше узлы, папки и файлы сортировались
 * тремя отдельными кучами, и при сортировке по дате новая папка оказывалась
 * не сверху, а в середине — там, где кончались папки.
 */
export function sortItems<T extends Sortable>(items: T[], mode: SortMode): T[] {
  const byName = (a: T, b: T) => collator.compare(a.title, b.title);
  const copy = [...items];

  switch (mode) {
    case 'name-asc':
      return copy.sort(byName);
    case 'name-desc':
      return copy.sort((a, b) => byName(b, a));
    case 'mtime-desc':
      return copy.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || byName(a, b));
    case 'mtime-asc':
      return copy.sort((a, b) => (a.mtime ?? 0) - (b.mtime ?? 0) || byName(a, b));
    case 'ctime-desc':
      return copy.sort((a, b) => (b.ctime ?? 0) - (a.ctime ?? 0) || byName(a, b));
    case 'ctime-asc':
      return copy.sort((a, b) => (a.ctime ?? 0) - (b.ctime ?? 0) || byName(a, b));
    case 'manual':
    default:
      /*
       * Ручной порядок есть только у узлов, поэтому здесь куча всё же две:
       * сперва узлы в своём порядке, следом всё остальное по алфавиту.
       * Смешивать их было бы произволом — у папки нет «места в главе».
       */
      return copy.sort((a, b) => {
        const ao = a.order ?? Number.MAX_SAFE_INTEGER;
        const bo = b.order ?? Number.MAX_SAFE_INTEGER;
        return ao - bo || byName(a, b);
      });
  }
}
