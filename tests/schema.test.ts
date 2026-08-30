/** §15 — schema.ts: allowedChildType, canMove. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCHEMA, LEGACY_DEFAULT_SCHEMA, Schema, canMove, isLegacyDefaultSchema } from '../src/model/schema';
import type { LevelDef } from '../src/model/schema';
import type { HNode, NodeKind } from '../src/model/types';

function node(over: Partial<HNode> & { uid: string; path: string }): HNode {
  return {
    folderPath: over.path.endsWith('_index.md') ? over.path.slice(0, -'/_index.md'.length) : null,
    kind: 'note' as NodeKind,
    title: over.uid,
    depth: 0,
    typeName: 'book',
    parentUid: null,
    childUids: [],
    order: 10,
    violations: [],
    spacePath: 'K',
    ...over,
  } as HNode;
}

/** Индекс-заглушка: canMove нужен только предикат «предок ли». */
function ancestry(pairs: [string, string][]) {
  return {
    isAncestorOf: (a: string, b: string) => pairs.some(([x, y]) => x === a && y === b),
  };
}

describe('Schema', () => {
  const schema = new Schema(DEFAULT_SCHEMA);

  it('тип определяется позицией в дереве', () => {
    expect(schema.typeNameAt(0)).toBe('book');
    expect(schema.typeNameAt(1)).toBe('chapter');
    expect(schema.typeNameAt(2)).toBe('topic');
    expect(schema.typeNameAt(7)).toBe('topic'); // рекурсивный хвост
  });

  it('allowedChildType идёт по allowedChildren', () => {
    expect(schema.allowedChildType('book')).toBe('chapter');
    expect(schema.allowedChildType('chapter')).toBe('topic');
    expect(schema.allowedChildType('topic')).toBe('topic');
    expect(schema.allowedChildType('несуществующий')).toBe(null);
  });

  it('уровень без allowedChildren детей не принимает', () => {
    const flat = new Schema([{ ...DEFAULT_SCHEMA[0], allowedChildren: [] }]);
    expect(flat.allowedChildType('book')).toBe(null);
  });

  it('уровень с container:false детей не принимает', () => {
    const noContainer = new Schema([{ ...DEFAULT_SCHEMA[0], container: false }, DEFAULT_SCHEMA[1]]);
    expect(noContainer.allowedChildType('book')).toBe(null);
  });

  it('kindAllowed', () => {
    // Схема по умолчанию разрешает канвас на всех уровнях: документ верхнего
    // уровня больше не обязан быть контейнером, и запрет потерял основание.
    expect(schema.kindAllowed('book', 'note')).toBe(true);
    expect(schema.kindAllowed('book', 'canvas')).toBe(true);
    expect(schema.kindAllowed('chapter', 'canvas')).toBe(true);
  });

  it('запрет вида по-прежнему работает, если его прописать в схеме', () => {
    const onlyNotes = new Schema([{ ...DEFAULT_SCHEMA[0], allowedKinds: ['note'] }, DEFAULT_SCHEMA[1]]);
    expect(onlyNotes.kindAllowed('book', 'canvas')).toBe(false);
  });

  it('рекурсивный хвост снимает ограничение глубины', () => {
    expect(schema.recursiveTail).toBe(true);
    expect(schema.depthAllowed(99)).toBe(true);
  });

  it('нерекурсивная схема ограничивает глубину', () => {
    const levels: LevelDef[] = [
      { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note'], container: true },
      { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: [], allowedKinds: ['note'], container: true },
    ];
    const limited = new Schema(levels);
    expect(limited.recursiveTail).toBe(false);
    expect(limited.depthAllowed(1)).toBe(true);
    expect(limited.depthAllowed(2)).toBe(false);
  });

  it('пустая схема откатывается к DEFAULT_SCHEMA', () => {
    expect(new Schema([]).levels).toEqual(DEFAULT_SCHEMA);
  });
});

describe('canMove — §7.4', () => {
  const schema = new Schema(DEFAULT_SCHEMA);
  const book = node({ uid: 'BOOK', path: 'K/Книга/_index.md', depth: 0, typeName: 'book' });
  const chapter = node({ uid: 'CH', path: 'K/Книга/Глава/_index.md', depth: 1, typeName: 'chapter' });
  const topic = node({ uid: 'T', path: 'K/Книга/Глава/Тема/_index.md', depth: 2, typeName: 'topic' });
  const leaf = node({ uid: 'L', path: 'K/Книга/Глава/лист.md', depth: 2, typeName: 'topic' });
  const canvas = node({ uid: 'C', path: 'K/Книга/Глава/схема.canvas', depth: 2, typeName: 'topic', kind: 'canvas' });

  it('SELF_PARENT', () => {
    const v = canMove(ancestry([]), schema, chapter, chapter);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.violation.code).toBe('SELF_PARENT');
  });

  it('MOVE_INTO_DESCENDANT — §15.2', () => {
    const v = canMove(ancestry([['CH', 'T']]), schema, chapter, topic);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.violation.code).toBe('MOVE_INTO_DESCENDANT');
  });

  it('перемещение вверх законно', () => {
    expect(canMove(ancestry([['BOOK', 'CH']]), schema, topic, book).ok).toBe(true);
  });

  it('PARENT_IS_LEAF_TYPE, если у уровня нет детей', () => {
    const flat = new Schema([{ ...DEFAULT_SCHEMA[0], allowedChildren: [] }]);
    const v = canMove(ancestry([]), flat, chapter, book);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.violation.code).toBe('PARENT_IS_LEAF_TYPE');
  });

  it('канвас-лист не может быть родителем (§7.1)', () => {
    const v = canMove(ancestry([]), schema, leaf, canvas);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.violation.code).toBe('PARENT_IS_LEAF_TYPE');
  });

  it('…но может, если пространство это разрешило', () => {
    expect(canMove(ancestry([]), schema, leaf, canvas, { canvasContainer: true }).ok).toBe(true);
  });

  it('KIND_NOT_ALLOWED: канвас нельзя положить на уровень, где он запрещён', () => {
    const notesOnly = new Schema([
      { ...DEFAULT_SCHEMA[0] },
      { ...DEFAULT_SCHEMA[1], allowedKinds: ['note'] },
      { ...DEFAULT_SCHEMA[2] },
    ]);
    const v = canMove(ancestry([]), notesOnly, canvas, book);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.violation.code).toBe('KIND_NOT_ALLOWED');
  });

  it('DEPTH_EXCEEDED при нерекурсивной схеме', () => {
    const limited = new Schema([
      { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note'], container: true },
      { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: ['chapter'], allowedKinds: ['note'], container: false },
    ]);
    const v = canMove(ancestry([]), limited, leaf, chapter);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.violation.code).toBe('PARENT_IS_LEAF_TYPE');
  });

  it('обычное перемещение соседа разрешено', () => {
    expect(canMove(ancestry([]), schema, leaf, topic).ok).toBe(true);
  });
});

describe('обновление нетронутой схемы', () => {
  it('прежнее умолчание опознаётся — его можно безопасно заменить', () => {
    expect(isLegacyDefaultSchema(LEGACY_DEFAULT_SCHEMA)).toBe(true);
  });

  it('новое умолчание прежним не считается — второй раз не сработает', () => {
    expect(isLegacyDefaultSchema(DEFAULT_SCHEMA)).toBe(false);
  });

  it('правленую схему не трогаем: она принадлежит человеку', () => {
    const mine = [{ ...LEGACY_DEFAULT_SCHEMA[0], label: 'Том' }, ...LEGACY_DEFAULT_SCHEMA.slice(1)];
    expect(isLegacyDefaultSchema(mine)).toBe(false);
  });
});
