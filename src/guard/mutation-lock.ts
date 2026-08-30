/**
 * §8.1 — подавление собственных событий.
 *
 * Все наши записи порождают vault-события, которые прилетят обратно в guard.
 * Без подавления получим бесконечный цикл.
 */
export class MutationLock {
  private depth = 0;

  get suppressed(): boolean {
    return this.depth > 0;
  }

  async withSuppressed<T>(fn: () => Promise<T> | T): Promise<T> {
    this.depth++;
    try {
      return await fn();
    } finally {
      // Не косметика: vault-события Obsidian доставляются асинхронно, и снятие
      // флага синхронно в finally пропустит их в guard.
      queueMicrotask(() => {
        this.depth--;
      });
    }
  }
}
