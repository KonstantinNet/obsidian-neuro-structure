/** Импорт markdown в живую иерархию: узлы, границы схемы, сохранность текста. */
import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost } from '../src/model/index-store';
import { MutationLock } from '../src/guard/mutation-lock';
import { DEFAULT_SETTINGS, type NsSettings } from '../src/settings';
import { MetaRegistry } from '../src/model/meta-registry';
import type { OpsContext } from '../src/ops/context';
import { splitMarkdown } from '../src/model/import-md';
import { flatten, importMarkdown } from '../src/ops/import';
import { FakeApp } from './stubs/fake-app';
import { TFolder } from './stubs/obsidian';
import { config, space } from './fixtures';
import type { LevelDef } from '../src/model/schema';

function harness(levels?: LevelDef[]) {
  const app = new FakeApp();
  // Эти наборы проверяют механику операций, поэтому имя файла-узла берём
  // фиксированное — пути в проверках так читаются короче. Соглашение «по имени
  // папки» покрыто отдельно, в tests/container-naming.test.ts.
  const settings: NsSettings = { ...structuredClone(DEFAULT_SETTINGS), indexNaming: 'fixed' };
  const meta = new MetaRegistry();
  const host: IndexHost = {
    listAll: () => app.vault.getAllLoadedFiles().map((f) => ({ path: f.path, isFolder: f instanceof TFolder })),
    frontmatter: (path) => {
      const file = app.vault.getFileByPath(path);
      return file ? (app.metadataCache.getFileCache(file)?.frontmatter ?? null) : null;
    },
    canvasMeta: (path) => meta.get(path),
    folderMeta: (path) => meta.get(path),
  };
  const index = new HierarchyIndex(host, config([space('K', levels ? { levels } : {})]));
  index.rebuild();
  const ctx: OpsContext = {
    app: app as unknown as App,
    index,
    lock: new MutationLock(),
    settings,
    meta,
    persist: async () => undefined,
  };
  return { app, index, ctx };
}

const BOOK = `# Docker

Введение в контейнеры.

## Сети

Про сети.

### bridge

Драйвер по умолчанию.

### overlay

Для нескольких хостов.

## Тома

Про тома.
`;

describe('importMarkdown', () => {
  it('заголовки превращаются в узлы', async () => {
    const h = harness();
    const result = await importMarkdown(h.ctx, {
      plan: splitMarkdown(BOOK),
      rootTitle: 'не понадобится',
      parent: null,
      spacePath: 'K',
    });

    expect(result.root.title).toBe('Docker');
    // Docker + Сети + bridge + overlay + Тома
    expect(result.created).toBe(5);
    expect(result.inlined).toBe(0);

    const chapters = h.index.children(result.root.uid).map((n) => n.title);
    expect(chapters).toEqual(['Сети', 'Тома']);
    const nets = h.index.children(result.root.uid)[0];
    expect(h.index.children(nets.uid).map((n) => n.title)).toEqual(['bridge', 'overlay']);
  });

  it('текст раздела попадает в свой узел', async () => {
    const h = harness();
    const result = await importMarkdown(h.ctx, {
      plan: splitMarkdown(BOOK),
      rootTitle: 'x',
      parent: null,
      spacePath: 'K',
    });
    const nets = h.index.children(result.root.uid)[0];
    const bridge = h.index.children(nets.uid)[0];
    expect(h.app.files.get(bridge.path)).toContain('Драйвер по умолчанию.');
    expect(h.app.files.get(result.root.path)).toContain('Введение в контейнеры.');
  });

  it('документ без заголовков импортируется одним узлом', async () => {
    const h = harness();
    const result = await importMarkdown(h.ctx, {
      plan: splitMarkdown('Просто текст без разметки.'),
      rootTitle: 'Мой документ',
      parent: null,
      spacePath: 'K',
    });
    expect(result.created).toBe(1);
    expect(result.root.title).toBe('Мой документ');
    expect(h.app.files.get(result.root.path)).toContain('Просто текст без разметки.');
  });

  it('когда схема кончилась, разделы возвращаются в текст, а не пропадают', async () => {
    // Схема на два уровня: книга → глава, глубже некуда.
    const flat: LevelDef[] = [
      { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note'], container: true },
      { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: [], allowedKinds: ['note'], container: true },
    ];
    const h = harness(flat);
    const result = await importMarkdown(h.ctx, {
      plan: splitMarkdown(BOOK),
      rootTitle: 'x',
      parent: null,
      spacePath: 'K',
    });

    expect(result.created).toBe(3); // Docker + Сети + Тома
    expect(result.inlined).toBe(2); // bridge и overlay
    const nets = h.index.children(result.root.uid)[0];
    const text = h.app.files.get(nets.path)!;
    expect(text).toContain('## bridge');
    expect(text).toContain('Драйвер по умолчанию.');
    expect(text).toContain('## overlay');
  });

  it('импорт внутрь существующего узла', async () => {
    const h = harness();
    const first = await importMarkdown(h.ctx, {
      plan: splitMarkdown('# Книга\n\nтело\n'),
      rootTitle: 'x',
      parent: null,
      spacePath: 'K',
    });
    const result = await importMarkdown(h.ctx, {
      plan: splitMarkdown('# Глава\n\n## Тема\n\nтекст\n'),
      rootTitle: 'x',
      parent: h.index.get(first.root.uid)!,
      spacePath: 'K',
    });
    expect(h.index.get(result.root.uid)!.parentUid).toBe(first.root.uid);
    expect(h.index.children(result.root.uid).map((n) => n.title)).toEqual(['Тема']);
  });

  it('созданные узлы — полноценные: с uid и без нарушений', async () => {
    const h = harness();
    const result = await importMarkdown(h.ctx, {
      plan: splitMarkdown(BOOK),
      rootTitle: 'x',
      parent: null,
      spacePath: 'K',
    });
    void result;
    h.index.rebuild();
    const nodes = h.index.snapshot().nodes;
    expect(nodes.length).toBe(5);
    expect(nodes.every((n) => n.uid.length === 26)).toBe(true);
    expect(nodes.flatMap((n) => n.violations)).toEqual([]);
  });

  it('пустое название корня отвергается', async () => {
    const h = harness();
    await expect(
      importMarkdown(h.ctx, {
        plan: splitMarkdown('текст'),
        rootTitle: '   ',
        parent: null,
        spacePath: 'K',
      }),
    ).rejects.toThrow('EMPTY_TITLE');
  });
});

describe('flatten', () => {
  it('возвращает раздел в markdown с сохранением вложенности', () => {
    const plan = splitMarkdown('## A\n\nтело A\n\n### B\n\nтело B\n');
    expect(flatten(plan.children[0], 2)).toBe('## A\n\nтело A\n\n### B\n\nтело B');
  });

  it('глубже шестого уровня заголовок не растёт', () => {
    const plan = splitMarkdown('## A\n');
    expect(flatten(plan.children[0], 9).startsWith('###### ')).toBe(true);
  });
});
