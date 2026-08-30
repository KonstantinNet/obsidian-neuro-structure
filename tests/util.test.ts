import { UndoStack } from '../src/util/undo';
import { plural } from '../src/util/paths';
import { describe, expect, it, vi } from 'vitest';
import { isUlid, ulid } from '../src/util/ulid';
import { SerialQueue, debounce } from '../src/util/debounce';
import { MutationLock } from '../src/guard/mutation-lock';

describe('ulid', () => {
  it('26 символов Crockford base32', () => {
    const id = ulid();
    expect(id).toHaveLength(26);
    expect(isUlid(id)).toBe(true);
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('лексикографически сортируется по времени', () => {
    const early = ulid(1_600_000_000_000);
    const late = ulid(1_700_000_000_000);
    expect(early < late).toBe(true);
  });

  it('монотонен внутри одной миллисекунды', () => {
    const now = 1_700_000_000_000;
    const ids = Array.from({ length: 50 }, () => ulid(now));
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
    expect(new Set(ids).size).toBe(50);
  });

  it('isUlid отвергает мусор', () => {
    expect(isUlid('')).toBe(false);
    expect(isUlid('короткий')).toBe(false);
    expect(isUlid('IIIIIIIIIIIIIIIIIIIIIIIIII')).toBe(false); // I не входит в алфавит
    expect(isUlid(42)).toBe(false);
  });
});

describe('SerialQueue — §8.2', () => {
  it('выполняет задачи строго последовательно', async () => {
    const queue = new SerialQueue();
    const log: string[] = [];
    const task = (name: string, ms: number) => async () => {
      log.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`${name}:end`);
    };
    void queue.run(task('a', 20));
    void queue.run(task('b', 1));
    void queue.run(task('c', 1));
    await queue.drain();
    expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
  });

  it('падение одной задачи не рвёт очередь', async () => {
    const queue = new SerialQueue();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log: string[] = [];
    void queue.run(() => {
      throw new Error('бум');
    });
    void queue.run(() => {
      log.push('после');
    });
    await queue.drain();
    expect(log).toEqual(['после']);
    spy.mockRestore();
  });

  it('возвращает результат задачи', async () => {
    const queue = new SerialQueue();
    await expect(queue.run(() => 42)).resolves.toBe(42);
  });
});

describe('debounce', () => {
  it('склеивает подряд идущие вызовы', async () => {
    const calls: number[] = [];
    const fn = debounce((n: number) => calls.push(n), 10);
    fn(1);
    fn(2);
    fn(3);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([3]);
  });

  it('cancel отменяет отложенный вызов', async () => {
    const calls: number[] = [];
    const fn = debounce((n: number) => calls.push(n), 10);
    fn(1);
    fn.cancel();
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
  });
});

describe('MutationLock — §8.1', () => {
  it('подавляет во время операции', async () => {
    const lock = new MutationLock();
    expect(lock.suppressed).toBe(false);
    await lock.withSuppressed(async () => {
      expect(lock.suppressed).toBe(true);
    });
  });

  it('не снимает флаг синхронно в finally: события приходят позже', async () => {
    const lock = new MutationLock();
    // Операция завершилась, но управление к нам ещё не вернулось —
    // именно в этом окне Obsidian доставляет vault-события.
    const pending = lock.withSuppressed(() => 'записали');
    expect(lock.suppressed).toBe(true);
    await pending;
    await new Promise((r) => setTimeout(r, 0));
    expect(lock.suppressed).toBe(false);
  });

  it('вложенные подавления считаются по глубине', async () => {
    const lock = new MutationLock();
    await lock.withSuppressed(async () => {
      await lock.withSuppressed(async () => undefined);
      await Promise.resolve();
      expect(lock.suppressed).toBe(true); // внешний ещё держит
    });
  });

  it('снимает подавление даже когда операция упала', async () => {
    const lock = new MutationLock();
    await expect(
      lock.withSuppressed(async () => {
        throw new Error('бум');
      }),
    ).rejects.toThrow('бум');
    await new Promise((r) => setTimeout(r, 0));
    expect(lock.suppressed).toBe(false);
  });

  it('возвращает результат операции', async () => {
    const lock = new MutationLock();
    await expect(lock.withSuppressed(() => 'готово')).resolves.toBe('готово');
  });
});

describe('plural', () => {
  it('склоняет по-русски', () => {
    expect(plural(1, 'объект', 'объекта', 'объектов')).toBe('объект');
    expect(plural(2, 'объект', 'объекта', 'объектов')).toBe('объекта');
    expect(plural(5, 'объект', 'объекта', 'объектов')).toBe('объектов');
    expect(plural(11, 'объект', 'объекта', 'объектов')).toBe('объектов');
    expect(plural(21, 'объект', 'объекта', 'объектов')).toBe('объект');
    expect(plural(112, 'объект', 'объекта', 'объектов')).toBe('объектов');
  });
});

/**
 * Стек отмены. Obsidian отменяет правки текста, но не файловые операции —
 * промахнулся папкой и возвращай руками. Здесь каждая операция кладёт рядом
 * обратное действие.
 */
describe('UndoStack', () => {
  it('отменяет в обратном порядке', async () => {
    const done: string[] = [];
    const stack = new UndoStack();
    stack.push('первое', async () => void done.push('первое'));
    stack.push('второе', async () => void done.push('второе'));

    expect(await stack.undo()).toBe('второе');
    expect(await stack.undo()).toBe('первое');
    expect(done).toEqual(['второе', 'первое']);
  });

  it('пустой стек отменять нечего', async () => {
    expect(await new UndoStack().undo()).toBeNull();
  });

  it('глубина ограничена — старое вытесняется', () => {
    const stack = new UndoStack(2);
    stack.push('a', async () => undefined);
    stack.push('b', async () => undefined);
    stack.push('c', async () => undefined);
    expect(stack.size).toBe(2);
    expect(stack.peek()?.label).toBe('c');
  });

  it('упавшая отмена обратно в стек не возвращается', async () => {
    const stack = new UndoStack();
    stack.push('битое', async () => {
      throw new Error('нет файла');
    });
    await expect(stack.undo()).rejects.toThrow('нет файла');
    expect(stack.size).toBe(0);
  });
});
