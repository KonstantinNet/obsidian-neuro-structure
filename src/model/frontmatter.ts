/**
 * Генерация frontmatter-блока и управляемого оглавления детей (§10.5).
 * Чистые функции: правку файлов делает ops-слой через `vault.process`.
 */

export type FrontmatterValue = string | number | boolean;

/** YAML-блок для нового файла. Значения простые — кавычим только когда надо. */
export function frontmatterBlock(fields: Record<string, FrontmatterValue | undefined>): string {
  const lines: string[] = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    lines.push(`${key}: ${formatScalar(value)}`);
  }
  lines.push('---');
  return lines.join('\n') + '\n';
}

function formatScalar(value: FrontmatterValue): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  /*
   * Помимо очевидных спецсимволов в начале: ` #` посреди значения начинает
   * YAML-комментарий (обрезал бы описание молча), `:` в конце ломает разбор
   * всего блока (узел терял uid — каскад PARENT_MISMATCH), перевод строки рвёт
   * блок так же. Числоподобное проверяем через Number(), а не регексом: `12e5`,
   * `0x1A` и `.5` парсер YAML тоже прочтёт числом, и строка молча пропадёт.
   */
  const needsQuotes =
    /^[\s>|&*!%@`'"[{#-]|[:#]\s|\s#|:$|\s$|^$|[\n\r]/.test(value) ||
    /^(true|false|null|~)$/i.test(value) ||
    !Number.isNaN(Number(value));
  return needsQuotes ? JSON.stringify(value) : value;
}

export const CHILDREN_BLOCK_START = '%% ns:children %%';
export const CHILDREN_BLOCK_END = '%% /ns:children %%';

/**
 * Вставляет/обновляет управляемый блок оглавления (§10.5).
 * Блок перегенерируется целиком; всё остальное содержимое файла не трогается.
 * `links` — уже готовые строки ссылок (генерирует их FileManager по настройкам vault).
 */
export function renderChildrenBlock(links: string[]): string {
  const body = links.length > 0 ? links.map((l) => `- ${l}`).join('\n') : '';
  return [CHILDREN_BLOCK_START, body, CHILDREN_BLOCK_END].filter((s) => s !== '').join('\n');
}

export function upsertChildrenBlock(source: string, links: string[]): string {
  const block = renderChildrenBlock(links);
  const startIdx = source.indexOf(CHILDREN_BLOCK_START);
  const endIdx = source.indexOf(CHILDREN_BLOCK_END);

  if (startIdx !== -1 && endIdx > startIdx) {
    const before = source.slice(0, startIdx);
    const after = source.slice(endIdx + CHILDREN_BLOCK_END.length);
    return before + block + after;
  }
  if (links.length === 0) return source;

  const trimmed = source.replace(/\s+$/, '');
  return trimmed === '' ? block + '\n' : `${trimmed}\n\n${block}\n`;
}

/** Убирает блок целиком — нужно, когда настройка выключается. */
export function removeChildrenBlock(source: string): string {
  const startIdx = source.indexOf(CHILDREN_BLOCK_START);
  const endIdx = source.indexOf(CHILDREN_BLOCK_END);
  if (startIdx === -1 || endIdx <= startIdx) return source;
  const before = source.slice(0, startIdx).replace(/\s+$/, '');
  const after = source.slice(endIdx + CHILDREN_BLOCK_END.length).replace(/^\s+/, '');
  if (before === '') return after;
  if (after === '') return before;
  // Между соседними кусками остаётся ровно одна пустая строка.
  return `${before}\n\n${after}`;
}
