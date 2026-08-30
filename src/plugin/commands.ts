/**
 * Регистрация команд плагина.
 *
 * Чистый декларативный список без собственного состояния: каждая команда —
 * тонкая обёртка над публичным методом плагина. Вынесен из main.ts целиком,
 * чтобы жизненный цикл не тонул в перечислении.
 */
import { Notice } from 'obsidian';
import type NeuroStructurePlugin from '../main';
import { demote, promote } from '../ops/promote';
import { syncAllContainerNames } from '../ops/container-name';

export function registerCommands(plugin: NeuroStructurePlugin): void {
  plugin.addCommand({
    id: 'open-tree',
    name: 'Открыть дерево иерархии',
    callback: () => void plugin.activateView(),
  });
  plugin.addCommand({
    id: 'rebuild-index',
    name: 'Пересобрать индекс иерархии',
    callback: () => {
      plugin.rebuildIndex();
      new Notice('Индекс иерархии пересобран', 2000);
    },
  });
  plugin.addCommand({
    id: 'reveal-active',
    name: 'Показать активный файл в иерархии',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file) return false;
      if (checking) return true;
      void plugin.activateView().then(() => {
        for (const view of plugin.views()) view.revealPath(file.path);
      });
      return true;
    },
  });
  plugin.addCommand({
    id: 'create-here',
    name: 'Создать здесь…',
    callback: () => void plugin.commandCreateHere(),
  });
  plugin.addCommand({
    id: 'create-root',
    name: 'Создать узел верхнего уровня',
    callback: () => void plugin.commandCreateRoot(),
  });
  plugin.addCommand({
    id: 'create-child-of-active',
    name: 'Создать ребёнка активного узла',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.owningNode(file.path) : null;
      if (!node) return false;
      if (checking) return true;
      void plugin.commandCreateChild(node.uid);
      return true;
    },
  });
  plugin.addCommand({
    id: 'read-through',
    name: 'Читать целиком (узел и всё под ним)',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.owningNode(file.path) : null;
      if (!node) return false;
      if (checking) return true;
      void plugin.commandRead(node.uid);
      return true;
    },
  });
  plugin.addCommand({
    id: 'toggle-reader-on-open',
    name: 'Открывать узлы в режиме чтения',
    callback: () => {
      plugin.settings.readerOnOpen = !plugin.settings.readerOnOpen;
      void plugin.persist();
      new Notice(
        plugin.settings.readerOnOpen
          ? 'Узлы открываются в режиме чтения'
          : 'Узлы открываются в редакторе',
        3000,
      );
    },
  });
  plugin.addCommand({
    id: 'import-markdown',
    name: 'Импортировать markdown…',
    callback: () => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.owningNode(file.path) : null;
      void plugin.commandImport(node ? { type: 'node', uid: node.uid } : { type: 'space' });
    },
  });
  plugin.addCommand({
    id: 'create-folder-in-active',
    name: 'Создать папку в активном узле',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.owningNode(file.path) : null;
      if (!node) return false;
      if (checking) return true;
      void plugin.commandCreateFolder(node.uid);
      return true;
    },
  });
  plugin.addCommand({
    id: 'change-icon-of-active',
    name: 'Изменить иконку активного узла',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.byFilePath(file.path) : null;
      if (!node) return false;
      if (checking) return true;
      void plugin.commandChangeIcon(node.uid);
      return true;
    },
  });
  plugin.addCommand({
    id: 'move-active',
    name: 'Переместить активный узел…',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.byFilePath(file.path) : null;
      if (!node) return false;
      if (checking) return true;
      plugin.openMoveModal(node);
      return true;
    },
  });
  plugin.addCommand({
    id: 'promote-active',
    name: 'Сделать активный узел контейнером',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.byFilePath(file.path) : null;
      if (!node || node.folderPath) return false;
      if (checking) return true;
      void plugin.runOp(() => promote(plugin.ops(), node), 'Узел стал контейнером');
      return true;
    },
  });
  plugin.addCommand({
    id: 'demote-active',
    name: 'Свернуть активный контейнер в файл',
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      const node = file ? plugin.index.byFilePath(file.path) : null;
      if (!node || !node.folderPath) return false;
      if (checking) return true;
      void plugin.runOp(() => demote(plugin.ops(), node), 'Контейнер свёрнут в файл');
      return true;
    },
  });
  plugin.addCommand({
    id: 'sync-container-names',
    name: 'Привести имена файлов-узлов к папкам',
    callback: () => {
      void plugin.runOp(async () => {
        const { renamed } = await syncAllContainerNames(plugin.ops());
        if (plugin.settings.generateChildrenBlock) await plugin.regenerateAllChildrenBlocks();
        return renamed;
      }, 'Имена файлов-узлов обновлены');
    },
  });
  plugin.addCommand({
    id: 'rebuild-children-blocks',
    name: 'Обновить связи для графа',
    callback: () => {
      void plugin.runOp(async () => {
        /*
         * Иерархия выражена расположением файлов, а граф Obsidian рисует
         * только настоящие ссылки. Блок `%% ns:children %%` в файле узла —
         * единственное, что связывает узел с детьми в графе, поэтому команда
         * заодно включает его: звать её при выключённой настройке и получать
         * «обновлено 0» было бы издевательством.
         */
        if (!plugin.settings.generateChildrenBlock) {
          plugin.settings.generateChildrenBlock = true;
          await plugin.persist();
        }
        const touched = await plugin.regenerateAllChildrenBlocks();
        new Notice(`Связи обновлены у узлов: ${touched}`, 5000);
        return touched;
      }, '');
    },
  });
  plugin.addCommand({
    id: 'validate-canvases',
    name: 'Проверить все канвасы',
    callback: () => {
      void plugin.validateAllCanvases().then((n) => {
        new Notice(n === 0 ? 'Нарушений в канвасах нет' : `Исправлено канвасов: ${n}`, 4000);
      });
    },
  });
  plugin.addCommand({
    id: 'undo-file-action',
    name: 'Отменить последнее действие с файлами',
    callback: () => void plugin.commandUndo(),
  });
  plugin.addCommand({
    id: 'properties',
    name: 'Свойства выбранного',
    callback: () => {
      for (const view of plugin.views()) {
        const target = view.controller.selectedTarget();
        if (target.type !== 'space') {
          void plugin.commandProperties(target);
          return;
        }
      }
      new Notice('Сначала выберите строку в дереве', 3000);
    },
  });
  plugin.addCommand({
    id: 'strip-number-prefixes',
    name: 'Убрать числовые префиксы из имён',
    callback: () => void plugin.commandStripPrefixes(),
  });
  plugin.addCommand({
    id: 'make-vault-space',
    name: 'Сделать всё хранилище пространством',
    callback: () => void plugin.commandMakeSpace(''),
  });
  plugin.addCommand({
    id: 'unmake-vault-space',
    name: 'Убрать пространство со всего хранилища',
    callback: () => void plugin.commandUnmakeSpace(''),
  });
  plugin.addCommand({
    id: 'seed-demo',
    name: 'Заполнить демонстрационными данными',
    callback: () => void plugin.commandSeedDemo(),
  });
  plugin.addCommand({
    id: 'remove-demo',
    name: 'Удалить демонстрационные данные',
    callback: () => void plugin.commandRemoveDemo(),
  });
  plugin.addCommand({
    id: 'create-spaces-file',
    name: 'Создать .neuro/spaces.yaml',
    callback: () => void plugin.createSpacesFile(),
  });
  plugin.addCommand({
    id: 'toggle-hidden-files',
    name: 'Показать/скрыть скрытые файлы',
    callback: () => {
      plugin.settings.showHidden = !plugin.settings.showHidden;
      void plugin.persist();
      plugin.index.rebuild();
      plugin.requestRender();
      new Notice(plugin.settings.showHidden ? 'Скрытые файлы показаны' : 'Скрытые файлы спрятаны', 2500);
    },
  });
  plugin.addCommand({
    id: 'toggle-properties',
    name: 'Показать/скрыть свойства документа',
    callback: () => {
      plugin.settings.hideProperties = !plugin.settings.hideProperties;
      plugin.applyPropertiesVisibility();
      void plugin.persist();
      new Notice(plugin.settings.hideProperties ? 'Свойства скрыты' : 'Свойства показаны', 2000);
    },
  });
  plugin.addCommand({
    id: 'toggle-native-explorer',
    name: 'Скрыть/показать нативный проводник',
    callback: () => {
      plugin.settings.hideNativeExplorer = !plugin.settings.hideNativeExplorer;
      plugin.applyNativeExplorerVisibility();
      void plugin.persist();
    },
  });
}
