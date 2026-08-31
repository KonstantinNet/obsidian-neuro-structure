/**
 * Потоки создания и импорта: окно «Добавить», выбор пространства, свободный
 * режим внутри папок, импорт markdown, демо-данные.
 *
 * Куда именно создаём — решает `CreateTarget`, а не догадка «наверное, в
 * корень»; внутри папки-хранилища работает свободный режим — обычные файлы
 * без `ns-*` и без схемы, как в родном Obsidian.
 */
import { Notice, normalizePath } from 'obsidian';
import type NeuroStructurePlugin from '../main';
import type { CreateTarget } from '../main';
import type { HNode, NodeKind } from '../model/types';
import { NsError } from '../model/types';
import { type CreateKind } from '../model/forms';
import { DEMO_ROOT, demoExists, demoRoots, removeDemo, seedDemo } from '../ops/demo';
import {
  childFileName,
  createChild,
  createNodeIn,
  createPlainFile,
  createRoot,
  createStorageFolder,
  type NodeSpec,
} from '../ops/create';
import { patchFile } from '../ops/meta';
import { promote } from '../ops/promote';
import { nextOrder } from '../ops/reorder';
import { refreshChildrenBlocks, refreshSubtreeChildrenBlocks } from '../ops/children-block';
import { importMarkdown } from '../ops/import';
import { containerFileName, dirname, joinPath, sanitizeFileName, stem } from '../util/paths';
import { choose, prompt } from '../ui/prompt-modal';
import { askCreate, type CreateResult } from '../ui/create-modal';
import { askImport } from '../ui/import-modal';

/**
 * Создать «здесь»: в выделенной строке дерева, иначе рядом с открытым файлом,
 * иначе в корне хранилища. Это то, чего ждёшь от Cmd+N.
 */
export async function commandCreateHere(plugin: NeuroStructurePlugin): Promise<void> {
  for (const view of plugin.views()) {
    const target = view.controller.selectedTarget();
    if (target.type !== 'space') return commandCreateIn(plugin, target);
  }
  const file = plugin.app.workspace.getActiveFile();
  const node = file ? plugin.index.owningNode(file.path) : null;
  if (node) return commandCreateIn(plugin, { type: 'node', uid: node.uid });
  return commandCreateIn(plugin, { type: 'folder', path: file ? dirname(file.path) : '' });
}

/**
 * Единая точка создания. Куда именно — решает `target`, а не догадка:
 * раньше кнопка «+» в шапке всегда била в корень пространства, и по интерфейсу
 * это было никак не видно.
 *
 * Внутри папки-хранилища работает свободный режим: обычные файлы без `ns-*`
 * и без схемы, как в родном Obsidian (§1, «можно и по-старому»).
 */
export async function commandCreateIn(plugin: NeuroStructurePlugin, target: CreateTarget, kind?: NodeKind): Promise<void> {
  if (target.type === 'folder') {
    /*
     * Папка может оказаться и папкой узла, и корнем строгого пространства.
     * Тогда создавать надо узел, а не вольный файл: иначе `.md` всё равно
     * станет узлом, но без uid, типа и порядка — полуузлом.
     */
    const container = plugin.index.containerFile(target.path);
    const owner = container ? plugin.index.byFilePath(container) : null;
    if (owner) return commandCreateIn(plugin, { type: 'node', uid: owner.uid }, kind);

    const space = plugin.index.spaceFor(target.path);
    if (space && space.mode !== 'off' && normalizePath(space.path) === normalizePath(target.path)) {
      return createAtSpaceRoot(plugin, space.path, kind);
    }
    return createInFolder(plugin, target.path);
  }

  const parent = target.type === 'node' ? plugin.index.get(target.uid) : null;
  if (target.type === 'node' && !parent) return;

  const spacePath = parent ? parent.spacePath : await pickSpace(plugin);
  if (!spacePath) return;
  if (!parent) return createAtSpaceRoot(plugin, spacePath, kind);

  const schema = plugin.index.schemaFor(spacePath);
  const childType = schema.allowedChildType(parent.typeName);
  if (!childType) {
    new Notice(
      `«${schema.level(parent.typeName)?.label ?? parent.typeName}» не может иметь детей по схеме`,
      5000,
    );
    return;
  }
  const level = schema.level(childType);
  const kinds = level?.allowedKinds ?? ['note'];

  const answer = await askCreate(plugin.app, {
    location: plugin.index.breadcrumbs(parent.uid).map((n) => n.title).join(' › '),
    levelIcon: level?.icon ?? 'file-text',
    allowed: allowedForKind(kind, kinds, schema.allowedChildType(childType) !== null),
    previewPath: (draft) => previewPath(plugin, spacePath, parent, draft),
    isTaken: (draft) => pathTaken(plugin, previewPath(plugin, spacePath, parent, draft)),
  });
  if (!answer) return;

  if (answer.what === 'folder') {
    return createFolderUnder(plugin, parent, answer.title, {
      icon: answer.icon,
      description: answer.description,
      label: answer.label,
      titleColor: answer.titleColor,
      labelOwn: answer.labelOwn,
    });
  }

  await plugin.runOp(async () => {
    const created = await createChild(plugin.ops(), parent, toSpec(answer));
    // «Узел» отличается от «Документа» ровно одним: своей папкой сразу,
    // а не тогда, когда в него что-нибудь положат.
    const node = answer.what === 'node' ? await promote(plugin.ops(), created) : created;
    if (plugin.settings.generateChildrenBlock) await refreshChildrenBlocks(plugin.ops(), node);
    for (const view of plugin.views()) view.revealPath(node.path);
    await openNode(plugin, node);
    return node;
  }, answer.what === 'node' ? `Создан узел «${answer.title}»` : `Создан документ «${answer.title}»`);
}

/** Узел верхнего уровня пространства. */
async function createAtSpaceRoot(plugin: NeuroStructurePlugin, spacePath: string, kind?: NodeKind): Promise<void> {
  const schema = plugin.index.schemaFor(spacePath);
  const level = schema.levelAt(0);
  const kinds = level?.allowedKinds ?? ['note'];

  const answer = await askCreate(plugin.app, {
    location: spacePath,
    levelIcon: level?.icon ?? 'file-text',
    allowed: allowedForKind(kind, kinds, schema.allowedChildType(schema.typeNameAt(0)) !== null),
    previewPath: (draft) => previewPath(plugin, spacePath, null, draft),
    isTaken: (draft) => pathTaken(plugin, previewPath(plugin, spacePath, null, draft)),
  });
  if (!answer) return;

  if (answer.what === 'folder') {
    await plugin.runOp(
      () =>
        createStorageFolder(plugin.ops(), spacePath, answer.title, {
          icon: answer.icon ?? null,
          description: answer.description ?? null,
          label: answer.label ?? null,
          titleColor: answer.titleColor ?? null,
          labelOwn: answer.labelOwn ? true : null,
        }),
      `Создана папка «${answer.title}»`,
    );
    return;
  }

  await plugin.runOp(async () => {
    // Контейнер или лист решает `spec.container` внутри createRoot.
    const node = await createRoot(plugin.ops(), spacePath, toSpec(answer));
    if (plugin.settings.generateChildrenBlock) await refreshChildrenBlocks(plugin.ops(), node);
    for (const view of plugin.views()) view.revealPath(node.path);
    await openNode(plugin, node);
    return node;
  }, `Создан узел «${answer.title}»`);
}

/**
 * Свободный режим внутри папки. Схема сюда не смотрит, `ns-*` не пишутся,
 * порядок не назначается — ровно то, чем Obsidian был до плагина.
 */
async function createInFolder(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  /*
   * Обычная папка прозрачна: узел в ней возможен и присоединится к ближайшему
   * узлу сверху. Саму папку для этого превращать ни во что не нужно.
   */
  const space = plugin.index.spaceFor(folderPath);
  const canBecomeNode = space !== null && space.mode !== 'off';

  /** Путь будущего узла — со своей папкой и числовым префиксом. */
  const nodePreview = (title: string): string => {
    const probe = joinPath(folderPath, 'ns-probe');
    const parent = plugin.index.nearestNodeAbove(probe);
    const siblings = parent ? plugin.index.children(parent.uid) : plugin.index.roots();
    const order = nextOrder(siblings.filter((n) => dirname(n.folderPath ?? n.path) === normalizePath(folderPath)));
    const name = childFileName(title, order, space ? space.numberPrefix : plugin.settings.numberPrefix);
    const folder = joinPath(folderPath, name);
    return joinPath(folder, containerFileName(folder, plugin.settings.indexNaming, plugin.settings.indexFileName));
  };

  const freePreview = (draft: { what: CreateKind; title: string }): string =>
    joinPath(
      folderPath,
      sanitizeFileName(draft.title) + (draft.what === 'folder' ? '' : draft.what === 'canvas' ? '.canvas' : '.md'),
    );
  const preview = (draft: { what: CreateKind; title: string }): string =>
    draft.what === 'node' ? nodePreview(draft.title) : freePreview(draft);

  const answer = await askCreate(plugin.app, {
    location:
      folderPath === ''
        ? 'Корень хранилища — иерархия здесь не действует'
        : canBecomeNode
          ? `${folderPath} — обычная папка внутри пространства`
          : `${folderPath} — свободная папка, иерархия здесь не действует`,
    levelIcon: 'file-text',
    allowed: canBecomeNode ? ['document', 'node', 'canvas', 'folder'] : ['document', 'canvas', 'folder'],
    previewPath: preview,
    isTaken: (draft) => pathTaken(plugin, preview(draft)),
    // Иконку и описание раньше прятали от файла и канваса — считалось, что
    // хранить их негде. Sidecar `fileMeta` появился, ограничение осталось;
    // теперь его нет: в свободном режиме доступно ровно то же, что у узла.
  });
  if (!answer) return;

  /*
   * Узел прямо здесь: саму папку трогать не надо, она прозрачна.
   * Узел присоединится к ближайшему узлу сверху и получит его уровень + 1.
   */
  if (answer.what === 'node') {
    await plugin.runOp(async () => {
      const node = await createNodeIn(plugin.ops(), folderPath, toSpec(answer));
      if (plugin.settings.generateChildrenBlock) await refreshChildrenBlocks(plugin.ops(), node);
      for (const view of plugin.views()) view.revealPath(node.path);
      await openNode(plugin, node);
      return node;
    }, `Создан узел «${answer.title}»`);
    return;
  }

  if (answer.what === 'folder') {
    await plugin.runOp(
      () =>
        createStorageFolder(plugin.ops(), folderPath, answer.title, {
          icon: answer.icon ?? null,
          description: answer.description ?? null,
          label: answer.label ?? null,
          titleColor: answer.titleColor ?? null,
          labelOwn: answer.labelOwn ? true : null,
        }),
      `Создана папка «${answer.title}»`,
    );
    return;
  }

  await plugin.runOp(async () => {
    const path = await createPlainFile(plugin.ops(), folderPath, {
      kind: answer.what === 'canvas' ? 'canvas' : 'note',
      title: answer.title,
      form: answer.form,
    });
    if (answer.label || answer.icon || answer.description || answer.titleColor) {
      await patchFile(plugin.ops(), path, {
        label: answer.label ?? null,
        icon: answer.icon ?? null,
        description: answer.description ?? null,
        titleColor: answer.titleColor ?? null,
        labelOwn: answer.labelOwn ? true : null,
      });
    }
    // Созданное должно быть видно сразу: раскрываем папку и подсвечиваем файл.
    for (const view of plugin.views()) view.revealPath(path);
    const file = plugin.app.vault.getFileByPath(path);
    if (file) await plugin.app.workspace.getLeaf(false).openFile(file);
    return path;
  }, `Создан файл «${answer.title}»`);
}

/**
 * Витрина возможностей одной командой: уровни, оба формата, все типы
 * документа, все метки, свободный режим, код, скрытый файл, теги.
 */
export async function commandSeedDemo(plugin: NeuroStructurePlugin): Promise<void> {
  const space = await pickSpace(plugin);
  if (space === null) return;

  if (demoExists(plugin.ops(), space)) {
    new Notice(`«${DEMO_ROOT}» уже есть в «${space}». Сначала удалите демо.`, 6000);
    return;
  }

  await plugin.runOp(async () => {
    const report = await seedDemo(plugin.ops(), space);
    plugin.index.rebuild();
    // Ищем в этом пространстве: демо в соседнем не должно перехватывать команду.
    const root = demoRoots(plugin.ops(), space)[0];
    if (root) await refreshSubtreeChildrenBlocks(plugin.ops(), root);
    for (const view of plugin.views()) view.revealPath(report.root);
    new Notice(
      `Демо создано в «${report.root}»: узлов ${report.nodes}, папок ${report.folders}, файлов ${report.files}`,
      6000,
    );
  }, '');
}

export async function commandRemoveDemo(plugin: NeuroStructurePlugin): Promise<void> {
  const space = await pickSpace(plugin);
  if (space === null) return;
  await plugin.runOp(async () => {
    const removed = await removeDemo(plugin.ops(), space);
    new Notice(
      removed === 0
        ? `Демо в «${space}» не найдено`
        : `Демо удалено (${removed}) — файлы в корзине vault`,
      4000,
    );
  }, '');
}

/** Пространство для узла верхнего уровня. */
async function pickSpace(plugin: NeuroStructurePlugin): Promise<string | null> {
  const spaces = plugin.index.getConfig().spaces.filter((s) => s.mode !== 'off');
  if (spaces.length === 0) {
    new Notice('Нет ни одного управляемого пространства. Добавьте корень в настройках.', 6000);
    return null;
  }
  if (spaces.length === 1) return spaces[0].path;
  return choose(
    plugin.app,
    'В каком пространстве создать?',
    spaces.map((s) => ({ value: s.path, label: s.path, description: `строгость: ${s.mode}` })),
  );
}

export function commandCreateRoot(plugin: NeuroStructurePlugin): Promise<void> {
  return commandCreateIn(plugin, { type: 'space' });
}

export function commandCreateChild(plugin: NeuroStructurePlugin, parentUid: string, kind?: NodeKind): Promise<void> {
  return commandCreateIn(plugin, { type: 'node', uid: parentUid }, kind);
}

/**
 * Импорт цельного markdown. Разметка заголовками становится вложенностью
 * узлов; там, где схема кончается, разделы возвращаются в текст — контент
 * не теряется ни при каких настройках.
 */
export async function commandImport(plugin: NeuroStructurePlugin, target: CreateTarget): Promise<void> {
  if (target.type === 'folder') {
    new Notice('Импорт работает в иерархии. Выберите узел или корень пространства.', 5000);
    return;
  }
  const parent = target.type === 'node' ? plugin.index.get(target.uid) : null;
  if (target.type === 'node' && !parent) return;
  const spacePath = parent ? parent.spacePath : await pickSpace(plugin);
  if (!spacePath) return;

  const location = parent
    ? plugin.index.breadcrumbs(parent.uid).map((n) => n.title).join(' › ')
    : spacePath;
  const answer = await askImport(plugin.app, location);
  if (!answer) return;

  await plugin.runOp(async () => {
    const result = await importMarkdown(plugin.ops(), {
      plan: answer.plan,
      rootTitle: answer.rootTitle,
      parent,
      spacePath,
    });
    if (plugin.settings.generateChildrenBlock) {
      await refreshSubtreeChildrenBlocks(plugin.ops(), plugin.index.get(result.root.uid) ?? result.root);
    }
    if (result.inlined > 0) {
      new Notice(
        `Схема кончилась: ${result.inlined} раздел(ов) остались текстом внутри узлов, ничего не потеряно.`,
        8000,
      );
    }
    await openNode(plugin, result.root);
    return result.root;
  }, 'Импорт завершён');
}

/**
 * §4.3 — обычная папка внутри узла: вложения, картинки, кодовый проект.
 * `_index.md` она не получает, поэтому узлом не становится.
 */
export async function commandCreateFolder(plugin: NeuroStructurePlugin, parentUid: string): Promise<void> {
  const parent = plugin.index.get(parentUid);
  if (!parent) return;
  const name = await prompt(plugin.app, 'Название папки', '', 'Создать');
  if (!name) return;
  await createFolderUnder(plugin, parent, name, {});
}

async function createFolderUnder(
  plugin: NeuroStructurePlugin,
  parent: HNode,
  name: string,
  // Полный набор украшений окна создания: терять выбранный цвет названия
  // только потому, что папка создаётся под узлом, было бы обидно.
  meta: { icon?: string; description?: string; label?: string; titleColor?: string; labelOwn?: boolean },
): Promise<void> {
  await plugin.runOp(async () => {
    // Папка обязана лежать внутри контейнера, значит лист сперва становится папкой (§7.1).
    const container = parent.folderPath ? parent : await promote(plugin.ops(), parent);
    if (!container.folderPath) throw new NsError('PROMOTE_FAILED', parent.path);
    return createStorageFolder(plugin.ops(), container.folderPath, name, {
      icon: meta.icon ?? null,
      description: meta.description ?? null,
      label: meta.label ?? null,
      titleColor: meta.titleColor ?? null,
      labelOwn: meta.labelOwn ? true : null,
    });
  }, `Создана папка «${name}»`);
}

/** Подпапка внутри уже существующей папки-хранилища. */
export async function commandCreateFolderAt(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  const name = await prompt(plugin.app, 'Название папки', '', 'Создать');
  if (!name) return;
  await plugin.runOp(() => createStorageFolder(plugin.ops(), folderPath, name), `Создана папка «${name}»`);
}

/** Предпросмотр итогового пути — заменяет прежнюю подсказку про уровень схемы. */
function previewPath(
  plugin: NeuroStructurePlugin,
  spacePath: string,
  parent: HNode | null,
  draft: { what: CreateKind; title: string },
): string {
  const space = plugin.index.spaceFor(parent ? parent.path : spacePath);
  const numberPrefix = space ? space.numberPrefix : plugin.settings.numberPrefix;
  // Для корня — только соседи ЭТОГО пространства, как в createRoot: иначе при
  // нескольких пространствах предпросмотр показывал чужой номер.
  const siblings = parent
    ? plugin.index.children(parent.uid)
    : plugin.index.roots().filter((r) => r.spacePath === normalizePath(spacePath));
  const order = nextOrder(siblings);
  const base = parent ? (parent.folderPath ?? stripExtension(parent.path)) : normalizePath(spacePath);

  // Папка номера не получает: она не участвует в порядке узлов.
  const name =
    draft.what === 'folder' ? sanitizeFileName(draft.title) : childFileName(draft.title, order, numberPrefix);
  if (draft.what === 'folder') return joinPath(base, name);
  if (draft.what === 'canvas') return joinPath(base, `${name}.canvas`);

  // Своя папка — только у узла. Документ остаётся листом на любом уровне.
  const asContainer = draft.what === 'node';
  if (!asContainer) return joinPath(base, `${name}.md`);
  const folder = joinPath(base, name);
  return joinPath(folder, containerFileName(folder, plugin.settings.indexNaming, plugin.settings.indexFileName));
}

function pathTaken(plugin: NeuroStructurePlugin, path: string): boolean {
  return plugin.app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
}

async function openNode(plugin: NeuroStructurePlugin, node: HNode | null): Promise<void> {
  if (!node) return;
  const file = plugin.app.vault.getFileByPath(node.path);
  if (file) await plugin.app.workspace.getLeaf(false).openFile(file);
}

/**
 * Что предложить в окне создания. `kind`, заданный пунктом меню, сужает
 * список до одного варианта; иначе решает схема уровня плюс папка.
 */
function allowedForKind(
  kind: NodeKind | undefined,
  levelKinds: NodeKind[],
  canHaveChildren: boolean,
): CreateKind[] {
  if (kind === 'canvas') return ['canvas'];
  if (kind === 'note') return canHaveChildren ? ['document', 'node'] : ['document'];

  const out: CreateKind[] = ['document'];
  // «Узел» предлагаем только там, где схема разрешает следующий уровень:
  // обещать вложенность, которой не будет, хуже, чем не предлагать её вовсе.
  if (canHaveChildren) out.push('node');
  if (levelKinds.includes('canvas')) out.push('canvas');
  out.push('folder');
  return out;
}

/** Ответ окна создания → спецификация узла для ops. */
function toSpec(answer: CreateResult): NodeSpec {
  return {
    // «Узел» — со своей папкой, «Документ» — лист. Единое правило на всех
    // уровнях, включая верхний: раньше наверху документ молча становился папкой.
    // Для ребёнка `container` игнорируется — там ту же роль играет promote в
    // вызывающем потоке; поле честно описано в NodeSpec.
    container: answer.what === 'node',
    kind: answer.what === 'canvas' ? 'canvas' : 'note',
    titleColor: answer.titleColor ?? null,
    labelOwn: answer.labelOwn ? true : null,
    title: answer.title,
    form: answer.form,
    icon: answer.icon ?? null,
    description: answer.description ?? null,
    label: answer.label ?? null,
  };
}

function stripExtension(path: string): string {
  return joinPath(dirname(path), stem(path));
}
