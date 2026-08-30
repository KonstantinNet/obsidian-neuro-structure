/**
 * Работа с путями vault. §11: только строки с разделителем '/',
 * ни одного обращения к node:path — иначе плагин не запустится на мобилке.
 *
 * Модуль не зависит ни от `obsidian`, ни от UI: §16.7 требует, чтобы src/model
 * и его утилиты можно было вынести в отдельный npm-пакет.
 */

/** Аналог obsidian.normalizePath: схлопывает слэши, убирает './' и краевые слэши. */
export function normalizePath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    out.push(part);
  }
  return out.join('/');
}

/** Папка, в которой лежит путь. Для верхнего уровня — '' (корень vault). */
export function dirname(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

/** Имя файла. Если передан ext — он отрезается (как в node:path). */
export function basename(path: string, ext?: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  const name = i === -1 ? p : p.slice(i + 1);
  if (ext && name !== ext && name.endsWith(ext)) return name.slice(0, -ext.length);
  return name;
}

/** Расширение с точкой ('.md'), либо '' если его нет. Точка в начале имени не расширение. */
export function extname(path: string): string {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  if (i <= 0) return '';
  return name.slice(i);
}

/** Имя файла без расширения. */
export function stem(path: string): string {
  return basename(path, extname(path));
}

/** Склейка с нормализацией; пустые сегменты игнорируются. */
export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter((p) => p !== '' && p != null).join('/'));
}

/** Путь `child` лежит внутри папки `folder` (на любой глубине). Сам folder не считается. */
export function isInside(folder: string, child: string): boolean {
  const f = normalizePath(folder);
  const c = normalizePath(child);
  if (f === '') return c !== '';
  return c.startsWith(f + '/');
}

/** То же, но включая совпадение путей. */
export function isSelfOrInside(folder: string, child: string): boolean {
  return normalizePath(folder) === normalizePath(child) || isInside(folder, child);
}

/**
 * Ядро ADR-1: проверка «предок ли» — сравнение префиксов пути, O(длины пути).
 * Никакого обхода графа и никакого поиска циклов в глубину.
 *
 * Оба аргумента — пути *узлов* (до `_index.md` контейнера либо до файла-листа).
 * Предком считается контейнер, в папке которого лежит потомок.
 */
export function isAncestorPathOf(
  ancestorNodePath: string,
  descendantNodePath: string,
  indexFileName?: string,
): boolean {
  const a = normalizePath(ancestorNodePath);
  const d = normalizePath(descendantNodePath);
  if (a === d) return false;
  // Лист не может быть предком: у него нет папки-контейнера.
  const scope = nodeScopeFolder(a, indexFileName);
  if (scope === null) return false;
  return isInside(scope, d);
}

/**
 * Папка, которой «владеет» узел: для контейнера это его папка,
 * для листа `A/B/тема.md` — null (детей быть не может).
 *
 * Файл-контейнер узнаётся по одному из двух имён:
 *   • `A/B/B.md` — назван по своей папке. Так его видно в графе и в поиске
 *     под настоящим именем, а не как безликий `_index`;
 *   • `A/B/_index.md` — фиксированное имя из §4.1.
 * Признаются оба, чтобы смена соглашения не ломала уже собранный vault.
 */
export function nodeScopeFolder(nodePath: string, indexFileName = '_index.md'): string | null {
  const p = normalizePath(nodePath);
  const dir = dirname(p);
  if (basename(p) === indexFileName) return dir;
  if (dir !== '' && extname(p) === '.md' && stem(p) === basename(dir)) return dir;
  return null;
}

/** Имя файла-контейнера для папки при выбранном соглашении. */
export function containerFileName(folderPath: string, naming: 'folder' | 'fixed', indexFileName: string): string {
  return naming === 'fixed' ? indexFileName : `${basename(folderPath)}.md`;
}

/** Оба допустимых пути файла-контейнера, в порядке предпочтения. */
export function containerCandidates(
  folderPath: string,
  naming: 'folder' | 'fixed',
  indexFileName: string,
): [string, string] {
  const byFolder = joinPath(folderPath, `${basename(folderPath)}.md`);
  const fixed = joinPath(folderPath, indexFileName);
  return naming === 'fixed' ? [fixed, byFolder] : [byFolder, fixed];
}

/** Сегменты пути. */
export function segments(path: string): string[] {
  const p = normalizePath(path);
  return p === '' ? [] : p.split('/');
}

/** Скрытая ли папка/файл: всё, что начинается с точки (§4.3). */
export function isDotted(path: string): boolean {
  return segments(path).some((s) => s.startsWith('.'));
}

/** Санация имени файла: убираем то, что запрещено в именах и ломает ссылки. */
export function sanitizeFileName(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
  return cleaned === '' ? 'Без названия' : cleaned.slice(0, 120);
}

/**
 * '01', '02', ... — числовой префикс порядка (§7.3).
 *
 * `width` — минимальная ширина. Когда порядков в наборе больше девяти, все
 * соседи обязаны получить одну ширину, иначе `100` лексикографически встаёт
 * между `10` и `20` и порядок на диске расползается; ширину по всему набору
 * считает reorder и передаёт сюда.
 */
export function pad(order: number, width = 2): string {
  const n = Math.max(0, Math.floor(order));
  return String(n).padStart(width, '0');
}

/** Отрезает числовой префикс из имени: '01 Глава A' → 'Глава A'. */
export function stripNumberPrefix(name: string): string {
  return name.replace(/^\d{1,4}[\s._-]+/, '');
}

/** Числовой префикс имени, если он есть. */
export function readNumberPrefix(name: string): number | null {
  const m = /^(\d{1,4})[\s._-]+/.exec(name);
  return m ? Number(m[1]) : null;
}

/**
 * Корень vault.
 *
 * Отдельная функция потому, что `normalizePath` в проекте два: наш возвращает
 * для корня `''`, а одноимённый из `obsidian` — `'/'`. Сравнение с `''` молча
 * переставало работать, стоило импортировать не тот. Проверяем оба написания.
 */
export function isVaultRoot(path: string): boolean {
  const p = path.trim().replace(/\\/g, '/');
  return p === '' || p === '/' || p === '.';
}

/** Русское склонение по числу: «1 объект», «2 объекта», «5 объектов». */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(n) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}
