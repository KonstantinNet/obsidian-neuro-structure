/**
 * In-memory vault, достаточный для проверки слоя `ops/` целиком.
 *
 * Мокать интеграцию с Obsidian «по-настоящему» невыгодно (§15), но операции
 * промоута, создания и перемещения — это чистая работа с путями и содержимым
 * файлов, и она отлично проверяется на такой подмене. Ручной чек-лист §15
 * остаётся для того, что действительно требует живого приложения.
 */
import { TAbstractFile, TFile, TFolder } from './obsidian';
import { basename, dirname, extname, joinPath, normalizePath } from '../../src/util/paths';

type Frontmatter = Record<string, unknown>;

export class FakeApp {
  files = new Map<string, string>();
  folders = new Set<string>();
  /** Лог вызовов renameFile — им проверяется §15.9 (починка ссылок). */
  renames: { from: string; to: string }[] = [];
  /** Что было удалено и куда: guard не должен удалять пользовательский контент (§8.3). */
  trashed: string[] = [];

  vault = new FakeVaultApi(this);
  fileManager = new FakeFileManager(this);
  metadataCache = new FakeMetadataCache(this);
  workspace = { getLeavesOfType: () => [], getActiveFile: () => null };

  seed(path: string, content = ''): this {
    this.ensureFolders(dirname(path));
    this.files.set(normalizePath(path), content);
    return this;
  }

  seedFolder(path: string): this {
    this.ensureFolders(normalizePath(path));
    return this;
  }

  ensureFolders(dir: string): void {
    let cur = '';
    for (const part of normalizePath(dir).split('/').filter(Boolean)) {
      cur = cur === '' ? part : `${cur}/${part}`;
      this.folders.add(cur);
    }
  }

  paths(): string[] {
    return [...this.files.keys()].sort();
  }

  exists(path: string): boolean {
    const p = normalizePath(path);
    return this.files.has(p) || this.folders.has(p);
  }
}

class FakeVaultApi {
  constructor(private app: FakeApp) {}

  /**
   * Низкоуровневый adapter — им пользуются корзина и чердак (`.neuro/attic/`).
   * Перенос в attic записывается в `app.trashed`: тесты §8.3 проверяют «ушло
   * в корзину» по этому логу, как раньше при `vault.trash`.
   */
  adapter = {
    exists: async (p: string): Promise<boolean> => this.app.exists(p),
    read: async (p: string): Promise<string> => {
      const v = this.app.files.get(normalizePath(p));
      if (v === undefined) throw new Error(`нет файла: ${p}`);
      return v;
    },
    write: async (p: string, content: string): Promise<void> => {
      const n = normalizePath(p);
      this.app.ensureFolders(dirname(n));
      this.app.files.set(n, content);
    },
    mkdir: async (p: string): Promise<void> => {
      this.app.ensureFolders(normalizePath(p));
    },
    rename: async (from: string, to: string): Promise<void> => {
      const f = normalizePath(from);
      const t = normalizePath(to);
      if (this.app.exists(t)) throw new Error(`Путь занят: ${t}`);
      if (t.startsWith('.neuro/attic/')) this.app.trashed.push(f);
      this.app.ensureFolders(dirname(t));
      if (this.app.files.has(f)) {
        this.app.files.set(t, this.app.files.get(f)!);
        this.app.files.delete(f);
        return;
      }
      if (!this.app.folders.has(f)) throw new Error(`нет пути: ${f}`);
      for (const key of [...this.app.files.keys()]) {
        if (key.startsWith(f + '/')) {
          this.app.files.set(t + key.slice(f.length), this.app.files.get(key)!);
          this.app.files.delete(key);
        }
      }
      for (const key of [...this.app.folders]) {
        if (key === f || key.startsWith(f + '/')) {
          this.app.folders.add(t + key.slice(f.length));
          this.app.folders.delete(key);
        }
      }
    },
    list: async (): Promise<{ files: string[]; folders: string[] }> => ({ files: [], folders: [] }),
    stat: async (): Promise<null> => null,
  };

  getAbstractFileByPath(path: string): TAbstractFile | null {
    const p = normalizePath(path);
    if (this.app.files.has(p)) return makeFile(p);
    if (this.app.folders.has(p)) return makeFolder(p, this.app);
    return null;
  }

  getFileByPath(path: string): TFile | null {
    const f = this.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  getFolderByPath(path: string): TFolder | null {
    const f = this.getAbstractFileByPath(path);
    return f instanceof TFolder ? f : null;
  }

  getAllLoadedFiles(): TAbstractFile[] {
    return [
      ...[...this.app.folders].map((p) => makeFolder(p, this.app)),
      ...[...this.app.files.keys()].map((p) => makeFile(p)),
    ];
  }

  getFiles(): TFile[] {
    return [...this.app.files.keys()].map((p) => makeFile(p));
  }

  async create(path: string, content: string): Promise<TFile> {
    const p = normalizePath(path);
    if (this.app.files.has(p)) throw new Error(`Файл уже существует: ${p}`);
    this.app.ensureFolders(dirname(p));
    this.app.files.set(p, content);
    return makeFile(p);
  }

  async createFolder(path: string): Promise<TFolder> {
    const p = normalizePath(path);
    if (this.app.folders.has(p)) throw new Error(`Папка уже существует: ${p}`);
    this.app.ensureFolders(p);
    return makeFolder(p, this.app);
  }

  async read(file: TFile): Promise<string> {
    return this.app.files.get(normalizePath(file.path)) ?? '';
  }

  async cachedRead(file: TFile): Promise<string> {
    return this.read(file);
  }

  async process(file: TFile, fn: (raw: string) => string): Promise<string> {
    const p = normalizePath(file.path);
    const next = fn(this.app.files.get(p) ?? '');
    this.app.files.set(p, next);
    return next;
  }

  async append(file: TFile, data: string): Promise<void> {
    const p = normalizePath(file.path);
    this.app.files.set(p, (this.app.files.get(p) ?? '') + data);
  }

  async delete(target: TAbstractFile, _force = false): Promise<void> {
    void _force;
    this.removeRecursive(target.path);
  }

  async trash(target: TAbstractFile, _system = true): Promise<void> {
    void _system;
    this.app.trashed.push(normalizePath(target.path));
    this.removeRecursive(target.path);
  }

  private removeRecursive(path: string): void {
    const p = normalizePath(path);
    this.app.files.delete(p);
    this.app.folders.delete(p);
    for (const key of [...this.app.files.keys()]) if (key.startsWith(p + '/')) this.app.files.delete(key);
    for (const key of [...this.app.folders]) if (key.startsWith(p + '/')) this.app.folders.delete(key);
  }
}

class FakeFileManager {
  constructor(private app: FakeApp) {}

  /** Переносит файл или всю папку, как это делает Obsidian, и чинит ссылки. */
  async renameFile(target: TAbstractFile, dest: string): Promise<void> {
    const from = normalizePath(target.path);
    const to = normalizePath(dest);
    if (from === to) return;
    if (this.app.exists(to)) throw new Error(`Путь занят: ${to}`);
    this.app.renames.push({ from, to });
    this.app.ensureFolders(dirname(to));

    if (this.app.files.has(from)) {
      this.app.files.set(to, this.app.files.get(from)!);
      this.app.files.delete(from);
    } else {
      this.app.folders.add(to);
      for (const key of [...this.app.files.keys()]) {
        if (key === from || key.startsWith(from + '/')) {
          this.app.files.set(to + key.slice(from.length), this.app.files.get(key)!);
          this.app.files.delete(key);
        }
      }
      for (const key of [...this.app.folders]) {
        if (key === from || key.startsWith(from + '/')) {
          this.app.folders.add(to + key.slice(from.length));
          this.app.folders.delete(key);
        }
      }
    }
    this.repairLinks(from, to);
  }

  /** Упрощённая починка [[ссылок]] — ровно то свойство, ради которого §15.9. */
  private repairLinks(from: string, to: string): void {
    const oldName = basename(from, extname(from));
    const newName = basename(to, extname(to));
    if (oldName === newName) return;
    for (const [path, content] of this.app.files) {
      if (!path.endsWith('.md')) continue;
      const next = content.replace(
        new RegExp(`\\[\\[${escapeRegExp(oldName)}(\\|[^\\]]*)?\\]\\]`, 'g'),
        (_m, alias = '') => `[[${newName}${alias ?? ''}]]`,
      );
      if (next !== content) this.app.files.set(path, next);
    }
  }

  async processFrontMatter(file: TFile, fn: (fm: Frontmatter) => void): Promise<void> {
    const p = normalizePath(file.path);
    const raw = this.app.files.get(p) ?? '';
    const { frontmatter, body } = splitFrontmatter(raw);
    fn(frontmatter);
    this.app.files.set(p, serializeFrontmatter(frontmatter) + body);
  }

  generateMarkdownLink(file: TFile, _source: string, _sub?: string, alias?: string): string {
    void _source;
    void _sub;
    const name = basename(file.path, extname(file.path));
    return alias && alias !== name ? `[[${name}|${alias}]]` : `[[${name}]]`;
  }

  async trashFile(target: TAbstractFile): Promise<void> {
    this.app.trashed.push(normalizePath(target.path));
    await this.app.vault.trash(target, true);
  }
}

class FakeMetadataCache {
  constructor(private app: FakeApp) {}

  getFileCache(file: TFile): { frontmatter: Frontmatter | null } | null {
    const raw = this.app.files.get(normalizePath(file.path));
    if (raw === undefined) return null;
    const { frontmatter, hasBlock } = splitFrontmatter(raw);
    return { frontmatter: hasBlock ? frontmatter : null };
  }
}

function makeFile(path: string): TFile {
  const file = new TFile();
  file.path = path;
  file.name = basename(path);
  file.basename = basename(path, extname(path));
  file.extension = extname(path).replace(/^\./, '');
  return file;
}

function makeFolder(path: string, app: FakeApp): TFolder {
  const folder = new TFolder();
  folder.path = path;
  folder.name = basename(path);
  const children: TAbstractFile[] = [];
  for (const p of app.files.keys()) if (dirname(p) === path) children.push(makeFile(p));
  for (const p of app.folders) if (dirname(p) === path && p !== path) children.push(makeFolder(p, app));
  folder.children = children;
  return folder;
}

/** Мини-разбор YAML-блока: наших полей (строки, числа) достаточно. */
export function splitFrontmatter(raw: string): {
  frontmatter: Frontmatter;
  body: string;
  hasBlock: boolean;
} {
  if (!raw.startsWith('---\n')) return { frontmatter: {}, body: raw, hasBlock: false };
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return { frontmatter: {}, body: raw, hasBlock: false };
  const block = raw.slice(4, end);
  const body = raw.slice(end + 4).replace(/^\n/, '');
  const frontmatter: Frontmatter = {};
  for (const line of block.split('\n')) {
    const m = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rawValue] = m;
    frontmatter[key] = parseScalar(rawValue.trim());
  }
  return { frontmatter, body, hasBlock: true };
}

function parseScalar(value: string): unknown {
  if (value === '') return '';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^".*"$/.test(value)) return JSON.parse(value);
  return value;
}

export function serializeFrontmatter(fm: Frontmatter): string {
  const entries = Object.entries(fm).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '';
  return `---\n${entries.map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export { joinPath };
