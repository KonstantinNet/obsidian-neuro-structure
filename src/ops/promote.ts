/**
 * §7.1–7.2 — переход «файл ⇄ папка + _index.md».
 *
 * Ядро всей схемы: инвариант контейнера (§4.1) говорит, что узел с детьми —
 * это папка с `_index.md`, а узел без детей — обычный файл. Пользователь этот
 * переход не видит, его делает плагин.
 */
import type { HNode } from '../model/types';
import { NsError } from '../model/types';
import { basename, dirname, extname, joinPath, normalizePath, stem } from '../util/paths';
import { ulid } from '../util/ulid';
import { ensureFolder, exists, getFile, getFolder, indexPathOf, type OpsContext } from './context';
import { trashItems, type TrashedItem } from './trash';

/**
 * Лист становится контейнером: `A/B/Тема 2.md` → `A/B/Тема 2/_index.md`.
 *
 * `fileManager.renameFile`, а не `vault.rename` — первый чинит [[ссылки]]
 * во всём vault, второй нет (Приложение A).
 */
export async function promote(ctx: OpsContext, node: HNode): Promise<HNode> {
  if (node.folderPath) return node; // уже контейнер

  if (node.kind === 'canvas' && !ctx.settings.canvasCanBeContainer) {
    // §7.1: канвас всегда лист. Нужен канвас с детьми — родителем становится заметка.
    throw new NsError('CANVAS_CANNOT_BE_CONTAINER', node.path);
  }

  const dir = dirname(node.path);
  const base = stem(node.path);
  const folder = normalizePath(joinPath(dir, base));

  if (exists(ctx.app, folder)) throw new NsError('FOLDER_EXISTS', folder);

  const indexPath = indexPathOf(ctx.settings, folder);
  let folderCreated = false;

  await ctx.lock.withSuppressed(async () => {
    try {
      await ctx.app.vault.createFolder(folder);
      folderCreated = true;
      const file = getFile(ctx.app, node.path);
      await ctx.app.fileManager.renameFile(file, indexPath);
    } catch (err) {
      // §13: promote упал на полпути — убираем созданную пустую папку.
      if (folderCreated && !exists(ctx.app, indexPath)) {
        const created = ctx.app.vault.getFolderByPath(folder);
        if (created && created.children.length === 0) {
          // Не trashFile: папка пуста и создана нами же строкой выше.
          await ctx.app.vault.delete(created, true).catch(() => undefined);
        }
      }
      throw err;
    }
  });

  // Файл переехал — подсказка про uid едет вместе с ним.
  ctx.index.moveUidHint(node.path, indexPath);
  ctx.index.touch(indexPath);
  const updated = ctx.index.byFilePath(indexPath);
  if (!updated) throw new NsError('PROMOTE_REINDEX_FAILED', indexPath);
  return updated;
}

/**
 * §7.2 — обратный переход. Только когда детей не осталось.
 * Выключен по умолчанию: пользователь обычно удаляет ребёнка временно,
 * и мигающая структура раздражает.
 */
export async function demote(ctx: OpsContext, node: HNode): Promise<HNode> {
  if (!node.folderPath) return node;
  const folder = getFolder(ctx.app, node.folderPath);
  // «Пусто» — это «нет никого, кроме самого файла-узла». Сравниваем с путём
  // узла, а не с настройкой имени: при соглашении «файл по папке» контейнер
  // называется не `_index.md`, и сравнение по имени всегда давало «не пусто».
  const leftovers = folder.children.filter((c) => normalizePath(c.path) !== node.path);
  if (leftovers.length > 0) throw new NsError('FOLDER_NOT_EMPTY', node.folderPath);

  const parentDir = dirname(node.folderPath);
  const target = joinPath(parentDir, `${basename(node.folderPath)}${extname(node.path) || '.md'}`);
  if (exists(ctx.app, target)) throw new NsError('FILE_EXISTS', target);

  await ctx.lock.withSuppressed(async () => {
    const file = getFile(ctx.app, node.path);
    await ctx.app.fileManager.renameFile(file, target);
    const emptied = ctx.app.vault.getFolderByPath(node.folderPath!);
    if (emptied && emptied.children.length === 0) {
      /*
       * vault не видит дот-файлы — прежде чем удалять «пустую» папку,
       * спрашиваем диск: скрытая заметка внутри погибла бы молча.
       * Не trashFile: по-настоящему пустой папке в корзине делать нечего.
       */
      const hidden = await ctx.app.vault.adapter
        .list(emptied.path)
        .then((l) => l.files.length + l.folders.length)
        .catch(() => 0);
      if (hidden === 0) await ctx.app.vault.delete(emptied, true);
    }
  });

  ctx.index.moveUidHint(node.path, target);
  ctx.index.touch(target);
  const updated = ctx.index.byFilePath(target);
  if (!updated) throw new NsError('DEMOTE_REINDEX_FAILED', target);
  return updated;
}

export interface ConvertOptions {
  /**
   * Достроить недостающие звенья цепочки. Без этого папка внутри обычной папки
   * узлом не станет никогда (ADR-9), а созданный `_index.md` окажется мусором.
   */
  includeAncestors?: boolean;
}

/**
 * §4.3 — «Превратить в узел»: у папки появляется `_index.md`
 * с корректным `ns-type` по глубине. Детей не трогаем.
 *
 * Операция сперва проверяет, достижима ли папка от корня пространства, и только
 * потом что-то пишет: создать файл и отрапортовать об успехе, не создав узла, —
 * худшее, что здесь можно сделать.
 */
export async function convertFolderToNode(
  ctx: OpsContext,
  folderPath: string,
  buildBody: (args: { typeName: string; title: string; uid: string }) => string,
  opts: ConvertOptions = {},
): Promise<string> {
  const path = normalizePath(folderPath);
  const indexPath = indexPathOf(ctx.settings, path);
  if (exists(ctx.app, indexPath)) throw new NsError('ALREADY_NODE', path);

  const plan = ctx.index.containerPlan(path);
  if (!plan) throw new NsError('NOT_MANAGED', path);
  if (plan.missing.length > 0 && !opts.includeAncestors) {
    throw new NsError('CHAIN_BROKEN', plan.missing.map((m) => basename(m.path)).join(' → '));
  }

  const space = ctx.index.spaceFor(path);
  const schema = ctx.index.schemaFor(space ? space.path : '');
  if (!schema.depthAllowed(plan.depth)) {
    throw new NsError('DEPTH_EXCEEDED', `${plan.depth}`);
  }

  // Сверху вниз: каждое следующее звено опирается на предыдущее.
  const chain = [...plan.missing, { path, depth: plan.depth }];
  for (const step of chain) {
    const stepIndexPath = indexPathOf(ctx.settings, step.path);
    if (exists(ctx.app, stepIndexPath)) continue;

    /*
     * Если папка когда-то уже была узлом, возвращаем ей прежний uid.
     * Иначе круг «узел → папка → узел» выдавал новый uid, а `ns-parent`
     * у детей оставался старым — и они навсегда получали PARENT_MISMATCH.
     */
    const uid = ctx.index.folderInfo(step.path)?.uid ?? ulid();

    await ctx.lock.withSuppressed(async () => {
      await ensureFolder(ctx.app, step.path);
      await ctx.app.vault.create(
        stepIndexPath,
        buildBody({ typeName: schema.typeNameAt(step.depth), title: basename(step.path), uid }),
      );
    });
    // Папка стала узлом — её sidecar-запись про прежний uid больше не нужна.
    await forgetFolderUid(ctx, step.path);
    ctx.index.hintUid(stepIndexPath, uid);
    ctx.index.touch(stepIndexPath);
  }
  return indexPath;
}

/** Убирает из sidecar память о прежнем uid, не трогая иконку и описание. */
async function forgetFolderUid(ctx: OpsContext, folderPath: string): Promise<void> {
  const path = normalizePath(folderPath);
  if (!ctx.meta.get(path)?.uid) return;
  ctx.meta.patch(path, { uid: null });
  await ctx.persist();
}

/**
 * §4.3 — обратная операция: `_index.md` убирается, папка снова хранилище.
 *
 * uid узла запоминается в sidecar: если папку вернут в узлы, он достанется ей
 * обратно, и `ns-parent` у детей останется верным. Без этого круг
 * «узел → папка → узел» каждый раз плодил ложное нарушение иерархии.
 */
export async function convertNodeToStorage(ctx: OpsContext, node: HNode): Promise<TrashedItem[]> {
  if (!node.folderPath) throw new NsError('NOT_A_CONTAINER', node.path);
  const folder = normalizePath(node.folderPath);

  ctx.meta.patch(folder, { uid: node.uid });
  await ctx.persist();

  // §8.3 распространяется и на нас: файл-узел уезжает в нашу корзину.
  // Записи возвращаются вызывающему — из них собирается «Отменить действие».
  const file = getFile(ctx.app, node.path);
  const moved = await trashItems(ctx, [file]);
  ctx.index.touch(folder);
  return moved;
}
