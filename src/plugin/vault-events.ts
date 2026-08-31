/**
 * Единственное место, где события vault встречаются с индексом и guard'ом (§8.2).
 *
 * Порядок внутри обработчиков не случаен: сперва sidecar и кэши, затем индекс,
 * и только потом — проверки подавления и guard. Индекс и guard отвечают на
 * разные вопросы: guard смотрит только на пространства, индекс — на весь vault.
 */
import { TFile, TFolder, normalizePath, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import type NeuroStructurePlugin from '../main';
import { SPACES_FILE } from '../model/spaces';
import { dirname, isSelfOrInside } from '../util/paths';

/** Вешается один раз, ПОСЛЕ первой сборки индекса. */
export function registerVaultEvents(plugin: NeuroStructurePlugin): void {
  const v = plugin.app.vault;

  /**
   * Сообщить индексу о путях, которых коснулось файловое событие, и перерисовать.
   * Зовётся до всех проверок: дерево строится от корня vault и обязано
   * показывать весь vault, а не только управляемые пространства.
   */
  const touchAround = (...paths: string[]): void => {
    for (const path of paths) {
      if (!path) continue;
      const covered = plugin.index.touch(path);
      const parent = dirname(path);
      if (parent === path) continue;
      // Родителя не трогаем, если его уже пересобрал touch самого пути:
      // каждое лишнее обращение — полный reloadEntries по всему vault.
      if (covered !== null && isSelfOrInside(covered, parent)) continue;
      plugin.index.touch(parent);
    }
    plugin.requestRender();
  };

  /**
   * Перенести записи sidecar со старого пути на новый — вместе со всем, что
   * лежало внутри переименованной папки.
   */
  const remapSidecar = async (oldPath: string, newPath: string): Promise<void> => {
    const from = normalizePath(oldPath);
    const to = normalizePath(newPath);
    if (from === to) return;
    if (!plugin.meta.remap(from, to)) return;
    await plugin.persist();
    plugin.requestRender();
  };

  plugin.registerEvent(
    v.on('rename', (file: TAbstractFile, oldPath: string) => {
      /*
       * Метка, иконка, описание и порядок лежат в sidecar и привязаны к пути,
       * поэтому переезд обязан тащить их за собой. Делается это **до** проверки
       * подавления: собственные операции переименовывают не реже чужих —
       * reorder меняет числовые префиксы папок постоянно, и раньше на каждом
       * таком переносе украшения молча исчезали.
       */
      remapSidecar(oldPath, file.path).catch((err) =>
        console.error('[neuro-structure] не удалось перенести sidecar', err),
      );
      plugin.invalidateFolderStats(oldPath);
      plugin.invalidateFolderStats(file.path);
      plugin.canvasGuard.forget(oldPath);
      touchAround(oldPath, file.path);
      if (plugin.lock.suppressed) return;
      if (!plugin.index.inManagedRoot(file.path) && !plugin.index.inManagedRoot(oldPath)) return;
      void plugin.queue.run(() => plugin.guard.onMoved(file, oldPath));
    }),
  );

  plugin.registerEvent(
    v.on('create', (file: TAbstractFile) => {
      plugin.invalidateFolderStats(file.path);
      touchAround(file.path);
      if (plugin.lock.suppressed) return;
      if (!plugin.index.inManagedRoot(file.path)) return;
      void plugin.queue.run(() => plugin.guard.onCreated(file));
    }),
  );

  plugin.registerEvent(
    v.on('delete', (file: TAbstractFile) => {
      plugin.invalidateFolderStats(file.path);
      plugin.canvasGuard.forget(file.path);
      touchAround(file.path);
      if (plugin.lock.suppressed) return;
      void plugin.queue.run(() => plugin.guard.onDeleted(file));
    }),
  );

  plugin.registerEvent(
    v.on('modify', (file: TAbstractFile) => {
      if (plugin.lock.suppressed) return;
      if (file instanceof TFile && file.extension === 'canvas') plugin.canvasGuard.onModified(file);
    }),
  );

  // `.neuro/spaces.yaml` лежит в папке с точки: обычные vault-события по нему
  // не приходят. Событие 'raw' недокументировано — вешаем через feature-detect,
  // а если его нет, конфиг перечитывается по команде «Пересобрать индекс».
  try {
    const vaultEvents = v as unknown as {
      on(name: string, cb: (path: string) => void): ReturnType<typeof v.on>;
    };
    plugin.registerEvent(
      vaultEvents.on('raw', (path: string) => {
        if (normalizePath(path) !== SPACES_FILE) return;
        void plugin.queue.run(async () => {
          await plugin.reloadSpaces();
          plugin.index.rebuild();
          plugin.requestRender();
        });
      }),
    );
  } catch {
    // события 'raw' в этой версии нет — работаем без автоперечитывания
  }

  // Изменение frontmatter (ns-order, зона, свежесть) должно быть видно в дереве.
  plugin.registerEvent(
    plugin.app.metadataCache.on('changed', (file: TFile) => {
      if (plugin.lock.suppressed) return;
      if (!plugin.index.inManagedRoot(file.path)) return;
      plugin.index.touch(file.path);
      plugin.requestRender();
    }),
  );

  plugin.registerEvent(
    plugin.app.workspace.on('active-leaf-change', (leaf: WorkspaceLeaf | null) => {
      // §9.3: патч ставится лениво, при первом открытии канваса.
      if (plugin.settings.canvasGuard === 'live') plugin.canvasGuard.tryPatch();
      const file = plugin.app.workspace.getActiveFile();
      if (file) for (const view of plugin.views()) view.setActivePath(file.path);
      void leaf;
    }),
  );

  // Правая кнопка на файле в нативном проводнике — «Показать в иерархии».
  plugin.registerEvent(
    plugin.app.workspace.on('file-menu', (menu, file: TAbstractFile) => {
      if (!plugin.index.inManagedRoot(file.path)) return;
      menu.addItem((i) =>
        i
          .setTitle('Показать в иерархии')
          .setIcon('list-tree')
          .onClick(async () => {
            await plugin.activateView();
            for (const view of plugin.views()) view.revealPath(file.path);
          }),
      );
      // Узел ищем через `containerFile`, а не по собранному имени: при
      // именовании «по папке» жёсткое `_index.md` показывало пункт и узлам.
      if (file instanceof TFolder && !plugin.index.containerFile(file.path)) {
        menu.addItem((i) =>
          i
            .setTitle('Превратить в узел')
            .setIcon('file-plus-2')
            .onClick(() => void plugin.commandToNode(file.path)),
        );
      }
    }),
  );
}
