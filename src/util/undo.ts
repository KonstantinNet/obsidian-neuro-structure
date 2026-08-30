/**
 * Стек отмены файловых операций.
 *
 * Obsidian отменяет правки текста, но не перемещение, переименование и
 * удаление файлов: промахнулся папкой — и возвращать руками. Здесь каждая
 * операция кладёт рядом обратное действие, как в IDE.
 *
 * Ни `App`, ни диска: стек хранит только замыкания, поданные вызывающей
 * стороной, — поэтому он проверяется тестами и не зависит от Obsidian.
 */
export interface UndoEntry {
  /** Что показать человеку: «Удалено: 3 объекта». */
  label: string;
  /** Когда произошло — нужно, чтобы не предлагать отменить забытое. */
  at: number;
  undo(): Promise<void>;
}

export class UndoStack {
  private entries: UndoEntry[] = [];

  constructor(private limit = 30) {}

  get size(): number {
    return this.entries.length;
  }

  /** Что отменится следующим. */
  peek(): UndoEntry | null {
    return this.entries[this.entries.length - 1] ?? null;
  }

  push(label: string, undo: () => Promise<void>): void {
    this.entries.push({ label, at: Date.now(), undo });
    // Глубина ограничена: держать бесконечную историю замыканий, ссылающихся
    // на пути, которых уже нет, — способ накопить сюрпризов, а не пользы.
    if (this.entries.length > this.limit) this.entries.shift();
  }

  /**
   * Снять и выполнить последнюю запись.
   *
   * Упавшую отмену обратно не кладём: если вернуть не удалось, повторная
   * попытка почти наверняка упадёт так же, а очередь окажется забита.
   */
  async undo(): Promise<string | null> {
    const entry = this.entries.pop();
    if (!entry) return null;
    await entry.undo();
    return entry.label;
  }

  clear(): void {
    this.entries = [];
  }
}
