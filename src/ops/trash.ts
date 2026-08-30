/**
 * Своя корзина: `.neuro/attic/trash/`.
 *
 * Почему не системная. `fileManager.trashFile` уважает настройку Obsidian, но
 * из системной корзины плагин ничего вернуть не может — а человек просил
 * отмену. Поэтому удалённое переезжает внутрь vault, в папку с точки: она
 * невидима для дерева, графа и поиска, но полностью доступна нам.
 *
 * Инвариант §8.3 («пользовательский контент не удаляется») этим только
 * усиливается: теперь его не удаляет и сам человек — до чистки корзины.
 */
import type { TAbstractFile } from 'obsidian';
import type { SidecarMeta } from '../model/types';
import { basename, dirname, joinPath, normalizePath } from '../util/paths';
import { existsRaw, mkdirsRaw } from '../util/adapter-io';
import type { OpsContext } from './context';

export const TRASH_DIR = '.neuro/attic/trash';

export interface TrashedItem {
  /** Где лежало. Сюда же и вернём. */
  from: string;
  /** Где лежит сейчас, внутри корзины. */
  to: string;
  /**
   * Снимок записей реестра метаданных — сам объект и всё внутри него,
   * ключи — прежние пути. Отложенные delete-события вычистят реестр после
   * переноса, и без снимка отмена возвращала файлы голыми: без меток,
   * иконок, описаний и uid канвасов.
   */
  meta?: Record<string, SidecarMeta>;
}

/**
 * Переносит объекты в корзину. Возвращает записи для отмены.
 *
 * Переносим через `adapter`, а не `fileManager.renameFile`: цель — папка с
 * точки, а её `vault` не видит вовсе, и починка ссылок туда не имеет смысла.
 * Ссылки на удалённое пусть остаются битыми — так это и работает в Obsidian.
 */
export async function trashItems(ctx: OpsContext, items: TAbstractFile[]): Promise<TrashedItem[]> {
  const adapter = ctx.app.vault.adapter;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const box = joinPath(TRASH_DIR, stamp);
  await mkdirsRaw(adapter, box);

  const done: TrashedItem[] = [];
  /*
   * withSuppressed прикрывает только синхронную часть: события файлового
   * вотчера от `adapter.rename` приходят позже снятия флага. Для удаления это
   * безопасно — guard на delete лишь чистит реестр (снимок выше уже сделан)
   * и индекс.
   */
  await ctx.lock.withSuppressed(async () => {
    for (const item of items) {
      const from = normalizePath(item.path);
      let to = joinPath(box, basename(from));
      // Одноимённые из разных папок в одной коробке не должны затирать друг друга.
      for (let n = 2; await existsRaw(adapter, to); n++) to = joinPath(box, `${n} ${basename(from)}`);
      try {
        const meta = snapshotMeta(ctx, from);
        await adapter.rename(from, to);
        done.push({ from, to, meta });
      } catch (err) {
        console.error('[neuro-structure] не удалось убрать в корзину', from, err);
      }
    }
  });
  return done;
}

/** Записи реестра для пути и всего, что внутри него. `undefined`, если их нет. */
function snapshotMeta(ctx: OpsContext, from: string): Record<string, SidecarMeta> | undefined {
  const prefix = `${from}/`;
  const out: Record<string, SidecarMeta> = {};
  for (const path of ctx.meta.paths()) {
    if (path !== from && !path.startsWith(prefix)) continue;
    const entry = ctx.meta.get(path);
    if (entry) out[path] = { ...entry };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Возвращает объекты из корзины по их записям — вместе с метаданными реестра. */
export async function restoreItems(ctx: OpsContext, items: TrashedItem[]): Promise<number> {
  const adapter = ctx.app.vault.adapter;
  let restored = 0;
  let metaRestored = false;

  await ctx.lock.withSuppressed(async () => {
    for (const item of items) {
      try {
        if (!(await existsRaw(adapter, item.to))) continue;
        // Папку назначения могли удалить следом — восстанавливаем цепочку.
        await mkdirsRaw(adapter, dirname(item.from));
        let target = item.from;
        for (let n = 2; await existsRaw(adapter, target); n++) {
          target = joinPath(dirname(item.from), `${n} ${basename(item.from)}`);
        }
        await adapter.rename(item.to, target);
        restored += 1;

        if (item.meta) {
          // Ключи снимка переносим на фактический путь: занятое место могло
          // сместить объект в «2 Имя».
          for (const [path, entry] of Object.entries(item.meta)) {
            const dest =
              path === item.from ? target : joinPath(target, path.slice(item.from.length + 1));
            ctx.meta.set(dest, entry);
          }
          metaRestored = true;
        }
      } catch (err) {
        console.error('[neuro-structure] не удалось вернуть из корзины', item.to, err);
      }
    }
  });
  if (metaRestored) await ctx.persist();
  return restored;
}
