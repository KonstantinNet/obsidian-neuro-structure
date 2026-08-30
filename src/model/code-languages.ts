/**
 * Какие файлы плагин умеет показывать как код и каким языком их подсвечивать.
 *
 * Это отдельная ось от иерархии: код лежит в папках-хранилищах (§4.3), узлами
 * не является и схеме не подчиняется. Здесь только «чем это открыть».
 *
 * Модуль чистый: ни `obsidian`, ни Prism (§16.7).
 */

export interface CodeLanguage {
  /** Идентификатор грамматики Prism. */
  prism: string;
  /** Подпись в шапке вью. */
  label: string;
}

/**
 * Расширение → язык. Ключи без точки и в нижнем регистре.
 * `markdown` и `canvas` сюда не входят намеренно: их открывает сам Obsidian,
 * перехватывать их было бы вредительством.
 */
export const CODE_LANGUAGES: Record<string, CodeLanguage> = {
  js: { prism: 'javascript', label: 'JavaScript' },
  mjs: { prism: 'javascript', label: 'JavaScript' },
  cjs: { prism: 'javascript', label: 'JavaScript' },
  jsx: { prism: 'jsx', label: 'JSX' },
  ts: { prism: 'typescript', label: 'TypeScript' },
  mts: { prism: 'typescript', label: 'TypeScript' },
  cts: { prism: 'typescript', label: 'TypeScript' },
  tsx: { prism: 'tsx', label: 'TSX' },

  py: { prism: 'python', label: 'Python' },
  pyi: { prism: 'python', label: 'Python' },
  go: { prism: 'go', label: 'Go' },
  rs: { prism: 'rust', label: 'Rust' },
  cs: { prism: 'csharp', label: 'C#' },
  java: { prism: 'java', label: 'Java' },
  c: { prism: 'c', label: 'C' },
  h: { prism: 'c', label: 'C' },
  cpp: { prism: 'cpp', label: 'C++' },
  cc: { prism: 'cpp', label: 'C++' },
  cxx: { prism: 'cpp', label: 'C++' },
  hpp: { prism: 'cpp', label: 'C++' },
  hh: { prism: 'cpp', label: 'C++' },

  sql: { prism: 'sql', label: 'SQL' },
  sh: { prism: 'bash', label: 'Shell' },
  bash: { prism: 'bash', label: 'Shell' },
  zsh: { prism: 'bash', label: 'Shell' },

  yaml: { prism: 'yaml', label: 'YAML' },
  yml: { prism: 'yaml', label: 'YAML' },
  json: { prism: 'json', label: 'JSON' },
  jsonc: { prism: 'json', label: 'JSON' },
  toml: { prism: 'toml', label: 'TOML' },
  ini: { prism: 'ini', label: 'INI' },
  cfg: { prism: 'ini', label: 'INI' },
  conf: { prism: 'ini', label: 'INI' },
  env: { prism: 'ini', label: 'ENV' },

  html: { prism: 'markup', label: 'HTML' },
  htm: { prism: 'markup', label: 'HTML' },
  xml: { prism: 'markup', label: 'XML' },
  svg: { prism: 'markup', label: 'SVG' },
  css: { prism: 'css', label: 'CSS' },

  dockerfile: { prism: 'docker', label: 'Dockerfile' },
  mk: { prism: 'makefile', label: 'Makefile' },
  txt: { prism: '', label: 'Текст' },
  log: { prism: '', label: 'Лог' },
};

/** Расширения, которые плагин берёт на себя по умолчанию. */
export const DEFAULT_CODE_EXTENSIONS: string[] = Object.keys(CODE_LANGUAGES);

/**
 * Расширения, которые перехватывать нельзя ни при каких настройках:
 * их обслуживает сам Obsidian, и подмена сломала бы редактор и канвасы.
 */
export const RESERVED_EXTENSIONS = new Set([
  'md', 'markdown', 'canvas', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg',
  'webp', 'bmp', 'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'flac', 'm4a',
]);

export function normalizeExtension(raw: string): string {
  return raw.trim().replace(/^\./, '').toLowerCase();
}

/** Язык для расширения; `null` — файл не наш. */
export function languageFor(extension: string): CodeLanguage | null {
  return CODE_LANGUAGES[normalizeExtension(extension)] ?? null;
}

/**
 * Отфильтровывает то, что перехватывать нельзя, и убирает дубли.
 * `svg` из списка выпадает: Obsidian показывает его картинкой, и это правильнее.
 */
export function sanitizeExtensions(list: string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const ext = normalizeExtension(raw);
    if (ext === '' || RESERVED_EXTENSIONS.has(ext) || out.includes(ext)) continue;
    out.push(ext);
  }
  return out;
}

/** Подпись языка для шапки; для неизвестного расширения — само расширение. */
export function labelFor(extension: string): string {
  const known = languageFor(extension);
  if (known) return known.label;
  const ext = normalizeExtension(extension).toUpperCase();
  return ext === '' ? 'Файл' : ext;
}
