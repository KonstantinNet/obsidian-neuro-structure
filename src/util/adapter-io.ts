/**
 * Доступ к служебным файлам в `.neuro/` (§16.3).
 *
 * Obsidian не индексирует папки, начинающиеся с точки: `vault.getFileByPath`
 * для `.neuro/spaces.yaml` вернёт null, а `vault.on('modify')` по ним не приходит.
 * Единственный законный путь — `app.vault.adapter` (§11: «низкоуровневый доступ
 * к диску — только app.vault.adapter»). Работает и на мобилке.
 */
import type { DataAdapter } from 'obsidian';
import { dirname, normalizePath } from './paths';

export async function existsRaw(adapter: DataAdapter, path: string): Promise<boolean> {
  try {
    return await adapter.exists(normalizePath(path));
  } catch {
    return false;
  }
}

export async function readRaw(adapter: DataAdapter, path: string): Promise<string | null> {
  try {
    if (!(await adapter.exists(normalizePath(path)))) return null;
    return await adapter.read(normalizePath(path));
  } catch {
    return null;
  }
}

/** Создаёт папку и все недостающие родительские. */
export async function mkdirsRaw(adapter: DataAdapter, dir: string): Promise<void> {
  const target = normalizePath(dir);
  if (target === '') return;
  const parts = target.split('/');
  let cur = '';
  for (const part of parts) {
    cur = cur === '' ? part : `${cur}/${part}`;
    if (!(await existsRaw(adapter, cur))) {
      try {
        await adapter.mkdir(cur);
      } catch {
        // гонка с параллельным созданием — не страшно
      }
    }
  }
}

export async function writeRaw(adapter: DataAdapter, path: string, content: string): Promise<void> {
  const p = normalizePath(path);
  await mkdirsRaw(adapter, dirname(p));
  await adapter.write(p, content);
}

export async function appendRaw(adapter: DataAdapter, path: string, line: string): Promise<void> {
  const p = normalizePath(path);
  const existing = (await readRaw(adapter, p)) ?? '';
  await writeRaw(adapter, p, existing + line);
}

/** Перенос без починки ссылок: используется только для чердака конфликтов. */
export async function renameRaw(adapter: DataAdapter, from: string, to: string): Promise<void> {
  await mkdirsRaw(adapter, dirname(normalizePath(to)));
  await adapter.rename(normalizePath(from), normalizePath(to));
}
