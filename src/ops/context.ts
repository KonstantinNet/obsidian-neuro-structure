/**
 * Общий контекст операций. Единственное место, где ops видят `App`;
 * модель (`src/model`) о нём по-прежнему не знает (§16.7).
 */
import type { App, TFile, TFolder } from 'obsidian';
import { TFile as TFileClass, TFolder as TFolderClass } from 'obsidian';
import type { HierarchyIndex } from '../model/index-store';
import type { MetaRegistry } from '../model/meta-registry';
import type { MutationLock } from '../guard/mutation-lock';
import type { NsSettings } from '../settings';
import { NsError } from '../model/types';
import { containerFileName, extname, joinPath, normalizePath, stem } from '../util/paths';

export interface OpsContext {
  app: App;
  index: HierarchyIndex;
  lock: MutationLock;
  settings: NsSettings;
  /**
   * Реестр метаданных по путям: иконки, описания, метки, порядок и uid тех
   * объектов, у которых нет frontmatter (§4.2). Живёт в `.neuro/meta.json`.
   */
  meta: MetaRegistry;
  /** Сохранить настройки и реестр. */
  persist(): Promise<void>;
}

export function getFile(app: App, path: string): TFile {
  const f = app.vault.getAbstractFileByPath(normalizePath(path));
  if (!(f instanceof TFileClass)) throw new NsError('FILE_NOT_FOUND', path);
  return f;
}

export function getFolder(app: App, path: string): TFolder {
  const f = app.vault.getAbstractFileByPath(normalizePath(path));
  if (!(f instanceof TFolderClass)) throw new NsError('FOLDER_NOT_FOUND', path);
  return f;
}

export function exists(app: App, path: string): boolean {
  return app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
}

/** Свободный путь: 'Тема.md' → 'Тема 2.md' → 'Тема 3.md'. */
export function uniquePath(app: App, desired: string): string {
  const path = normalizePath(desired);
  if (!exists(app, path)) return path;
  const ext = extname(path);
  const base = path.slice(0, path.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base} ${i}${ext}`;
    if (!exists(app, candidate)) return candidate;
  }
  throw new NsError('NO_FREE_PATH', desired);
}

/** Свободный путь для папки. */
export function uniqueFolderPath(app: App, desired: string): string {
  const path = normalizePath(desired);
  if (!exists(app, path)) return path;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${path} ${i}`;
    if (!exists(app, candidate)) return candidate;
  }
  throw new NsError('NO_FREE_PATH', desired);
}

/** Создаёт папку и все недостающие родительские. */
export async function ensureFolder(app: App, path: string): Promise<void> {
  const p = normalizePath(path);
  if (p === '' || exists(app, p)) return;
  const parts = p.split('/');
  let cur = '';
  for (const part of parts) {
    cur = cur === '' ? part : `${cur}/${part}`;
    if (!exists(app, cur)) await app.vault.createFolder(cur);
  }
}

/**
 * Путь файла-контейнера для папки при текущем соглашении об именах.
 * Для уже существующего узла берите `index.containerFile()` — там учитываются
 * оба имени, а здесь только то, как мы называем новые.
 */
export function indexPathOf(settings: NsSettings, folderPath: string): string {
  return joinPath(folderPath, containerFileName(folderPath, settings.indexNaming ?? 'folder', settings.indexFileName));
}

/** Имя без числового префикса и расширения — заголовок узла. */
export function titleOfPath(path: string): string {
  return stem(path);
}
