/**
 * Заглушка пакета `obsidian` для vitest: настоящий пакет содержит только типы,
 * рантайма у него нет. Здесь ровно то, что импортируют тестируемые модули.
 *
 * Модель (`src/model`) в этой заглушке не нуждается вовсе — по §16.7 она от
 * `obsidian` не зависит. Заглушка нужна только слоям ops/guard/ui.
 */

export class TAbstractFile {
  path = '';
  name = '';
  parent: TFolder | null = null;
}

export class TFile extends TAbstractFile {
  extension = '';
  basename = '';
  stat = { ctime: 0, mtime: 0, size: 0 };
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
  isRoot(): boolean {
    return this.path === '/' || this.path === '';
  }
}

export class Notice {
  constructor(
    public message: string,
    public timeout?: number,
  ) {}
  hide(): void {}
}

export class Modal {
  contentEl = {} as HTMLElement;
  constructor(public app: unknown) {}
  open(): void {}
  close(): void {}
}

export class FuzzySuggestModal<T> extends Modal {
  setPlaceholder(_: string): void {}
  setInstructions(_: unknown[]): void {}
  getItems(): T[] {
    return [];
  }
}

export class Menu {
  addItem(): this {
    return this;
  }
  addSeparator(): this {
    return this;
  }
  showAtMouseEvent(): void {}
}

export class ItemView {
  constructor(public leaf: unknown) {}
}

export class Plugin {
  register(): void {}
}

export class PluginSettingTab {
  constructor(
    public app: unknown,
    public plugin: unknown,
  ) {}
}

export class Setting {
  constructor(public containerEl: unknown) {}
}

export const Platform = { isMobile: false, isPhone: false, isTablet: false, isDesktop: true };

export function normalizePath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.')
    .join('/');
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, wait = 0) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function parseYaml(): unknown {
  throw new Error('parseYaml в тестах подставляется явно (см. tests/spaces.test.ts)');
}

export function setIcon(): void {}

export function getIconIds(): string[] {
  return ['lucide-book', 'lucide-book-open', 'lucide-code', 'lucide-folder'];
}

export type App = unknown;
export type WorkspaceLeaf = unknown;
export type FuzzyMatch<T> = { item: T; match: unknown };
