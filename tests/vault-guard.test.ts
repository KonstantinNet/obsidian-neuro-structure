/**
 * §8.3 — что guard считает нарушением, а что нет.
 *
 * Отдельно закрепляем ADR-9: `_index.md` внутри папки-хранилища — просто файл,
 * и никаких модалок пользователю по этому поводу не показывается. Иначе
 * положенный в vault кодовый проект со своими `_index.md` завалит человека
 * вопросами на ровном месте.
 */
import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { VaultGuard } from '../src/guard/vault-guard';
import { MutationLock } from '../src/guard/mutation-lock';
import { HierarchyIndex } from '../src/model/index-store';
import type { IndexHost } from '../src/model/index-store';
import { DEFAULT_SETTINGS } from '../src/settings';
import { MetaRegistry } from '../src/model/meta-registry';
import type { OpsContext } from '../src/ops/context';
import { FakeApp } from './stubs/fake-app';
import { TFolder } from './stubs/obsidian';
import { config, space } from './fixtures';

function harness(seed: (app: FakeApp) => void, naming: 'fixed' | 'folder' = 'fixed') {
  const app = new FakeApp();
  seed(app);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.indexNaming = naming;
  const host: IndexHost = {
    listAll: () => app.vault.getAllLoadedFiles().map((f) => ({ path: f.path, isFolder: f instanceof TFolder })),
    frontmatter: (path) => {
      const file = app.vault.getFileByPath(path);
      return file ? (app.metadataCache.getFileCache(file)?.frontmatter ?? null) : null;
    },
    canvasMeta: () => null,
    folderMeta: () => null,
  };
  const meta = new MetaRegistry();
  const index = new HierarchyIndex(host, config([space('Знания')], { indexNaming: naming }));
  index.rebuild();
  const ctx: OpsContext = {
    app: app as unknown as App,
    index,
    lock: new MutationLock(),
    settings,
    meta,
    persist: async () => undefined,
  };
  const guard = new VaultGuard(ctx, index, {
    askUser: async () => 'ignore',
    addException: async () => undefined,
    requestRender: () => undefined,
    journal: async () => undefined,
  });
  return { app, index, guard };
}

const base = (app: FakeApp) => {
  app.seed('Знания/Книга/_index.md', '---\nns-uid: B\n---\n');
  app.seed('Знания/Книга/Глава/_index.md', '---\nns-uid: CH\n---\n');
};

describe('VaultGuard.inspect', () => {
  it('здоровый узел нарушений не даёт', () => {
    const h = harness(base);
    expect(h.guard.inspect('Знания/Книга/Глава/_index.md')).toEqual([]);
  });

  it('ADR-9: _index.md внутри папки-хранилища — не нарушение', () => {
    const h = harness((app) => {
      base(app);
      app.seed('Знания/Книга/Глава/картинки/подпапка/_index.md', '---\nns-uid: FAKE\n---\n');
    });
    expect(h.index.storageAt('Знания/Книга/Глава/картинки')).not.toBe(null);
    expect(h.guard.inspect('Знания/Книга/Глава/картинки/подпапка/_index.md')).toEqual([]);
  });

  it('кодовый проект внутри узла guard не трогает', () => {
    const h = harness((app) => {
      base(app);
      app.seed('Знания/Книга/Глава/проект/README.md', '# проект');
      app.seed('Знания/Книга/Глава/проект/src/_index.md', 'случайное имя');
      app.seed('Знания/Книга/Глава/проект/схема.canvas', '{"nodes":[],"edges":[]}');
    });
    expect(h.guard.inspect('Знания/Книга/Глава/проект/README.md')).toEqual([]);
    expect(h.guard.inspect('Знания/Книга/Глава/проект/src/_index.md')).toEqual([]);
    expect(h.guard.inspect('Знания/Книга/Глава/проект/схема.canvas')).toEqual([]);
  });

  it('ORPHAN_INDEX остаётся ровно для корня пространства', () => {
    const h = harness((app) => {
      base(app);
      app.seed('Знания/_index.md', '---\nns-uid: ROOT\n---\n');
    });
    const verdicts = h.guard.inspect('Знания/_index.md');
    expect(verdicts.map((v) => v.violation.code)).toEqual(['ORPHAN_INDEX']);
    // Guard ничего не удаляет: автофикса для этого случая нет (§8.3).
    expect(verdicts[0].fix).toEqual({ type: 'none' });
  });

  it('нарушения узла попадают в вердикты с предложенным исправлением', () => {
    const h = harness((app) => {
      base(app);
      app.seed('Знания/Книга/Глава2/_index.md', '---\nns-uid: CH2\nns-parent: ЧУЖОЙ\n---\n');
    });
    const verdicts = h.guard.inspect('Знания/Книга/Глава2/_index.md');
    expect(verdicts.map((v) => v.violation.code)).toEqual(['PARENT_MISMATCH']);
    expect(verdicts[0].fix).toEqual({ type: 'sync-frontmatter' });
  });

  it('вне управляемого пространства guard молчит', () => {
    const h = harness((app) => {
      base(app);
      app.seed('Работа/что-то/_index.md', '---\nns-uid: X\n---\n');
    });
    expect(h.guard.inspect('Работа/что-то/_index.md')).toEqual([]);
  });

  it('не-узловые файлы внутри контейнера не проверяются', () => {
    const h = harness((app) => {
      base(app);
      app.seed('Знания/Книга/Глава/схема.png', 'PNG');
    });
    expect(h.guard.inspect('Знания/Книга/Глава/схема.png')).toEqual([]);
  });
});

describe('ревью — регрессии guard', () => {
  it('при именовании по папке нарушения папки-узла видны guard-у', () => {
    const h = harness((app) => {
      app.seed('Знания/Книга/Книга.md', '---\nns-uid: B\n---\n');
      app.seed('Знания/Книга/Глава/Глава.md', '---\nns-uid: CH\nns-parent: ЧУЖОЙ\n---\n');
    }, 'folder');
    // Раньше guard искал в папке только `_index.md` и перенос папки-узла
    // проходил вовсе без проверок.
    const verdicts = h.guard.inspect('Знания/Книга/Глава');
    expect(verdicts.map((v) => v.violation.code)).toEqual(['PARENT_MISMATCH']);
  });
});
