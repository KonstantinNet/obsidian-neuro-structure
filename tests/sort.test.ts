/** Порядок строк в дереве: ручной по умолчанию, остальное — временный взгляд. */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SORT,
  ROOT_SCOPE,
  SORT_OPTIONS,
  isSortMode,
  sortItems,
  sortLabel,
  type Sortable,
} from '../src/model/sort';

const items: Sortable[] = [
  { title: 'Бета', order: 20, mtime: 300, ctime: 100 },
  { title: 'Альфа', order: 30, mtime: 100, ctime: 300 },
  { title: 'Гамма', order: 10, mtime: 200, ctime: 200 },
];
const names = (mode: Parameters<typeof sortItems>[1]) => sortItems(items, mode).map((i) => i.title);

describe('sortItems', () => {
  it('ручной порядок — умолчание и главный режим', () => {
    expect(DEFAULT_SORT).toBe('manual');
    expect(names('manual')).toEqual(['Гамма', 'Бета', 'Альфа']);
  });

  it('по названию в обе стороны, с учётом русского алфавита', () => {
    expect(names('name-asc')).toEqual(['Альфа', 'Бета', 'Гамма']);
    expect(names('name-desc')).toEqual(['Гамма', 'Бета', 'Альфа']);
  });

  it('по изменению и по созданию — это разные даты', () => {
    expect(names('mtime-desc')).toEqual(['Бета', 'Гамма', 'Альфа']);
    expect(names('mtime-asc')).toEqual(['Альфа', 'Гамма', 'Бета']);
    expect(names('ctime-desc')).toEqual(['Альфа', 'Гамма', 'Бета']);
    expect(names('ctime-asc')).toEqual(['Бета', 'Гамма', 'Альфа']);
  });

  it('исходный массив не мутируется', () => {
    const before = items.map((i) => i.title);
    sortItems(items, 'name-asc');
    expect(items.map((i) => i.title)).toEqual(before);
  });

  it('при равных датах добираем по имени — порядок не пляшет между перерисовками', () => {
    const same: Sortable[] = [
      { title: 'Вторая', mtime: 5 },
      { title: 'Первая', mtime: 5 },
      { title: 'Третья', mtime: 5 },
    ];
    expect(sortItems(same, 'mtime-desc').map((i) => i.title)).toEqual(['Вторая', 'Первая', 'Третья'].sort((a, b) => a.localeCompare(b, 'ru')));
  });

  it('элементы без даты и без порядка не ломают сортировку', () => {
    const mixed: Sortable[] = [{ title: 'Б' }, { title: 'А', mtime: 10 }];
    expect(sortItems(mixed, 'mtime-desc').map((i) => i.title)).toEqual(['А', 'Б']);
    expect(sortItems(mixed, 'manual').map((i) => i.title)).toEqual(['А', 'Б']);
  });

  it('числа в названиях сортируются по-человечески', () => {
    const numbered: Sortable[] = [{ title: 'Глава 10' }, { title: 'Глава 2' }];
    expect(sortItems(numbered, 'name-asc').map((i) => i.title)).toEqual(['Глава 2', 'Глава 10']);
  });
});

describe('каталог режимов', () => {
  it('подписи и иконки заполнены, дублей нет', () => {
    expect(new Set(SORT_OPTIONS.map((o) => o.mode)).size).toBe(SORT_OPTIONS.length);
    expect(SORT_OPTIONS.every((o) => o.label !== '' && o.icon !== '')).toBe(true);
  });

  it('isSortMode отсекает мусор из настроек', () => {
    expect(isSortMode('name-asc')).toBe(true);
    expect(isSortMode('выдуманный')).toBe(false);
    expect(isSortMode(undefined)).toBe(false);
  });

  it('неизвестный режим показывается как ручной', () => {
    expect(sortLabel('чушь' as never)).toBe('Ручной порядок');
  });
});

describe('один список, а не три кучи', () => {
  // Раньше узлы, папки и файлы сортировались по отдельности, и при сортировке
  // по дате новая папка попадала не наверх, а в середину — туда, где кончались
  // папки. Проверяем, что смешанный список сортируется как единое целое.
  const mixed: Sortable[] = [
    { title: 'узел', order: 10, ctime: 100 },
    { title: 'папка', ctime: 300 },
    { title: 'файл.md', ctime: 200 },
  ];

  it('по дате создания папка встаёт по своей дате, а не после узлов', () => {
    expect(sortItems(mixed, 'ctime-desc').map((i) => i.title)).toEqual(['папка', 'файл.md', 'узел']);
  });

  it('по имени всё вперемешку, без разделения на группы', () => {
    expect(sortItems(mixed, 'name-asc').map((i) => i.title)).toEqual(['папка', 'узел', 'файл.md']);
  });

  it('в ручном режиме узлы идут первыми: у папки нет «места в главе»', () => {
    expect(sortItems(mixed, 'manual').map((i) => i.title)).toEqual(['узел', 'папка', 'файл.md']);
  });
});

describe('сортировка — свойство уровня', () => {
  // Повторяет controller.sortFor: у папки свой порядок, иначе общий по умолчанию.
  const sortFor = (own: string | undefined, fallback: string) =>
    isSortMode(own) ? own : fallback;

  it('своя сортировка папки перебивает общую', () => {
    expect(sortFor('name-asc', 'manual')).toBe('name-asc');
  });

  it('без своей берётся общая — и только она', () => {
    expect(sortFor(undefined, 'mtime-desc')).toBe('mtime-desc');
  });

  it('мусор в sidecar не ломает порядок', () => {
    expect(sortFor('вверх-ногами', 'manual')).toBe('manual');
  });

  it('корень адресуется пустым ключом', () => {
    expect(ROOT_SCOPE).toBe('');
  });
});
