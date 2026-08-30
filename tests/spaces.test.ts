/** §16.2 — разбор .neuro/spaces.yaml. */
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import {
  appendSpaceBlock,
  listSpacePaths,
  parseSpacesYaml,
  removeSpaceBlock,
  spacesTemplate,
} from '../src/model/spaces';
import { DEFAULT_SCHEMA } from '../src/model/schema';

const parse = (t: string) => yaml.load(t);

/** Пример прямо из §16.2. */
const SPEC_EXAMPLE = `
spaces:
  - path: "Знания/Книги"
    zone: sync
    structure:
      mode: strict
      levels: [book, chapter, topic]
      canvas_container: false
      number_prefix: true

  - path: "Работа"
    zone: sync
    ai: { cloud_models: false }

  - path: "Дом"
    zone: local
`;

describe('parseSpacesYaml', () => {
  it('разбирает пример из ТЗ', () => {
    const { spaces, problems } = parseSpacesYaml(SPEC_EXAMPLE, parse);
    expect(problems).toEqual([]);
    expect(spaces).toHaveLength(3);

    const knowledge = spaces[0];
    expect(knowledge.path).toBe('Знания/Книги');
    expect(knowledge.mode).toBe('strict');
    expect(knowledge.zone).toBe('sync');
    expect(knowledge.canvasContainer).toBe(false);
    expect(knowledge.numberPrefix).toBe(true);
    expect(knowledge.levels.map((l) => l.name)).toEqual(['book', 'chapter', 'topic']);
  });

  it('пространство без блока structure — свободное, guard молчит', () => {
    const { spaces } = parseSpacesYaml(SPEC_EXAMPLE, parse);
    expect(spaces[1].path).toBe('Работа');
    expect(spaces[1].mode).toBe('off');
    expect(spaces[2].mode).toBe('off');
    expect(spaces[2].zone).toBe('local');
  });

  it('mode по умолчанию strict, неизвестный mode отмечается проблемой', () => {
    const { spaces, problems } = parseSpacesYaml(
      'spaces:\n  - path: A\n    structure:\n      mode: очень-строго\n',
      parse,
    );
    expect(spaces[0].mode).toBe('strict');
    expect(problems[0]).toContain('неизвестный mode');
  });

  it('structure без mode считается строгим', () => {
    const { spaces } = parseSpacesYaml('spaces:\n  - path: A\n    structure:\n      number_prefix: false\n', parse);
    expect(spaces[0].mode).toBe('strict');
    expect(spaces[0].numberPrefix).toBe(false);
  });

  it('уровни можно задать объектами', () => {
    const text = `
spaces:
  - path: A
    structure:
      mode: soft
      levels:
        - { name: part, label: Часть, allowedChildren: [section], allowedKinds: [note] }
        - { name: section, label: Раздел, allowedChildren: [], allowedKinds: [note, canvas] }
`;
    const { spaces } = parseSpacesYaml(text, parse);
    expect(spaces[0].levels.map((l) => l.label)).toEqual(['Часть', 'Раздел']);
    expect(spaces[0].levels[1].allowedKinds).toEqual(['note', 'canvas']);
  });

  it('неизвестное имя уровня отмечается, но не ломает конфиг', () => {
    const { spaces, problems } = parseSpacesYaml(
      'spaces:\n  - path: A\n    structure:\n      levels: [book, выдуманный]\n',
      parse,
    );
    expect(spaces[0].levels.map((l) => l.name)).toEqual(['book']);
    expect(problems[0]).toContain('выдуманный');
  });

  it('путь нормализуется', () => {
    const { spaces } = parseSpacesYaml('spaces:\n  - path: "/Знания/Книги/"\n', parse);
    expect(spaces[0].path).toBe('Знания/Книги');
  });

  it('пространство без path пропускается', () => {
    const { spaces, problems } = parseSpacesYaml('spaces:\n  - zone: sync\n', parse);
    expect(spaces).toEqual([]);
    expect(problems[0]).toContain('без поля `path`');
  });

  it('битый YAML не роняет плагин', () => {
    const { spaces, problems } = parseSpacesYaml('spaces:\n  - [[[', parse);
    expect(spaces).toEqual([]);
    expect(problems[0]).toContain('не разобрался');
  });

  it('файл без ключа spaces отмечается проблемой', () => {
    const { spaces, problems } = parseSpacesYaml('other: 1\n', parse);
    expect(spaces).toEqual([]);
    expect(problems[0]).toContain('нет списка');
  });

  it('пустой файл даёт пустой список без падения', () => {
    expect(parseSpacesYaml('', parse)).toEqual({ spaces: [], problems: [] });
  });

  it('дефолтные уровни подставляются, когда levels не указаны', () => {
    const { spaces } = parseSpacesYaml('spaces:\n  - path: A\n    structure:\n      mode: soft\n', parse);
    expect(spaces[0].levels).toEqual(DEFAULT_SCHEMA);
  });

  it('заготовка файла сама разбирается и даёт строгое пространство', () => {
    const { spaces, problems } = parseSpacesYaml(spacesTemplate('Знания'), parse);
    expect(problems).toEqual([]);
    expect(spaces[0]).toMatchObject({ path: 'Знания', mode: 'strict', zone: 'sync' });
  });
});

/**
 * Объявление пространства правит текст, а не пересобирает документ:
 * пересборка через сериализатор стёрла бы комментарии и порядок,
 * которые человек писал руками.
 */
describe('правка списка пространств', () => {
  const base = `# комментарий сверху
spaces:
  - path: "Знания"
    zone: sync
    structure:
      mode: strict
      levels: [book, chapter, topic]
`;

  it('дописывает новое пространство, не трогая старое и комментарии', () => {
    const next = appendSpaceBlock(base, 'Работа');
    expect(next).not.toBeNull();
    expect(next).toContain('# комментарий сверху');
    expect(listSpacePaths(next!)).toEqual(['Знания', 'Работа']);
  });

  it('повторное объявление отклоняется', () => {
    expect(appendSpaceBlock(base, 'Знания')).toBeNull();
  });

  it('заводит секцию spaces, если её ещё нет', () => {
    const next = appendSpaceBlock('# пусто пока\n', 'Знания');
    expect(next).toContain('spaces:');
    expect(listSpacePaths(next!)).toEqual(['Знания']);
  });

  it('убирает пространство целиком, вместе с его блоком structure', () => {
    const two = appendSpaceBlock(base, 'Работа')!;
    const next = removeSpaceBlock(two, 'Знания');
    expect(listSpacePaths(next!)).toEqual(['Работа']);
    expect(next).not.toContain('levels: [book, chapter, topic]\n  - path');
  });

  it('удаление того, чего нет, ничего не портит', () => {
    expect(removeSpaceBlock(base, 'Архив')).toBeNull();
  });

  it('дописанное пространство читается разбором', () => {
    const next = appendSpaceBlock(base, 'Работа')!;
    const parsed = parseSpacesYaml(next, (t) => parse(t));
    expect(parsed.spaces.map((s) => s.path)).toEqual(['Знания', 'Работа']);
    expect(parsed.problems).toEqual([]);
  });
});
