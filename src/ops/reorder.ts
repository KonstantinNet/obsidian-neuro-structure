/**
 * §7 — порядок детей: `ns-order` и числовые префиксы имён.
 *
 * Чистые функции вынесены наверх файла: они покрываются юнит-тестами (§15).
 */
import type { HNode } from '../model/types';
import { basename, dirname, joinPath, normalizePath, pad, stripNumberPrefix } from '../util/paths';
import { getFile, type OpsContext } from './context';
import { renameFolderNode } from './container-name';

/** Шаг нумерации: 10, 20, 30 — чтобы вставка между соседями не требовала переименований. */
export const ORDER_STEP = 10;

/** Следующий свободный порядок для нового ребёнка. */
export function nextOrder(siblings: HNode[]): number {
  let max = 0;
  for (const s of siblings) {
    if (Number.isFinite(s.order) && s.order < Number.MAX_SAFE_INTEGER) max = Math.max(max, s.order);
  }
  return max + ORDER_STEP;
}

/** Пересчёт порядков после перестановки: 10, 20, 30, ... */
export function renumber(uids: string[]): Map<string, number> {
  const out = new Map<string, number>();
  uids.forEach((uid, i) => out.set(uid, (i + 1) * ORDER_STEP));
  return out;
}

/** Новый порядок uid-ов после сдвига одного элемента на `delta` позиций. */
export function reorderList(uids: string[], uid: string, delta: number): string[] {
  const from = uids.indexOf(uid);
  if (from === -1) return uids;
  const to = Math.max(0, Math.min(uids.length - 1, from + delta));
  if (to === from) return uids;
  const next = [...uids];
  next.splice(from, 1);
  next.splice(to, 0, uid);
  return next;
}

/** Имя с новым числовым префиксом. Старый префикс, если был, заменяется. */
export function withNumberPrefix(name: string, order: number, enabled: boolean, width = 2): string {
  const clean = stripNumberPrefix(name);
  return enabled ? `${pad(order, width)} ${clean}` : clean;
}

/**
 * Ширина префикса для набора порядков. Единая на всех соседей: иначе с
 * десятого ребёнка `100` лексикографически вставал между `10` и `20`,
 * и порядок на диске переставал совпадать с `ns-order`.
 */
function prefixWidth(orders: Iterable<number>): number {
  let max = 0;
  for (const o of orders) max = Math.max(max, o);
  return Math.max(2, String(Math.max(0, Math.floor(max))).length);
}

/**
 * Применяет порядок к детям: пишет `ns-order` и, если включены префиксы,
 * переименовывает файлы/папки через `fileManager.renameFile` (чинит ссылки).
 */
export async function applyOrder(ctx: OpsContext, parent: HNode, orderedUids: string[]): Promise<void> {
  const orders = renumber(orderedUids);
  const space = ctx.index.spaceFor(parent.path);
  const numberPrefix = space ? space.numberPrefix : ctx.settings.numberPrefix;
  const width = prefixWidth(orders.values());

  await ctx.lock.withSuppressed(async () => {
    for (const uid of orderedUids) {
      const node = ctx.index.get(uid);
      const order = orders.get(uid);
      if (!node || order === undefined) continue;

      if (node.kind === 'note') {
        const file = getFile(ctx.app, node.path);
        await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
          fm['ns-order'] = order;
        });
      } else {
        ctx.meta.patch(node.path, { uid: ctx.meta.get(node.path)?.uid ?? node.uid, order });
      }

      if (numberPrefix) await renameWithPrefix(ctx, node, order, width);
    }
  });

  await ctx.persist();
  ctx.index.touch(parent.folderPath ?? parent.path);
}

async function renameWithPrefix(ctx: OpsContext, node: HNode, order: number, width: number): Promise<void> {
  // Контейнер переименовывается по папке, лист — по файлу.
  const targetPath = node.folderPath ?? node.path;
  const dir = dirname(targetPath);
  const current = basename(targetPath);
  const next = withNumberPrefix(current, order, true, width);
  if (current === next) return;
  const dest = joinPath(dir, next);
  if (ctx.app.vault.getAbstractFileByPath(dest)) return; // занято — молча пропускаем

  if (node.folderPath) {
    // Папка и файл-узел внутри переименовываются вместе и в правильном порядке.
    await renameFolderNode(ctx, node.folderPath, dest);
    return;
  }
  await ctx.app.fileManager.renameFile(getFile(ctx.app, node.path), dest);
  // Сразу после создания frontmatter ещё не разобран — подсказка едет за файлом,
  // иначе узел по новому пути получил бы временный uid из пути (грабля uidHints).
  ctx.index.moveUidHint(node.path, dest);
}

/**
 * Убирает числовые префиксы из имён всех узлов.
 *
 * Префиксы держат порядок в файловой системе, но видны везде, где Obsidian
 * показывает имя файла, — в графе в первую очередь. Порядок от этого не
 * страдает: он живёт в `ns-order`, а префикс — только его отпечаток на диске.
 *
 * Возвращает число переименованных узлов.
 */
export async function stripNumberPrefixes(ctx: OpsContext, spacePath?: string): Promise<number> {
  const scope = spacePath === undefined ? null : normalizePath(spacePath);
  /*
   * Сначала глубокие: переименование папки меняет пути всему, что внутри,
   * и снимок индекса для детей стал бы недействительным.
   */
  const nodes = ctx.index
    .snapshot()
    .nodes.filter((n) => scope === null || n.spacePath === scope)
    .sort((a, b) => (b.folderPath ?? b.path).split('/').length - (a.folderPath ?? a.path).split('/').length);

  let renamed = 0;
  for (const node of nodes) {
    const fresh = ctx.index.get(node.uid);
    if (!fresh) continue;
    const target = fresh.folderPath ?? fresh.path;
    const current = basename(target);
    const next = stripNumberPrefix(current);
    if (current === next || next === '') continue;

    const dest = joinPath(dirname(target), next);
    // Занято — оставляем как есть: терять чужой файл ради косметики нельзя.
    if (ctx.app.vault.getAbstractFileByPath(dest)) continue;

    if (fresh.folderPath) await renameFolderNode(ctx, fresh.folderPath, dest);
    else await ctx.app.fileManager.renameFile(getFile(ctx.app, fresh.path), dest);

    /*
     * Пересобираем целиком, а не `touch`: переименование папки меняет пути
     * всему, что внутри, и точечное обновление оставляло соседние узлы с
     * устаревшими путями — они потом молча пропускались.
     */
    ctx.index.rebuild();
    renamed += 1;
  }

  return renamed;
}

/** Сдвинуть узел вверх/вниз среди соседей. */
export async function nudge(ctx: OpsContext, node: HNode, delta: number): Promise<void> {
  const parent = node.parentUid ? ctx.index.get(node.parentUid) : null;
  const siblings = parent
    ? ctx.index.children(parent.uid)
    : ctx.index.roots().filter((r) => r.spacePath === node.spacePath);
  const uids = siblings.map((s) => s.uid);
  const next = reorderList(uids, node.uid, delta);
  if (next.join('|') === uids.join('|')) return;
  if (parent) await applyOrder(ctx, parent, next);
  else await applyRootOrder(ctx, node.spacePath, next);
}

async function applyRootOrder(ctx: OpsContext, spacePath: string, orderedUids: string[]): Promise<void> {
  const orders = renumber(orderedUids);
  const space = ctx.index.spaceFor(spacePath);
  const numberPrefix = space ? space.numberPrefix : ctx.settings.numberPrefix;
  const width = prefixWidth(orders.values());

  await ctx.lock.withSuppressed(async () => {
    for (const uid of orderedUids) {
      const node = ctx.index.get(uid);
      const order = orders.get(uid);
      if (!node || order === undefined) continue;
      if (node.kind === 'note') {
        const file = getFile(ctx.app, node.path);
        await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
          fm['ns-order'] = order;
        });
      } else {
        // `patch`, а не `set`: замена записи целиком стирала бы иконку,
        // описание и метку корневого канваса при каждой перестановке.
        ctx.meta.patch(node.path, { uid: ctx.meta.get(node.path)?.uid ?? node.uid, order });
      }
      if (numberPrefix) await renameWithPrefix(ctx, node, order, width);
    }
  });
  await ctx.persist();
  ctx.index.touch(spacePath);
}
