/**
 * Состояние панели, живущее на этом устройстве: раскрытые узлы и папки.
 *
 * Хранится в vault-scoped localStorage (`app.loadLocalStorage`), а не в
 * `data.json`: изоляция по vault из коробки, ничего не уезжает в
 * синхронизацию, и клик по шеврону не пишет файл настроек. Приём
 * notebook-navigator; ключ версионирован — формат можно менять без миграций
 * в настройках.
 */
import type { App } from 'obsidian';

const KEY = 'neuro-structure:tree-state';
const VERSION = 1;

export interface TreeLocalState {
  /** uid раскрытых узлов. */
  nodes: string[];
  /** Пути раскрытых папок-хранилищ — раньше они не переживали перезапуск вовсе. */
  storages: string[];
}

export function loadTreeState(app: App): TreeLocalState {
  const empty: TreeLocalState = { nodes: [], storages: [] };
  try {
    const raw: unknown = app.loadLocalStorage(KEY);
    if (!raw || typeof raw !== 'object') return empty;
    const data = raw as { v?: unknown; nodes?: unknown; storages?: unknown };
    // Чужая версия формата — начинаем с чистого листа, а не гадаем.
    if (data.v !== VERSION) return empty;
    return { nodes: strings(data.nodes), storages: strings(data.storages) };
  } catch {
    // Хранилище может быть недоступно (заблокированные site data) — панель
    // обязана открыться и без него.
    return empty;
  }
}

export function saveTreeState(app: App, state: TreeLocalState): void {
  try {
    app.saveLocalStorage(KEY, { v: VERSION, nodes: state.nodes, storages: state.storages });
  } catch {
    // Не смогли записать — раскрытие просто не переживёт перезапуск.
  }
}

function strings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
}
