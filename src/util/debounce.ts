/**
 * Очередь и дебаунс для guard'а.
 * §8.2: массовое перемещение папки порождает лавину событий; параллельная
 * обработка приведёт к гонкам за один и тот же индекс — поэтому строго
 * последовательное выполнение.
 */
export class SerialQueue {
  /** Хвост цепочки. Никогда не отклоняется: ошибка задачи гасится здесь. */
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  /** Сколько задач ещё не завершилось. */
  get size(): number {
    return this.pending;
  }

  /** Ставит задачу в конец очереди. Падение одной задачи не рвёт очередь. */
  run<T>(task: () => Promise<T> | T): Promise<T | undefined> {
    this.pending++;
    const result = this.tail.then(() => task());
    this.tail = result.then(
      () => {
        this.pending--;
      },
      (err) => {
        this.pending--;
        console.error('[neuro-structure] задача очереди упала:', err);
      },
    );
    return result.catch(() => undefined);
  }

  /** Дождаться, пока очередь опустеет: нужно тестам и команде «Пересобрать индекс». */
  async drain(): Promise<void> {
    // Задача может поставить в очередь следующую — крутим до устойчивого пустого состояния.
    let guard = 0;
    while (this.pending > 0 && guard++ < 1000) await this.tail;
    await this.tail;
  }
}

/** Простой дебаунс без зависимости от obsidian — нужен в юнит-тестах. */
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  wait: number,
): ((...args: A) => void) & { cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const wrapped = (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}
