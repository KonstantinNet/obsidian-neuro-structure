/** §7 — чистая логика порядка: нумерация, перестановка, префиксы имён. */
import { describe, expect, it } from 'vitest';
import { ORDER_STEP, nextOrder, renumber, reorderList, withNumberPrefix } from '../src/ops/reorder';
import { childFileName } from '../src/ops/create';
import type { HNode } from '../src/model/types';

function sibling(uid: string, order: number): HNode {
  return { uid, order } as HNode;
}

describe('nextOrder', () => {
  it('первый ребёнок получает шаг', () => {
    expect(nextOrder([])).toBe(ORDER_STEP);
  });

  it('следующий идёт за максимальным', () => {
    expect(nextOrder([sibling('a', 10), sibling('b', 30)])).toBe(40);
  });

  it('соседи без порядка не сдвигают счётчик в бесконечность', () => {
    expect(nextOrder([sibling('a', 10), sibling('b', Number.MAX_SAFE_INTEGER)])).toBe(20);
  });
});

describe('renumber', () => {
  it('раскладывает 10, 20, 30 — вставка между соседями не требует переименований', () => {
    expect([...renumber(['a', 'b', 'c']).entries()]).toEqual([
      ['a', 10],
      ['b', 20],
      ['c', 30],
    ]);
  });
});

describe('reorderList', () => {
  it('двигает вверх и вниз', () => {
    expect(reorderList(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(reorderList(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
  });

  it('на краях список не меняется', () => {
    expect(reorderList(['a', 'b'], 'a', -1)).toEqual(['a', 'b']);
    expect(reorderList(['a', 'b'], 'b', 1)).toEqual(['a', 'b']);
  });

  it('неизвестный uid игнорируется', () => {
    expect(reorderList(['a'], 'нет', 1)).toEqual(['a']);
  });
});

describe('withNumberPrefix', () => {
  it('ставит и заменяет префикс', () => {
    expect(withNumberPrefix('Глава A', 20, true)).toBe('20 Глава A');
    expect(withNumberPrefix('01 Глава A', 20, true)).toBe('20 Глава A');
  });

  it('снимает префикс, когда настройка выключена', () => {
    expect(withNumberPrefix('01 Глава A', 20, false)).toBe('Глава A');
  });
});

describe('childFileName', () => {
  it('санирует имя и ставит префикс', () => {
    expect(childFileName('Сети: часть 1', 10, true)).toBe('10 Сети часть 1');
    expect(childFileName('Сети', 10, false)).toBe('Сети');
  });
});
