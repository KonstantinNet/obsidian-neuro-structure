/**
 * §9.2 — tier 1 канвас-guard на in-memory vault.
 * Закрывает пункты 4–7 и 12 чек-листа §15 на уровне реальной записи в файл.
 */
import { describe, expect, it } from 'vitest';
import type { App, Plugin, TFile } from 'obsidian';
import { CanvasGuard } from '../src/guard/canvas-guard';
import { MutationLock } from '../src/guard/mutation-lock';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost } from '../src/model/index-store';
import { FakeApp } from './stubs/fake-app';
import { TFolder } from './stubs/obsidian';
import { config, space } from './fixtures';

const SELF = 'K/Книга/Глава/схема.canvas';

function canvas(files: string[]): string {
  return JSON.stringify({
    nodes: files.map((file, i) => ({ id: `n${i}`, type: 'file', file })),
    edges: [],
  });
}

function harness() {
  const app = new FakeApp();
  app.seed('K/Книга/_index.md', '---\nns-uid: B\n---\n');
  app.seed('K/Книга/Глава/_index.md', '---\nns-uid: CH\n---\n');
  app.seed('K/Книга/Глава/соседняя.md', '---\nns-uid: SIB\n---\n');
  app.seed(SELF, canvas([]));

  const host: IndexHost = {
    listAll: () => app.vault.getAllLoadedFiles().map((f) => ({ path: f.path, isFolder: f instanceof TFolder })),
    frontmatter: (path) => {
      const file = app.vault.getFileByPath(path);
      return file ? (app.metadataCache.getFileCache(file)?.frontmatter ?? null) : null;
    },
    canvasMeta: () => null,
    folderMeta: () => null,
  };
  const index = new HierarchyIndex(host, config([space('K')]));
  index.rebuild();

  const journal: string[] = [];
  const plugin = { register: () => undefined } as unknown as Plugin;
  const guard = new CanvasGuard(plugin, app as unknown as App, index, new MutationLock(), {
    journal: async (line) => {
      journal.push(line);
    },
    mode: () => 'file',
    spaceMode: (path) => index.modeFor(path),
  });

  return { app, index, guard, journal, file: app.vault.getFileByPath(SELF) as unknown as TFile };
}

describe('CanvasGuard tier 1', () => {
  it('§15.4 — self-ссылка убирается из файла', async () => {
    const h = harness();
    h.app.files.set(SELF, canvas([SELF]));
    await h.guard.validateCanvas(h.file);
    expect(JSON.parse(h.app.files.get(SELF)!).nodes).toEqual([]);
    expect(h.journal[0]).toContain('canvas-fix');
  });

  it('§15.5 — родитель убирается', async () => {
    const h = harness();
    h.app.files.set(SELF, canvas(['K/Книга/Глава/_index.md']));
    await h.guard.validateCanvas(h.file);
    expect(JSON.parse(h.app.files.get(SELF)!).nodes).toEqual([]);
  });

  it('§15.6 — дед убирается', async () => {
    const h = harness();
    h.app.files.set(SELF, canvas(['K/Книга/_index.md']));
    await h.guard.validateCanvas(h.file);
    expect(JSON.parse(h.app.files.get(SELF)!).nodes).toEqual([]);
  });

  it('§15.7 — соседняя тема остаётся, файл не переписывается', async () => {
    const h = harness();
    const raw = canvas(['K/Книга/Глава/соседняя.md']);
    h.app.files.set(SELF, raw);
    await h.guard.validateCanvas(h.file);
    expect(h.app.files.get(SELF)).toBe(raw);
    expect(h.journal).toEqual([]);
  });

  it('смешанный случай: предок убран, сосед остался', async () => {
    const h = harness();
    h.app.files.set(SELF, canvas(['K/Книга/_index.md', 'K/Книга/Глава/соседняя.md', SELF]));
    await h.guard.validateCanvas(h.file);
    const nodes = JSON.parse(h.app.files.get(SELF)!).nodes as { file: string }[];
    expect(nodes.map((n) => n.file)).toEqual(['K/Книга/Глава/соседняя.md']);
  });

  it('§15.12 — битый JSON не трогаем и не падаем', async () => {
    const h = harness();
    const broken = '{"nodes": [{"id":"a","type":"file","file":"K/Книга/_index';
    h.app.files.set(SELF, broken);
    await expect(h.guard.validateCanvas(h.file)).resolves.toBeUndefined();
    expect(h.app.files.get(SELF)).toBe(broken);
    expect(h.journal).toEqual([]);
  });

  it('режим off ничего не делает', async () => {
    const app = new FakeApp().seed(SELF, canvas([SELF]));
    const host: IndexHost = { listAll: () => [], frontmatter: () => null, canvasMeta: () => null, folderMeta: () => null };
    const index = new HierarchyIndex(host, config([space('K')]));
    index.rebuild();
    const guard = new CanvasGuard(
      { register: () => undefined } as unknown as Plugin,
      app as unknown as App,
      index,
      new MutationLock(),
      { journal: async () => undefined, mode: () => 'off', spaceMode: () => 'strict' },
    );
    await guard.validateCanvas(app.vault.getFileByPath(SELF) as unknown as TFile);
    expect(app.files.get(SELF)).toBe(canvas([SELF]));
  });

  it('validateAll проходит по всем канвасам пространства', async () => {
    const h = harness();
    h.app.files.set(SELF, canvas([SELF]));
    h.app.seed('K/Книга/другой.canvas', canvas(['K/Книга/_index.md']));
    h.index.rebuild();
    const fixed = await h.guard.validateAll();
    expect(fixed).toBe(2);
  });
});
