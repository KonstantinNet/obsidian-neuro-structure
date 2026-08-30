/**
 * Время файлов и папок для сортировки дерева.
 *
 * У `TFolder` нет `stat` вовсе — единственный, кто знает время папки, это
 * `adapter.stat`, и он асинхронный. Поэтому время папок читается с диска
 * лениво и кладётся в кэш, а рендер остаётся синхронным: до первого ответа
 * берём время самого свежего прямого ребёнка.
 *
 * Пробовали обойтись только детьми — не выходит: у пустой и у только что
 * созданной папки детей нет, время получалось нулевым, и новая папка при
 * сортировке «новые сверху» оказывалась не наверху, а в самом низу.
 */
import { TFile, TFolder, normalizePath, type App } from 'obsidian';
import { dirname } from '../util/paths';

export class FolderTimes {
  private stats = new Map<string, { ctime: number; mtime: number }>();
  private pending = new Set<string>();

  constructor(
    private app: App,
    /** Все ответы диска дочитаны — можно перерисовать дерево один раз. */
    private onSettled: () => void,
  ) {}

  mtimeOf(path: string): number {
    return this.timeOf(path, 'mtime');
  }

  ctimeOf(path: string): number {
    return this.timeOf(path, 'ctime');
  }

  private timeOf(path: string, field: 'mtime' | 'ctime'): number {
    const item = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (item instanceof TFile) return item.stat[field];
    if (!(item instanceof TFolder)) return 0;

    const cached = this.stats.get(item.path);
    if (cached) return cached[field];
    this.requestStat(item.path);

    let newest = 0;
    for (const child of item.children) {
      if (child instanceof TFile) newest = Math.max(newest, child.stat[field]);
    }
    return newest;
  }

  /** Чтение времени папки с диска. Перерисовываем один раз, когда всё дочиталось. */
  private requestStat(path: string): void {
    if (this.pending.has(path)) return;
    this.pending.add(path);
    void this.app.vault.adapter
      .stat(path)
      .then((stat) => {
        if (stat) this.stats.set(path, { ctime: stat.ctime, mtime: stat.mtime });
      })
      .catch(() => undefined)
      .finally(() => {
        this.pending.delete(path);
        if (this.pending.size === 0) this.onSettled();
      });
  }

  /**
   * Содержимое папки изменилось — её время устарело, как и у всех предков.
   * Чистим только цепочку, а не весь кэш: иначе каждое создание файла
   * заставляло бы перечитывать время у всех папок дерева.
   */
  invalidate(path: string): void {
    let dir = normalizePath(path);
    for (;;) {
      this.stats.delete(dir);
      if (dir === '') break;
      dir = dirname(dir);
    }
  }
}
