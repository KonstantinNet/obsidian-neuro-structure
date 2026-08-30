/**
 * JSONCanvas: типы и чистая логика фильтрации (§9.2).
 *
 * Вынесено из guard'а специально: это ровно та часть, которая покрывается
 * юнит-тестами без Obsidian (§15) — парсинг и фильтрация `CanvasData`.
 */
import { normalizePath } from '../util/paths';

export interface CanvasNode {
  id: string;
  type: string;
  file?: string;
  [key: string]: unknown;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  [key: string]: unknown;
}

export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  [key: string]: unknown;
}

export interface CanvasFilterResult {
  /** Новый текст файла. Идентичен исходному, если правок не потребовалось. */
  text: string;
  /** Пути, убранные из канваса. Пусто ⇒ ничего не меняли. */
  removed: string[];
  /** Коды нарушений — для журнала guard'а (§16.3). */
  codes: ('CANVAS_SELF_REF' | 'CANVAS_ANCESTOR_REF')[];
  /** Битый JSON: такой файл не трогаем никогда. */
  malformed: boolean;
}

/**
 * Убирает из канваса file-ноды, ссылающиеся на сам канвас или на его предка.
 *
 * §3: ссылка на соседа или на потомка — ассоциативная, остаётся. Структурной
 * считается только та, что визуально выглядит вложением и даёт бесконечную
 * рекурсию при раскрытии.
 *
 * `isAncestorOfPath(candidate, self)` — предикат «candidate предок self».
 */
export function filterCanvas(
  raw: string,
  selfPath: string,
  isAncestorOfPath: (candidate: string, self: string) => boolean,
): CanvasFilterResult {
  let data: CanvasData;
  try {
    data = JSON.parse(raw) as CanvasData;
  } catch {
    return { text: raw, removed: [], codes: [], malformed: true }; // битый JSON не трогаем
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.nodes)) {
    return { text: raw, removed: [], codes: [], malformed: true };
  }

  const self = normalizePath(selfPath);
  const bad = new Set<string>();
  const removed: string[] = [];
  const codes: CanvasFilterResult['codes'] = [];

  for (const n of data.nodes) {
    if (!n || n.type !== 'file' || typeof n.file !== 'string' || n.file === '') continue;
    const target = normalizePath(n.file);
    if (target === self) {
      bad.add(n.id);
      removed.push(n.file);
      codes.push('CANVAS_SELF_REF');
      continue;
    }
    if (isAncestorOfPath(target, self)) {
      bad.add(n.id);
      removed.push(n.file);
      codes.push('CANVAS_ANCESTOR_REF');
    }
  }

  if (bad.size === 0) return { text: raw, removed: [], codes: [], malformed: false };

  const next: CanvasData = {
    ...data,
    nodes: data.nodes.filter((n) => !bad.has(n.id)),
    edges: Array.isArray(data.edges)
      ? data.edges.filter((e) => !bad.has(e.fromNode) && !bad.has(e.toNode))
      : [],
  };
  return { text: JSON.stringify(next, null, '\t'), removed, codes, malformed: false };
}

export const EMPTY_CANVAS = JSON.stringify({ nodes: [], edges: [] }, null, '\t');
