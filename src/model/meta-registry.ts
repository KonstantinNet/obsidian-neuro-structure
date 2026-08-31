/**
 * Реестр метаданных: одна запись на путь, независимо от того, узел там,
 * папка, канвас или обычный файл.
 *
 * Раньше это были три отдельные карты в `data.json` — `folderMeta`, `fileMeta`,
 * `canvasMeta`, — разделённые по виду объекта. Разделение ничего не давало
 * (пути и так не пересекаются), зато при смене вида запись приходилось
 * перекладывать из карты в карту. Теперь карта одна, а вид объекта читается
 * из файловой системы, как и положено (ADR-1).
 *
 * Здесь нет ни `App`, ни доступа к диску: реестр — часть модели (§16.7).
 * Чтением и записью файла занимается вызывающая сторона.
 */
import type { SidecarMeta } from './types';

/** Формат `.neuro/meta.json`. */
export interface MetaSnapshot {
  version: number;
  entries: Record<string, SidecarMeta>;
}

export const META_VERSION = 1;

/** `null` — убрать поле, `undefined` — не трогать. */
export type MetaPatch = {
  [K in keyof SidecarMeta]?: SidecarMeta[K] | null;
};

/*
 * Одна таблица «поле → валидатор» и для patch, и для разбора файла: пока списки
 * жили порознь, новое поле SidecarMeta легко было забыть в одном из них — и оно
 * молча терялось либо при патче, либо при загрузке.
 */
const FIELD_VALIDATORS = {
  uid: (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined),
  order: (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined),
  icon: (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined),
  description: (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined),
  label: (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined),
  titleColor: (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined),
  labelOwn: (v: unknown) => (v === 'true' || v === true ? ('true' as const) : undefined),
  sort: (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined),
} satisfies Record<keyof SidecarMeta, (v: unknown) => unknown>;

const FIELDS = Object.keys(FIELD_VALIDATORS) as (keyof SidecarMeta)[];

export class MetaRegistry {
  private entries = new Map<string, SidecarMeta>();

  /**
   * Счётчик изменений. Хранилище смотрит на него, чтобы не писать файл,
   * когда писать нечего.
   */
  private version = 0;

  get revision(): number {
    return this.version;
  }

  get size(): number {
    return this.entries.size;
  }

  get(path: string): SidecarMeta | null {
    return this.entries.get(path) ?? null;
  }

  has(path: string): boolean {
    return this.entries.has(path);
  }

  /**
   * Применить патч. Запись, у которой не осталось ни одного поля, удаляется
   * целиком: пустой объект в файле — мусор, который потом принимают за данные.
   */
  patch(path: string, patch: MetaPatch): void {
    const next: SidecarMeta = { ...(this.entries.get(path) ?? {}) };
    let touched = false;

    for (const field of FIELDS) {
      const value = patch[field];
      if (value === undefined) continue;
      touched = true;
      if (value === null) delete next[field];
      else (next as Record<string, unknown>)[field] = value;
    }

    if (!touched) return;
    if (Object.keys(next).length === 0) this.entries.delete(path);
    else this.entries.set(path, next);
    this.version += 1;
  }

  /** Положить запись целиком, заменив прежнюю. */
  set(path: string, meta: SidecarMeta): void {
    if (Object.keys(meta).length === 0) {
      this.remove(path);
      return;
    }
    this.entries.set(path, { ...meta });
    this.version += 1;
  }

  remove(path: string): void {
    if (!this.entries.delete(path)) return;
    this.version += 1;
  }

  /**
   * Убрать запись пути и всё, что лежало внутри него как папки.
   * Симметрично `remap`: удаление папки без этого оставляло записи вложенных
   * путей висеть в файле навсегда.
   */
  removeSubtree(path: string): void {
    const prefix = `${path}/`;
    let removed = false;
    for (const key of [...this.entries.keys()]) {
      if (key !== path && !key.startsWith(prefix)) continue;
      this.entries.delete(key);
      removed = true;
    }
    if (removed) this.version += 1;
  }

  /**
   * Переезд пути: сама запись и всё, что лежало внутри переименованной папки.
   *
   * Ключ — путь, поэтому без этого любое переименование теряло метку, иконку,
   * описание, порядок и uid. Возвращает `true`, если что-то переехало.
   */
  remap(from: string, to: string): boolean {
    if (from === to) return false;
    const prefix = `${from}/`;
    let moved = false;

    for (const [key, value] of [...this.entries]) {
      const next = key === from ? to : key.startsWith(prefix) ? to + key.slice(from.length) : null;
      if (next === null) continue;
      this.entries.delete(key);
      this.entries.set(next, value);
      moved = true;
    }

    if (moved) this.version += 1;
    return moved;
  }

  /** Убрать записи, которым больше не соответствует ни один путь в vault. */
  prune(exists: (path: string) => boolean): number {
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (exists(key)) continue;
      this.entries.delete(key);
      removed += 1;
    }
    if (removed > 0) this.version += 1;
    return removed;
  }

  clear(): void {
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.version += 1;
  }

  paths(): string[] {
    return [...this.entries.keys()];
  }

  toJSON(): MetaSnapshot {
    // Ключи сортируем: файл читают и правят руками, а diff должен быть коротким.
    const entries: Record<string, SidecarMeta> = {};
    for (const key of [...this.entries.keys()].sort()) entries[key] = this.entries.get(key)!;
    return { version: META_VERSION, entries };
  }

  /**
   * Разбор `.neuro/meta.json`. Файл могли поправить руками или испортить
   * синхронизацией, поэтому мусор молча отбрасывается: потерять метку не так
   * страшно, как отказаться грузиться из-за одной битой строки.
   */
  static parse(raw: unknown): MetaRegistry {
    const registry = new MetaRegistry();
    const source =
      raw && typeof raw === 'object' && 'entries' in raw ? raw.entries : raw;
    if (!source || typeof source !== 'object') return registry;

    for (const [path, value] of Object.entries(source as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const meta = sanitize(value as Record<string, unknown>);
      if (meta) registry.entries.set(path, meta);
    }
    registry.version = 0;
    return registry;
  }

  /** Влить чужие записи, не затирая уже имеющиеся. Нужно для миграции. */
  merge(other: Record<string, unknown> | undefined | null): void {
    if (!other) return;
    for (const [path, value] of Object.entries(other)) {
      if (this.entries.has(path)) continue;
      if (!value || typeof value !== 'object') continue;
      const meta = sanitize(value as Record<string, unknown>);
      if (meta) {
        this.entries.set(path, meta);
        this.version += 1;
      }
    }
  }
}

function sanitize(value: Record<string, unknown>): SidecarMeta | null {
  const meta: SidecarMeta = {};
  for (const field of FIELDS) {
    const clean = FIELD_VALIDATORS[field](value[field]);
    if (clean !== undefined) (meta as Record<string, unknown>)[field] = clean;
  }
  return Object.keys(meta).length === 0 ? null : meta;
}
