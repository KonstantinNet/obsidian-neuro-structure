/**
 * Чтение `.neuro/spaces.yaml` (§16.2).
 *
 * Настройка `roots` из §12 отменена: один файл описывает пространство целиком —
 * зону, правила ИИ, свежесть и структуру. Два конкурирующих места для «настроек
 * папки» — это гарантированное расхождение через полгода.
 *
 * Парсер YAML передаётся аргументом (в плагине — `parseYaml` из obsidian,
 * в тестах — js-yaml), чтобы модуль оставался свободным от зависимостей (§16.7).
 */
import { normalizePath } from '../util/paths';
import { DEFAULT_SCHEMA } from './schema';
import type { LevelDef } from './schema';
import type { SpaceConfig } from './index-store';
import type { Zone } from './types';

export const SPACES_FILE = '.neuro/spaces.yaml';

export type YamlParser = (text: string) => unknown;

export interface SpacesParseResult {
  spaces: SpaceConfig[];
  /** Проблемы конфига — показываем в настройках, но работу не блокируем. */
  problems: string[];
}

const MODES = ['off', 'soft', 'strict', 'hard'] as const;
const ZONES: Zone[] = ['local', 'sync', 'shared', 'public'];

/**
 * Разбор spaces.yaml. Пространство без блока `structure` — свободное:
 * guard молчит, дерево его не показывает как строгое.
 */
export function parseSpacesYaml(
  text: string,
  parse: YamlParser,
  defaults: { levels?: LevelDef[]; numberPrefix?: boolean; canvasContainer?: boolean } = {},
): SpacesParseResult {
  const problems: string[] = [];
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    return { spaces: [], problems: [`spaces.yaml не разобрался: ${(err as Error).message}`] };
  }
  if (!doc || typeof doc !== 'object') return { spaces: [], problems };

  const rawSpaces = (doc as Record<string, unknown>)['spaces'];
  if (!Array.isArray(rawSpaces)) {
    problems.push('В spaces.yaml нет списка `spaces:`');
    return { spaces: [], problems };
  }

  const spaces: SpaceConfig[] = [];
  for (const raw of rawSpaces) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    /*
     * `path: "/"` — весь vault целиком. Пустая строка после нормализации
     * означает корень, поэтому «нет поля path» отличаем по отсутствию ключа,
     * а не по пустому значению: иначе корень было бы не выразить.
     */
    const rawPath = entry['path'];
    const path = typeof rawPath === 'string' ? normalizePath(rawPath) : null;
    if (path === null) {
      problems.push('Пространство без поля `path` пропущено');
      continue;
    }

    const zone = typeof entry['zone'] === 'string' && (ZONES as string[]).includes(entry['zone'])
      ? (entry['zone'] as Zone)
      : undefined;

    const structure = entry['structure'];
    if (!structure || typeof structure !== 'object') {
      // Блока structure нет ⇒ пространство свободное (§16.2).
      spaces.push({
        path,
        mode: 'off',
        levels: defaults.levels ?? DEFAULT_SCHEMA,
        canvasContainer: defaults.canvasContainer ?? false,
        numberPrefix: defaults.numberPrefix ?? false,
        zone,
      });
      continue;
    }

    const st = structure as Record<string, unknown>;
    const modeRaw = st['mode'];
    const mode = typeof modeRaw === 'string' && (MODES as readonly string[]).includes(modeRaw)
      ? (modeRaw as SpaceConfig['mode'])
      : 'strict';
    if (modeRaw !== undefined && mode !== modeRaw) {
      problems.push(`«${path}»: неизвестный mode «${JSON.stringify(modeRaw)}», взят strict`);
    }

    spaces.push({
      path,
      mode,
      levels: resolveLevels(st['levels'], defaults.levels ?? DEFAULT_SCHEMA, path, problems),
      canvasContainer: st['canvas_container'] === true,
      // По умолчанию префиксов нет: они видны везде, где Obsidian показывает
      // имя файла, — в графе прежде всего. Порядок держится на `ns-order`.
      numberPrefix: st['number_prefix'] === true,
      zone,
    });
  }

  return { spaces, problems };
}

/**
 * `levels: [book, chapter, topic]` — имена из общей схемы; либо полные объекты уровней.
 */
function resolveLevels(
  raw: unknown,
  catalogue: LevelDef[],
  spacePath: string,
  problems: string[],
): LevelDef[] {
  if (!Array.isArray(raw) || raw.length === 0) return catalogue;
  const out: LevelDef[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const found = catalogue.find((l) => l.name === item) ?? DEFAULT_SCHEMA.find((l) => l.name === item);
      if (found) out.push(found);
      else problems.push(`«${spacePath}»: уровень «${item}» не найден в схеме`);
      continue;
    }
    if (item && typeof item === 'object') {
      const level = normalizeLevel(item as Record<string, unknown>);
      if (level) out.push(level);
      else problems.push(`«${spacePath}»: уровень без имени пропущен`);
    }
  }
  return out.length > 0 ? out : catalogue;
}

export function normalizeLevel(raw: Record<string, unknown>): LevelDef | null {
  const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
  if (name === '') return null;
  const kinds: ('note' | 'canvas')[] = Array.isArray(raw['allowedKinds'])
    ? (raw['allowedKinds'].filter((k): k is 'note' | 'canvas' => k === 'note' || k === 'canvas'))
    : ['note', 'canvas'];
  return {
    name,
    label: typeof raw['label'] === 'string' ? raw['label'] : name,
    icon: typeof raw['icon'] === 'string' ? raw['icon'] : 'file-text',
    allowedChildren: Array.isArray(raw['allowedChildren'])
      ? raw['allowedChildren'].filter((c): c is string => typeof c === 'string')
      : [],
    allowedKinds: kinds.length > 0 ? kinds : ['note', 'canvas'],
    container: raw['container'] !== false,
  };
}

/** Заготовка файла — создаётся командой «Создать spaces.yaml». */
export function spacesTemplate(firstSpacePath: string): string {
  return `# .neuro/spaces.yaml — описание пространств Нейромозга.
# Блок structure читает плагин Neuro Structure (§16.2).
# Пространство без блока structure остаётся обычным Obsidian: guard молчит.
spaces:
  - path: "${firstSpacePath}"
    zone: sync
    structure:
      mode: strict          # off | soft | strict | hard
      levels: [book, chapter, topic]
      canvas_container: false
      number_prefix: false
`;
}

/**
 * Блок одного пространства. Отдельно от шаблона: им дописывают существующий
 * файл, когда человек объявляет пространством ещё одну папку.
 */
export function spaceBlock(path: string, mode = 'strict'): string {
  // Корень записываем как «/»: пустые кавычки в yaml читаются как опечатка.
  return `  - path: "${path === '' ? '/' : path}"
    zone: sync
    structure:
      mode: ${mode}          # off | soft | strict | hard
      levels: [book, chapter, topic]
      canvas_container: false
      number_prefix: false
`;
}

/**
 * Дописывает пространство в текст spaces.yaml.
 *
 * Работа с текстом, а не с разобранным документом, — сознательно: перезапись
 * через сериализатор стёрла бы комментарии и порядок, которые человек писал
 * руками. Возвращает `null`, если такое пространство уже описано.
 */
export function appendSpaceBlock(text: string, path: string, mode = 'strict'): string | null {
  const target = normalizePath(path);
  if (listSpacePaths(text).includes(target)) return null;

  const block = spaceBlock(target, mode);
  if (!/^\s*spaces\s*:/m.test(text)) {
    const head = text.trim() === '' ? '' : `${text.replace(/\s*$/, '')}\n\n`;
    return `${head}spaces:\n${block}`;
  }
  return `${text.replace(/\s*$/, '')}\n${block}`;
}

/**
 * Убирает пространство из текста: от его строки `- path:` до следующей записи
 * того же уровня или конца файла. Возвращает `null`, если его там не было.
 */
export function removeSpaceBlock(text: string, path: string): string | null {
  const target = normalizePath(path);
  const lines = text.split('\n');
  const start = lines.findIndex((line) => pathInEntry(line) === target);
  if (start === -1) return null;

  const indent = lines[start].search(/\S/);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    // Пустая строка внутри блока — ещё не конец: конец задаёт следующая запись.
    if (line.trim() !== '' && line.search(/\S/) <= indent) break;
    end += 1;
  }

  const rest = [...lines.slice(0, start), ...lines.slice(end)];
  return rest.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Пути всех пространств, перечисленных в тексте. */
export function listSpacePaths(text: string): string[] {
  return text
    .split('\n')
    .map(pathInEntry)
    .filter((p): p is string => p !== null);
}

/** `  - path: "Знания"` → `Знания`. Строка не-записи даёт null. */
function pathInEntry(line: string): string | null {
  const match = /^\s*-\s*path\s*:\s*(.+?)\s*$/.exec(line);
  if (!match) return null;
  let value = match[1];
  // Хвостовой комментарий — не часть пути. Файл правится человеком, и
  // `- path: "Знания" # главное` — легальная строка, а не опечатка.
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : null;
  if (quote) {
    const close = value.indexOf(quote, 1);
    if (close !== -1) value = value.slice(1, close);
  } else {
    value = value.replace(/\s+#.*$/, '');
  }
  return normalizePath(value.trim());
}

/**
 * Переключает `number_prefix` во всех пространствах текста.
 *
 * Опять правка текста, а не пересборка документа: комментарии и порядок,
 * написанные человеком, обязаны пережить нашу правку.
 */
export function setNumberPrefix(text: string, enabled: boolean): string {
  return text.replace(/^(\s*number_prefix\s*:\s*)(true|false)/gm, `$1${enabled}`);
}
