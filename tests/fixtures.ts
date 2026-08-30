/**
 * Фейковый vault для тестов индекса: реализует `IndexHost` над плоским списком путей.
 * Именно ради такой подстановки `src/model` не знает про `App` (§16.7).
 */
import type { IndexConfig, IndexHost, SpaceConfig, VaultEntry } from '../src/model/index-store';
import { DEFAULT_HIDDEN_FOLDERS } from '../src/model/index-store';
import { DEFAULT_SCHEMA } from '../src/model/schema';
import type { SidecarMeta } from '../src/model/types';
import { dirname } from '../src/util/paths';

export class FakeVault implements IndexHost {
  private files = new Map<string, Record<string, unknown> | null>();
  private folders = new Set<string>();
  private canvas = new Map<string, SidecarMeta>();
  private folders_meta = new Map<string, SidecarMeta>();

  /** Добавляет файл, попутно создавая все родительские папки. */
  file(path: string, frontmatter: Record<string, unknown> | null = null): this {
    this.files.set(path, frontmatter);
    let dir = dirname(path);
    while (dir !== '') {
      this.folders.add(dir);
      dir = dirname(dir);
    }
    return this;
  }

  folder(path: string): this {
    this.folders.add(path);
    let dir = dirname(path);
    while (dir !== '') {
      this.folders.add(dir);
      dir = dirname(dir);
    }
    return this;
  }

  canvasNode(path: string, meta: SidecarMeta): this {
    this.file(path);
    this.canvas.set(path, meta);
    return this;
  }

  remove(path: string): this {
    this.files.delete(path);
    this.folders.delete(path);
    for (const key of [...this.files.keys()]) if (key.startsWith(path + '/')) this.files.delete(key);
    for (const key of [...this.folders]) if (key.startsWith(path + '/')) this.folders.delete(key);
    return this;
  }

  listAll(): VaultEntry[] {
    return [
      ...[...this.folders].map((path) => ({ path, isFolder: true })),
      ...[...this.files.keys()].map((path) => ({ path, isFolder: false })),
    ];
  }

  frontmatter(path: string): Record<string, unknown> | null {
    return this.files.get(path) ?? null;
  }

  canvasMeta(path: string): SidecarMeta | null {
    return this.canvas.get(path) ?? null;
  }

  folderMeta(path: string): SidecarMeta | null {
    return this.folders_meta.get(path) ?? null;
  }

  /** Иконка и описание папки-хранилища живут в sidecar — у папки нет frontmatter. */
  folderInfo(path: string, meta: SidecarMeta): this {
    this.folder(path);
    this.folders_meta.set(path, meta);
    return this;
  }
}

export function space(path: string, over: Partial<SpaceConfig> = {}): SpaceConfig {
  return {
    path,
    mode: 'strict',
    levels: DEFAULT_SCHEMA,
    canvasContainer: false,
    numberPrefix: true,
    ...over,
  };
}

export function config(spaces: SpaceConfig[], over: Partial<IndexConfig> = {}): IndexConfig {
  return {
    spaces,
    indexFileName: '_index.md',
    // В тестах по умолчанию фиксированное имя: так проверки читаются короче.
    indexNaming: 'fixed' as const,
    hiddenFolders: [...DEFAULT_HIDDEN_FOLDERS],
    exceptions: [],
    ...over,
  };
}
