/**
 * «Мягкие» свойства из UI: иконки, метки, описания, тип документа, порядок
 * строк и единое окно свойств.
 *
 * Запись идёт туда, где у этого вида объектов есть место: узлу — во
 * frontmatter, папке и обычному файлу — в реестр `.neuro/meta.json`.
 */
import { Notice, normalizePath } from 'obsidian';
import type NeuroStructurePlugin from '../main';
import type { CreateTarget } from '../main';
import { NsError } from '../model/types';
import { labelTitle } from '../model/labels';
import { DEFAULT_SORT, isSortMode, sortLabel } from '../model/sort';
import { CANVAS_ICON, DOC_FORMS, FOLDER_ICON, formIcon, type DocFormName } from '../model/forms';
import { patchFile, patchFolder, patchNode } from '../ops/meta';
import { renameFolderNode } from '../ops/container-name';
import { basename, dirname, extname, isVaultRoot, joinPath, stem } from '../util/paths';
import { choose, prompt } from '../ui/prompt-modal';
import { defaultIconLabel, pickIcon } from '../ui/icon-picker';
import { askProperties } from '../ui/properties-modal';
import { formLabel } from '../ui/create-modal';

/** Сменить иконку узла, не трогая ни его уровень, ни тип документа. */
export async function commandChangeIcon(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  const level = plugin.index.schemaFor(node.spacePath).level(node.typeName);
  const fallback =
    node.kind === 'canvas' ? CANVAS_ICON : (formIcon(node.form) ?? level?.icon ?? 'file-text');

  const chosen = await pickIcon(
    plugin.app,
    node.icon,
    fallback,
    defaultIconLabel({ what: node.kind === 'canvas' ? 'canvas' : 'document', form: node.form }),
  );
  if (chosen === undefined) return; // окно закрыли

  await plugin.runOp(
    () => patchNode(plugin.ops(), node, { icon: chosen }),
    chosen === null ? 'Вернулась иконка по умолчанию' : `Иконка: ${chosen}`,
  );
}

/** Иконка папки-хранилища: хранится в sidecar, у папки нет frontmatter. */
export async function commandChangeFolderIcon(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  const storage = plugin.index.storageAt(folderPath);
  const chosen = await pickIcon(plugin.app, storage?.icon, FOLDER_ICON, defaultIconLabel({ what: 'folder' }));
  if (chosen === undefined) return;
  await plugin.runOp(
    () => patchFolder(plugin.ops(), folderPath, { icon: chosen }),
    chosen === null ? 'Вернулась иконка по умолчанию' : `Иконка: ${chosen}`,
  );
}

/**
 * Иконка и описание обычного файла.
 *
 * Тоже sidecar: во frontmatter свободного файла плагину писать нечего —
 * он должен остаться таким, каким был бы без плагина.
 */
export async function commandSetFileIcon(plugin: NeuroStructurePlugin, path: string): Promise<void> {
  const current = plugin.meta.get(path)?.icon;
  const chosen = await pickIcon(plugin.app, current, 'file', 'по расширению файла');
  if (chosen === undefined) return;
  await plugin.runOp(
    () => patchFile(plugin.ops(), path, { icon: chosen }),
    chosen === null ? 'Вернулась иконка по умолчанию' : `Иконка: ${chosen}`,
  );
}

export async function commandSetFileDescription(plugin: NeuroStructurePlugin, path: string): Promise<void> {
  const current = plugin.meta.get(path)?.description ?? '';
  const next = await prompt(plugin.app, 'Описание файла', current, 'Сохранить');
  if (next === null) return;
  await plugin.runOp(
    () => patchFile(plugin.ops(), path, { description: next }),
    next.trim() === '' ? 'Описание убрано' : 'Описание сохранено',
  );
}

/** Метка узла: цветная точка в дереве. Пусто — точки нет вовсе. */
export async function commandSetLabel(plugin: NeuroStructurePlugin, uid: string, color: string | null): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  await plugin.runOp(
    () => patchNode(plugin.ops(), node, { label: color }),
    color ? `Метка: ${labelTitle(color)}` : 'Метка снята',
  );
}

/**
 * Порядок строк для одного уровня. `null` возвращает уровень к умолчанию.
 *
 * Сортировка хранится рядом с папкой и действует только на её прямое
 * содержимое: выбор в одном месте не должен перетряхивать всё дерево.
 */
/**
 * Порядок строк.
 *
 * Корень — это и есть общая настройка, а не «ещё один уровень со своим
 * порядком». Пока он писался в реестр отдельной записью, эта запись навсегда
 * перекрывала выбор в настройках: человек менял значение в настройках, и
 * ничего не происходило.
 */
export async function commandSetSort(plugin: NeuroStructurePlugin, scope: string, mode: string | null): Promise<void> {
  if (isVaultRoot(scope)) {
    plugin.settings.sortMode = isSortMode(mode) ? mode : DEFAULT_SORT;
    plugin.meta.remove('');
    await plugin.persist();
    plugin.requestRender();
    new Notice(`Порядок по умолчанию: ${sortLabel(plugin.settings.sortMode)}`, 3000);
    return;
  }

  await plugin.runOp(
    () => patchFolder(plugin.ops(), scope, { sort: mode }),
    mode && isSortMode(mode) ? `Порядок: ${sortLabel(mode)}` : 'Порядок как по умолчанию',
  );
  plugin.requestRender();
}

/** Папки и узлы, у которых задан свой порядок. */
export function ownSortScopes(plugin: NeuroStructurePlugin): string[] {
  return plugin.meta.paths().filter((path) => path !== '' && isSortMode(plugin.meta.get(path)?.sort));
}

/** Снять персональный порядок со всех уровней разом. */
export async function commandResetAllSorts(plugin: NeuroStructurePlugin): Promise<void> {
  const scopes = ownSortScopes(plugin);
  if (scopes.length === 0) {
    new Notice('Своего порядка нет ни у одной папки', 3000);
    return;
  }
  for (const scope of scopes) plugin.meta.patch(scope, { sort: null });
  await plugin.persist();
  plugin.index.rebuild();
  plugin.requestRender();
  new Notice(`Свой порядок снят: ${scopes.length}`, 4000);
}

/** Метка обычного файла — рядом с ним, чтобы сам файл остался чистым. */
export async function commandSetFileLabel(plugin: NeuroStructurePlugin, path: string, color: string | null): Promise<void> {
  await plugin.runOp(
    () => patchFile(plugin.ops(), path, { label: color }),
    color ? `Метка: ${labelTitle(color)}` : 'Метка снята',
  );
}

/** Метка папки — хранится в sidecar и остаётся за ней. */
export async function commandSetFolderLabel(plugin: NeuroStructurePlugin, folderPath: string, color: string | null): Promise<void> {
  await plugin.runOp(
    () => patchFolder(plugin.ops(), folderPath, { label: color }),
    color ? `Метка: ${labelTitle(color)}` : 'Метка снята',
  );
}

/** Короткое описание — то, что видно в дереве при наведении. */
export async function commandEditDescription(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  const next = await prompt(plugin.app, 'Описание узла', node.description ?? '', 'Сохранить');
  if (next === null) return;
  await plugin.runOp(
    () => patchNode(plugin.ops(), node, { description: next }),
    next.trim() === '' ? 'Описание убрано' : 'Описание сохранено',
  );
}

export async function commandEditFolderDescription(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  const storage = plugin.index.storageAt(folderPath);
  const next = await prompt(plugin.app, 'Описание папки', storage?.description ?? '', 'Сохранить');
  if (next === null) return;
  await plugin.runOp(
    () => patchFolder(plugin.ops(), folderPath, { description: next }),
    next.trim() === '' ? 'Описание убрано' : 'Описание сохранено',
  );
}

/**
 * Сменить тип документа. Уровень при этом не меняется: тип — про содержимое,
 * уровень — про положение в дереве.
 */
export async function commandChangeForm(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node || node.kind === 'canvas') return;

  const picked = await choose<DocFormName>(
    plugin.app,
    'Тип документа',
    DOC_FORMS.map((f) => ({ value: f.name, label: f.label, description: f.hint })),
  );
  if (!picked) return;

  await plugin.runOp(
    () => patchNode(plugin.ops(), node, { form: picked }),
    `Тип: ${formLabel(picked)}`,
  );
}

/**
 * Одно окно свойств для любого объекта дерева.
 *
 * Раньше имя, описание, иконка и цвета правились четырьмя разными диалогами.
 * Здесь всё сразу, с предпросмотром строки, и запись идёт туда, где у этого
 * вида объектов вообще есть место: узлу — во frontmatter, папке и обычному
 * файлу — в реестр.
 */
export async function commandProperties(plugin: NeuroStructurePlugin, target: CreateTarget): Promise<void> {
  if (target.type === 'node') return nodeProperties(plugin, target.uid);
  if (target.type === 'folder') return pathProperties(plugin, target.path, true);
  return undefined;
}

async function nodeProperties(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;

  const schema = plugin.index.schemaFor(node.spacePath);
  const level = schema.level(node.typeName);
  const currentName = node.folderPath ? basename(node.folderPath) : stem(node.path);

  const answer = await askProperties(plugin.app, {
    title: 'Свойства узла',
    subtitle: `${node.path} · ${level?.label ?? node.typeName}`,
    fallbackIcon: level?.icon ?? 'file-text',
    value: {
      name: currentName,
      description: node.description ?? '',
      icon: node.icon,
      label: node.label,
      titleColor: node.titleColor,
      labelOwn: node.labelOwn === true,
    },
  });
  if (!answer) return;

  // Сперва «мягкие» свойства: переименование меняет путь, и узел пришлось бы
  // перечитывать. Порядок ровно поэтому такой, а не наоборот.
  await plugin.runOp(
    () =>
      patchNode(plugin.ops(), node, {
        description: answer.description,
        icon: answer.icon ?? null,
        label: answer.label ?? null,
        titleColor: answer.titleColor ?? null,
        labelOwn: answer.labelOwn ? true : null,
      }),
    '',
  );

  if (answer.name && answer.name !== currentName) await renameNodeTo(plugin, node.uid, answer.name);
  new Notice('Свойства сохранены', 2500);
}

/** Свойства папки или обычного файла: всё хранится в реестре. */
async function pathProperties(plugin: NeuroStructurePlugin, path: string, isFolder: boolean): Promise<void> {
  const meta = plugin.meta.get(normalizePath(path));
  const storage = isFolder ? plugin.index.storageAt(path) : null;
  const currentName = isFolder ? basename(path) : stem(path);

  const answer = await askProperties(plugin.app, {
    title: isFolder ? 'Свойства папки' : 'Свойства файла',
    subtitle: path,
    fallbackIcon: isFolder ? FOLDER_ICON : 'file',
    value: {
      name: currentName,
      description: storage?.description ?? meta?.description ?? '',
      icon: storage?.icon ?? meta?.icon,
      label: storage?.label ?? meta?.label,
      titleColor: storage?.titleColor ?? meta?.titleColor,
      labelOwn: (storage?.labelOwn ?? (meta?.labelOwn === 'true')) === true,
    },
  });
  if (!answer) return;

  const patch = {
    description: answer.description,
    icon: answer.icon ?? null,
    label: answer.label ?? null,
    titleColor: answer.titleColor ?? null,
    labelOwn: answer.labelOwn ? true : null,
  };
  await plugin.runOp(
    () => (isFolder ? patchFolder(plugin.ops(), path, patch) : patchFile(plugin.ops(), path, patch)),
    '',
  );

  if (answer.name && answer.name !== currentName) await renamePathTo(plugin, path, answer.name, isFolder);
  new Notice('Свойства сохранены', 2500);
}

/** Свойства обычного файла — отдельный вход из меню строки. */
export async function commandFileProperties(plugin: NeuroStructurePlugin, path: string): Promise<void> {
  await pathProperties(plugin, path, false);
}

/** Переименование узла: папка и файл-узел идут вместе и в правильном порядке. */
async function renameNodeTo(plugin: NeuroStructurePlugin, uid: string, next: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  await plugin.runOp(async () => {
    const parentDir = dirname(node.folderPath ?? node.path);
    if (node.folderPath) {
      const from = node.folderPath;
      const container = await renameFolderNode(plugin.ops(), from, joinPath(parentDir, next));
      plugin.rememberMove(`Переименование «${basename(from)}»`, from, joinPath(parentDir, next));
      return plugin.index.byFilePath(container);
    }
    const target = plugin.app.vault.getFileByPath(node.path);
    if (!target) throw new NsError('FILE_NOT_FOUND', node.path);
    const dest = joinPath(parentDir, `${next}${node.kind === 'canvas' ? '.canvas' : '.md'}`);
    // §15.9 — именно fileManager.renameFile: он чинит [[ссылки]] во всём vault.
    await plugin.lock.withSuppressed(() => plugin.app.fileManager.renameFile(target, dest));
    plugin.index.moveUidHint(node.path, dest);
    plugin.index.touch(node.path);
    plugin.index.touch(dest);
    return plugin.index.byFilePath(dest);
  }, '');
}

/** Переименование папки или обычного файла. */
async function renamePathTo(plugin: NeuroStructurePlugin, path: string, next: string, isFolder: boolean): Promise<void> {
  const item = plugin.app.vault.getAbstractFileByPath(normalizePath(path));
  if (!item) return;
  const ext = isFolder ? '' : extname(path);
  const dest = joinPath(dirname(path), `${next}${ext}`);
  if (plugin.app.vault.getAbstractFileByPath(dest)) {
    new Notice(`«${next}» уже существует`, 4000);
    return;
  }
  await plugin.runOp(async () => {
    // Как и все свои записи — под подавлением: иначе guard принимает
    // собственное переименование за чужое и гонит его через onMoved.
    await plugin.lock.withSuppressed(() => plugin.app.fileManager.renameFile(item, dest));
    plugin.rememberMove(`Переименование «${basename(path)}»`, normalizePath(path), normalizePath(dest));
    plugin.index.touch(dirname(path));
    plugin.index.touch(normalizePath(dest));
    return dest;
  }, '');
}
