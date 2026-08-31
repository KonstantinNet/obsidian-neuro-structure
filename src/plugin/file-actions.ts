/**
 * Файловые действия из UI: удаление в свою корзину, отмена, переименование,
 * перенос «как в проводнике», превращение папка ⇄ узел, приём внешних файлов.
 *
 * Все записи в vault — внутри MutationLock; перемещения и переименования —
 * только через `fileManager.renameFile`, он чинит [[ссылки]] во всём vault.
 */
import { Notice, TFolder, normalizePath, type TAbstractFile } from 'obsidian';
import type NeuroStructurePlugin from '../main';
import { NsError } from '../model/types';
import { adoptNode } from '../ops/meta';
import { restoreItems, trashItems } from '../ops/trash';
import { noteBody } from '../ops/create';
import { convertFolderToNode, convertNodeToStorage } from '../ops/promote';
import { syncMirror } from '../ops/move';
import { nextOrder, nudge } from '../ops/reorder';
import { renameFolderNode } from '../ops/container-name';
import { uniquePath } from '../ops/context';
import { choose, confirmAction, prompt } from '../ui/prompt-modal';
import { basename, dirname, extname, isInside, joinPath, plural, sanitizeFileName, stem } from '../util/paths';

/**
 * Перенос файла или папки без правил иерархии — «как в проводнике».
 * Используется, когда тащат обычный файл или папку-хранилище: схема к ним
 * не применяется, но ссылки чинить всё равно надо.
 */
export async function movePlain(plugin: NeuroStructurePlugin, sourcePath: string, targetFolder: string, adopt = false): Promise<boolean> {
  const source = plugin.app.vault.getAbstractFileByPath(normalizePath(sourcePath));
  if (!source) return false;
  const dest = joinPath(targetFolder, basename(sourcePath));
  if (normalizePath(dest) === normalizePath(sourcePath)) return false;
  if (plugin.app.vault.getAbstractFileByPath(dest)) {
    new Notice(`В «${basename(targetFolder)}» уже есть «${basename(sourcePath)}»`, 5000);
    return false;
  }
  try {
    await plugin.lock.withSuppressed(() => plugin.app.fileManager.renameFile(source, dest));
    rememberMove(plugin, `Перенос «${basename(sourcePath)}»`, normalizePath(sourcePath), normalizePath(dest));
    plugin.index.touch(sourcePath);
    plugin.index.touch(dest);
    // Файл попал в папку узла и сам стал узлом — дописываем служебные поля,
    // иначе останется полуузел с временным uid и без порядка.
    if (adopt && plugin.index.byFilePath(dest)) await adoptNode(plugin.ops(), dest);
    plugin.requestRender();
    return true;
  } catch (err) {
    new Notice(`Не удалось перенести: ${(err as Error).message}`, 6000);
    return false;
  }
}

/**
 * Удаление одного объекта или пачки — как в проводнике Obsidian.
 *
 * Через `fileManager.trashFile`, если он есть: только он уважает настройку
 * «Удалённые файлы» (системная корзина / `.trash` внутри vault / насовсем).
 * Собственный `vault.trash` этой настройки не знает и всегда решает за
 * человека, поэтому он — только запасной путь.
 *
 * Вложенное не удаляем дважды: если в списке есть и папка, и файл внутри неё,
 * файл уйдёт вместе с папкой, а повторное обращение упало бы с ошибкой.
 */
export async function commandDelete(plugin: NeuroStructurePlugin, paths: string[]): Promise<number> {
  const items = paths
    .map((p) => plugin.app.vault.getAbstractFileByPath(normalizePath(p)))
    .filter((f): f is TAbstractFile => f !== null)
    .filter((f, _i, all) => !all.some((other) => other !== f && isInside(other.path, f.path)));
  if (items.length === 0) return 0;

  const folders = items.filter((f) => f instanceof TFolder).length;
  const what =
    items.length === 1
      ? `«${basename(items[0].path)}»`
      : `${items.length} ${plural(items.length, 'объект', 'объекта', 'объектов')}`;
  const note = folders > 0 ? ' Папки удаляются вместе с содержимым.' : '';
  const confirmed = await confirmAction(
    plugin.app,
    'Удалить?',
    `Будет удалено: ${what}.${note} Вернуть можно командой «Отменить последнее действие».`,
    'Удалить',
  );
  if (!confirmed) return 0;

  const moved = await trashItems(plugin.ops(), items);
  // По префиксу и только после снимка в `TrashedItem`: отмена вернёт файлы
  // вместе с метками, иконками и описаниями — и своих, и вложенных.
  for (const item of moved) plugin.meta.removeSubtree(normalizePath(item.from));

  await plugin.persist();
  plugin.index.rebuild();
  plugin.requestRender();

  if (moved.length > 0) {
    const label =
      moved.length === 1
        ? `Удалено: «${basename(moved[0].from)}»`
        : `Удалено: ${moved.length} ${plural(moved.length, 'объект', 'объекта', 'объектов')}`;
    plugin.undoStack.push(label, async () => {
      const back = await restoreItems(plugin.ops(), moved);
      plugin.index.rebuild();
      plugin.requestRender();
      new Notice(back === 0 ? 'Возвращать оказалось нечего' : `Возвращено: ${back}`, 4000);
    });
  }

  new Notice(
    moved.length === 1 ? 'Удалено — можно отменить' : `Удалено объектов: ${moved.length} — можно отменить`,
    4000,
  );
  return moved.length;
}

/**
 * Отмена последнего действия с файлами.
 *
 * Obsidian отменяет правки текста, но не перемещение, переименование и
 * удаление: промахнулся папкой — возвращай руками. Стек держит обратное
 * действие для каждой операции, как в IDE.
 */
export async function commandUndo(plugin: NeuroStructurePlugin): Promise<void> {
  const next = plugin.undoStack.peek();
  if (!next) {
    new Notice('Отменять нечего', 3000);
    return;
  }
  try {
    const label = await plugin.undoStack.undo();
    new Notice(label ? `Отменено: ${label}` : 'Отменено', 4000);
  } catch (err) {
    console.error('[neuro-structure] отмена не удалась', err);
    new Notice(`Отменить не удалось: ${(err as Error).message}`, 6000);
  }
}

/**
 * Запомнить переезд, чтобы его можно было отменить.
 *
 * Зовётся из всех мест, меняющих путь по воле человека: перетаскивание,
 * перемещение через окно, переименование.
 */
export function rememberMove(plugin: NeuroStructurePlugin, label: string, from: string, to: string): void {
  if (from === to) return;
  plugin.undoStack.push(label, async () => {
    const item = plugin.app.vault.getAbstractFileByPath(normalizePath(to));
    if (!item) throw new NsError('FILE_NOT_FOUND', to);
    if (item instanceof TFolder && plugin.index.containerFile(normalizePath(to))) {
      /*
       * Папка-узел: файл-контейнер обязан ехать вместе с папкой («сперва
       * файл, потом папка»). Голый renameFile оставлял внутри файл с новым
       * именем — папка переставала быть контейнером, узел исчезал из дерева.
       */
      await renameFolderNode(plugin.ops(), normalizePath(to), from);
    } else {
      await plugin.lock.withSuppressed(() => plugin.app.fileManager.renameFile(item, from));
    }
    plugin.index.touch(to);
    plugin.index.touch(from);
    plugin.index.rebuild();
    plugin.requestRender();
  });
}

/**
 * Переименование узла: папка и файл-узел идут вместе и в правильном порядке.
 * Единая точка для меню «Переименовать» и окна свойств — пока копии жили
 * порознь, отмена и санация имени были то там, то тут.
 */
export async function renameNodeTo(
  plugin: NeuroStructurePlugin,
  uid: string,
  rawNext: string,
  successMessage = '',
): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  // Пути создания имена санируют — переименование не должно быть лазейкой
  // для `/` и `#` в имени.
  const next = sanitizeFileName(rawNext);
  const currentName = node.folderPath ? basename(node.folderPath) : stem(node.path);
  if (!next || next === currentName) return;

  await plugin.runOp(async () => {
    const parentDir = dirname(node.folderPath ?? node.path);

    if (node.folderPath) {
      // Папка и файл-узел внутри переименовываются вместе: сперва файл,
      // иначе папка на миг перестаёт быть контейнером.
      const from = node.folderPath;
      const dest = joinPath(parentDir, next);
      const container = await renameFolderNode(plugin.ops(), from, dest);
      rememberMove(plugin, `Переименование «${basename(from)}»`, from, dest);
      return plugin.index.byFilePath(container);
    }

    const target = plugin.app.vault.getFileByPath(node.path);
    if (!target) throw new NsError('FILE_NOT_FOUND', node.path);
    const dest = joinPath(parentDir, `${next}${node.kind === 'canvas' ? '.canvas' : '.md'}`);
    // §15.9 — именно fileManager.renameFile: он чинит [[ссылки]] во всём vault.
    await plugin.lock.withSuppressed(() => plugin.app.fileManager.renameFile(target, dest));
    rememberMove(plugin, `Переименование «${basename(node.path)}»`, node.path, dest);
    plugin.index.moveUidHint(node.path, dest);
    plugin.index.touch(node.path);
    plugin.index.touch(dest);
    return plugin.index.byFilePath(dest);
  }, successMessage);
}

/** Переименование папки или обычного файла — всё, у чего нет файла-узла. */
export async function renamePathTo(
  plugin: NeuroStructurePlugin,
  path: string,
  rawNext: string,
  isFolder: boolean,
): Promise<void> {
  const item = plugin.app.vault.getAbstractFileByPath(normalizePath(path));
  if (!item) return;
  const next = sanitizeFileName(rawNext);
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
    rememberMove(plugin, `Переименование «${basename(path)}»`, normalizePath(path), normalizePath(dest));
    plugin.index.touch(dirname(path));
    plugin.index.touch(normalizePath(dest));
    return dest;
  }, '');
}

export async function commandRename(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  const currentName = node.folderPath ? basename(node.folderPath) : stem(node.path);
  const next = await prompt(plugin.app, 'Новое имя', currentName, 'Переименовать');
  if (!next || next === currentName) return;
  await renameNodeTo(plugin, uid, next, `Переименовано в «${sanitizeFileName(next)}»`);
}

export async function commandNudge(plugin: NeuroStructurePlugin, uid: string, delta: number): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  await plugin.runOp(() => nudge(plugin.ops(), node, delta), '');
}

/**
 * §4.3 — «Превратить в узел».
 *
 * Если папка лежит внутри обычной папки, узлом она стать не может, пока
 * узлами не станут все звенья выше (ADR-9). Раньше плагин молча создавал
 * `_index.md` и рапортовал об успехе, которого не было; теперь он честно
 * показывает, что именно придётся превратить, и спрашивает.
 */
export async function commandToNode(plugin: NeuroStructurePlugin, folderPath: string): Promise<void> {
  const plan = plugin.index.containerPlan(folderPath);
  if (!plan) {
    new Notice(
      'Папка вне управляемого пространства. Сделайте пространством её саму ' +
        'или папку выше — пункт «Сделать пространством» в меню папки.',
      7000,
    );
    return;
  }

  const schema = plugin.index.schemaFor(plugin.index.spaceFor(folderPath)?.path ?? '');
  if (!schema.depthAllowed(plan.depth)) {
    new Notice(
      `Глубина ${plan.depth + 1} выходит за пределы схемы (${schema.levels.length} уровней).`,
      6000,
    );
    return;
  }

  let includeAncestors = false;
  if (plan.missing.length > 0) {
    const names = plan.missing.map((m) => basename(m.path)).join(' → ');
    const answer = await choose<'chain' | 'cancel'>(plugin.app, 'Цепочка узлов прервана', [
      {
        value: 'chain',
        label: `Превратить вместе с: ${names}`,
        description: 'узел достижим только по непрерывной цепочке от корня пространства',
      },
      { value: 'cancel', label: 'Отмена', description: 'оставить как есть' },
    ]);
    if (answer !== 'chain') return;
    includeAncestors = true;
  }

  await plugin.runOp(async () => {
    const created = await convertFolderToNode(
      plugin.ops(),
      folderPath,
      ({ typeName, title, uid }) => noteBody({ uid, type: typeName, order: 10, parentUid: null, title }),
      { includeAncestors },
    );
    // Родитель известен только после реиндексации — дописываем зеркало (§4.2).
    const node = plugin.index.byFilePath(created);
    if (!node) throw new NsError('CONVERT_FAILED', folderPath);
    // Порядок — в конец соседей: жёсткая «десятка» из buildBody ставила бы
    // свежепревращённую папку поверх первого узла уровня.
    const order = nextOrder(plugin.index.siblings(node.uid));
    await syncMirror(plugin.ops(), node.path, node.parentUid, order);
    await repairChildMirrors(plugin, node.uid);
    return node;
  }, 'Папка превращена в узел');
}

/**
 * Чинит зеркало `ns-parent` у детей, если оно разошлось с путём.
 *
 * Нужно, когда узлом стала папка, внутри которой уже лежали файлы с чужим
 * `ns-parent` — например, оставшиеся от прежнего узла. Правим только то,
 * что индекс сам пометил как расхождение (§4.2).
 */
async function repairChildMirrors(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  for (const child of plugin.index.children(uid)) {
    if (child.kind !== 'note') continue;
    if (!child.violations.some((v) => v.code === 'PARENT_MISMATCH')) continue;
    await syncMirror(plugin.ops(), child.path, child.parentUid, child.order);
  }
}

/** §4.3 — обратная операция. Детей не трогаем; файл-узел можно вернуть отменой. */
export async function commandToStorage(plugin: NeuroStructurePlugin, uid: string): Promise<void> {
  const node = plugin.index.get(uid);
  if (!node) return;
  await plugin.runOp(async () => {
    const moved = await convertNodeToStorage(plugin.ops(), node);
    if (moved.length > 0) {
      plugin.undoStack.push(`Узел «${node.title}» → хранилище`, async () => {
        await restoreItems(plugin.ops(), moved);
        plugin.index.rebuild();
        plugin.requestRender();
      });
    }
    return moved;
  }, 'Узел превращён в хранилище — можно отменить');
}

/**
 * Приём файлов, перетащенных из системы. Копируются как есть, включая
 * двоичные: заметочник должен уметь принять картинку и pdf так же просто,
 * как это делает проводник.
 */
export async function importExternalFiles(plugin: NeuroStructurePlugin, files: File[], targetFolder: string): Promise<number> {
  let added = 0;
  for (const file of files) {
    const dest = uniquePath(plugin.app, joinPath(targetFolder, sanitizeFileName(file.name)));
    try {
      const data = await file.arrayBuffer();
      await plugin.lock.withSuppressed(() => plugin.app.vault.createBinary(dest, data));
      added++;
    } catch (err) {
      new Notice(`Не удалось добавить «${file.name}»: ${(err as Error).message}`, 6000);
    }
  }
  if (added > 0) {
    plugin.index.touch(targetFolder);
    plugin.requestRender();
  }
  return added;
}

