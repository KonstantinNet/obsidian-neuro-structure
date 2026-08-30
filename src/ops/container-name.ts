/**
 * Имя файла-узла внутри его папки.
 *
 * Когда файл назван по папке (`Глава A/Глава A.md`), узел виден в графе, поиске
 * и быстром переключателе под настоящим именем, а не как безликий `_index`.
 * Плата за это — связанность: переименовали папку, значит надо переименовать и
 * файл внутри, иначе папка перестанет быть контейнером. Эта связанность живёт
 * здесь, одной функцией, и вызывается отовсюду, где папка меняет имя.
 */
import type { OpsContext } from './context';
import { indexPathOf } from './context';
import { basename, containerFileName, joinPath, normalizePath } from '../util/paths';

/**
 * Приводит файл-узел папки к текущему соглашению об именах.
 * Возвращает актуальный путь файла-узла либо `null`, если папка не контейнер.
 */
export async function syncContainerName(ctx: OpsContext, folderPath: string): Promise<string | null> {
  const folder = normalizePath(folderPath);
  const current = ctx.index.containerFile(folder);
  if (!current) return null;

  const desired = indexPathOf(ctx.settings, folder);
  if (current === desired) return current;

  // Занято чем-то посторонним — не трогаем: потерять чужой файл хуже,
  // чем оставить узел с неудобным именем.
  if (ctx.app.vault.getAbstractFileByPath(desired)) return current;

  const file = ctx.app.vault.getFileByPath(current);
  if (!file) return current;

  await ctx.lock.withSuppressed(async () => {
    // Именно fileManager: имя узла меняется, и [[ссылки]] должны поехать за ним.
    await ctx.app.fileManager.renameFile(file, desired);
  });
  ctx.index.moveUidHint(current, desired);
  ctx.index.touch(current);
  ctx.index.touch(desired);
  return desired;
}

/**
 * Приводит к соглашению весь vault. Нужна при смене настройки и как разовая
 * миграция: `_index.md` ⇄ имя папки.
 */
export async function syncAllContainerNames(ctx: OpsContext): Promise<{ renamed: number }> {
  let renamed = 0;
  // Снизу вверх: переименование файла внутри папки не двигает саму папку,
  // но порядок делает результат независимым от обхода.
  const folders = ctx.index
    .snapshot()
    .nodes.map((n) => n.folderPath)
    .filter((f): f is string => f !== null)
    .sort((a, b) => b.length - a.length);

  for (const folder of folders) {
    const before = ctx.index.containerFile(folder);
    const after = await syncContainerName(ctx, folder);
    if (after && before !== after) renamed++;
  }
  return { renamed };
}

/**
 * Переименовать/перенести папку-контейнер вместе с её файлом-узлом.
 *
 * Порядок обратный интуитивному: **сперва файл, потом папка**. Если сначала
 * переехала папка, файл внутри остаётся со старым именем, папка перестаёт быть
 * контейнером — и узел исчезает из дерева ровно до следующей починки. Делая оба
 * переименования подряд внутри одного подавления событий, мы этого окна не
 * оставляем вовсе.
 */
export async function renameFolderNode(
  ctx: OpsContext,
  folderPath: string,
  destFolderPath: string,
): Promise<string> {
  const from = normalizePath(folderPath);
  const to = normalizePath(destFolderPath);
  const container = ctx.index.containerFile(from);

  await ctx.lock.withSuppressed(async () => {
    if (container) {
      const desiredName = containerFileName(to, ctx.settings.indexNaming ?? 'folder', ctx.settings.indexFileName);
      const staged = joinPath(from, desiredName);
      if (staged !== container && !ctx.app.vault.getAbstractFileByPath(staged)) {
        const file = ctx.app.vault.getFileByPath(container);
        if (file) {
          await ctx.app.fileManager.renameFile(file, staged);
          ctx.index.moveUidHint(container, staged);
        }
      }
    }
    const folder = ctx.app.vault.getAbstractFileByPath(from);
    if (folder) await ctx.app.fileManager.renameFile(folder, to);
  });

  ctx.index.touch(from);
  ctx.index.touch(to);
  return ctx.index.containerFile(to) ?? indexPathOf(ctx.settings, to);
}

/** Человеческое имя узла по его папке — для сообщений. */
export function folderTitle(folderPath: string): string {
  return basename(folderPath);
}
