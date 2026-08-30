/**
 * §7.4 — переподчинение. Единственное место, где вообще возможен разговор
 * про цикл, и проверка занимает четыре сравнения (ADR-1).
 */
import type { TFile } from 'obsidian';
import type { HNode, Verdict } from '../model/types';
import { NsError, ok, violation } from '../model/types';
import { canMove } from '../model/schema';
import { basename, joinPath, normalizePath, stem } from '../util/paths';
import { exists, getFile, uniqueFolderPath, uniquePath, type OpsContext } from './context';
import { renameFolderNode, syncContainerName } from './container-name';
import { promote } from './promote';
import { nextOrder, withNumberPrefix } from './reorder';

/** Проверка без побочных эффектов — ей же пользуется MoveModal, чтобы не показывать лишнее. */
export function checkMove(ctx: OpsContext, node: HNode, newParent: HNode): Verdict {
  const schema = ctx.index.schemaFor(newParent.spacePath);
  const space = ctx.index.spaceFor(newParent.path);
  return canMove(ctx.index, schema, node, newParent, {
    canvasContainer: space ? space.canvasContainer : ctx.settings.canvasCanBeContainer,
  });
}

/**
 * §16.4 — единая точка перемещения для конвейера разбора и UI.
 * Возвращает вердикт, не бросает: ИИ не должен штатно создавать нарушения,
 * которые guard будет штатно откатывать.
 */
export async function moveNode(ctx: OpsContext, node: HNode, newParent: HNode): Promise<Verdict> {
  const verdict = checkMove(ctx, node, newParent);
  if (!verdict.ok) return verdict;

  let container = newParent;
  if (!container.folderPath) {
    try {
      container = await promote(ctx, newParent);
    } catch (err) {
      return violation('PARENT_IS_LEAF_TYPE', `Не удалось сделать родителя контейнером: ${(err as Error).message}`, newParent.path);
    }
  }
  if (!container.folderPath) return violation('PARENT_IS_LEAF_TYPE', 'Родитель не стал контейнером', newParent.path);

  const space = ctx.index.spaceFor(container.path);
  const numberPrefix = space ? space.numberPrefix : ctx.settings.numberPrefix;
  const order = nextOrder(ctx.index.children(container.uid));

  const currentName = node.folderPath ? basename(node.folderPath) : stem(node.path);
  const nextName = withNumberPrefix(currentName, order, numberPrefix);

  // `uniquePath`/`uniqueFolderPath` уже гарантируют свободный путь.
  let dest: string;
  if (node.folderPath) {
    dest = uniqueFolderPath(ctx.app, joinPath(container.folderPath, nextName));
  } else {
    const ext = node.kind === 'canvas' ? '.canvas' : '.md';
    dest = uniquePath(ctx.app, joinPath(container.folderPath, `${nextName}${ext}`));
  }

  const oldPath = node.path;

  // Obsidian перенесёт всё поддерево и починит ссылки.
  let newNodePath: string;
  if (node.folderPath) {
    // Внутри — сперва файл, потом папка: иначе узел на миг теряет контейнер.
    newNodePath = await renameFolderNode(ctx, node.folderPath, dest);
  } else {
    await ctx.lock.withSuppressed(async () => {
      await ctx.app.fileManager.renameFile(getFile(ctx.app, node.path), dest);
    });
    newNodePath = dest;
  }
  ctx.index.moveUidHint(oldPath, newNodePath);

  if (node.kind === 'canvas') {
    /*
     * Запись могла уже переехать сама: обработчик `rename` переносит sidecar
     * по новому пути. Поэтому смотрим в оба места и не теряем иконку с меткой,
     * если нас опередили.
     */
    const meta = ctx.meta.get(newNodePath) ?? ctx.meta.get(oldPath);
    ctx.meta.remove(oldPath);
    ctx.meta.set(newNodePath, { ...(meta ?? { uid: node.uid }), order });
    await ctx.persist();
  } else {
    /*
     * Индекс обязан узнать о переносе ДО syncMirror: в живом Obsidian событие
     * rename приходит асинхронно, и без touch `byFilePath` внутри syncMirror
     * возвращал null — `ns-type` листа оставался от прежней глубины.
     */
    ctx.index.touch(newNodePath);
    await syncMirror(ctx, newNodePath, container.uid, order);
  }

  ctx.index.touch(newNodePath);
  ctx.index.touch(node.folderPath ?? node.path);
  return ok();
}

/**
 * §4.2 — приведение зеркала в соответствие с путём. Источник правды — путь,
 * frontmatter лишь отражает его для диагностики и внешних инструментов.
 */
export async function syncMirror(
  ctx: OpsContext,
  nodePath: string,
  parentUid: string | null,
  order?: number,
): Promise<void> {
  const path = normalizePath(nodePath);
  if (!path.endsWith('.md')) return;
  const node = ctx.index.byFilePath(path);
  const schema = ctx.index.schemaFor(node?.spacePath ?? '');
  const file: TFile = getFile(ctx.app, path);

  await ctx.lock.withSuppressed(async () => {
    await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (node) fm['ns-type'] = schema.typeNameAt(node.depth);
      if (parentUid) fm['ns-parent'] = parentUid;
      else delete fm['ns-parent'];
      if (order !== undefined) fm['ns-order'] = order;
    });
  });
}

/** Откат перемещения — реакция режима `hard` (§8.3). Файлы не удаляются никогда. */
export async function revertMove(ctx: OpsContext, currentPath: string, oldPath: string): Promise<void> {
  const target = ctx.app.vault.getAbstractFileByPath(normalizePath(currentPath));
  if (!target) throw new NsError('FILE_NOT_FOUND', currentPath);
  if (exists(ctx.app, oldPath)) throw new NsError('OLD_PATH_TAKEN', oldPath);
  await ctx.lock.withSuppressed(async () => {
    await ctx.app.fileManager.renameFile(target, normalizePath(oldPath));
  });
  // Подсказка uid едет за файлом — как во всех остальных переименованиях.
  ctx.index.moveUidHint(currentPath, oldPath);
  ctx.index.touch(oldPath);
  ctx.index.touch(currentPath);
  await syncContainerName(ctx, oldPath);
}
