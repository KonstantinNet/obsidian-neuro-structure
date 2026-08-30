/**
 * §15 — парсинг и фильтрация CanvasData.
 * Прямо покрывает пункты 4–7 и 12 ручного чек-листа (§15).
 */
import { describe, expect, it } from 'vitest';
import { EMPTY_CANVAS, filterCanvas } from '../src/model/canvas';
import { isAncestorPathOf } from '../src/util/paths';

const ancestor = (candidate: string, self: string) => isAncestorPathOf(candidate, self);

const SELF = 'A/B/схема.canvas';

function canvasWith(files: string[]): string {
  return JSON.stringify({
    nodes: files.map((file, i) => ({ id: `n${i}`, type: 'file', file, x: 0, y: 0, width: 400, height: 400 })),
    edges: files.slice(1).map((_, i) => ({ id: `e${i}`, fromNode: 'n0', toNode: `n${i + 1}` })),
  });
}

describe('filterCanvas', () => {
  it('§15.4 — ссылка на сам канвас убирается', () => {
    const result = filterCanvas(canvasWith([SELF]), SELF, ancestor);
    expect(result.removed).toEqual([SELF]);
    expect(result.codes).toEqual(['CANVAS_SELF_REF']);
    expect(JSON.parse(result.text).nodes).toEqual([]);
  });

  it('§15.5 — ссылка на родителя убирается', () => {
    const result = filterCanvas(canvasWith(['A/B/_index.md']), SELF, ancestor);
    expect(result.removed).toEqual(['A/B/_index.md']);
    expect(result.codes).toEqual(['CANVAS_ANCESTOR_REF']);
  });

  it('§15.6 — ссылка на деда убирается', () => {
    const result = filterCanvas(canvasWith(['A/_index.md']), SELF, ancestor);
    expect(result.removed).toEqual(['A/_index.md']);
  });

  it('§15.7 — соседняя тема остаётся: это ассоциативная связь (§3)', () => {
    const result = filterCanvas(canvasWith(['A/B/соседняя тема.md']), SELF, ancestor);
    expect(result.removed).toEqual([]);
    expect(result.text).toBe(canvasWith(['A/B/соседняя тема.md']));
  });

  it('потомок остаётся: вложение вниз рекурсии не даёт', () => {
    const result = filterCanvas(canvasWith(['A/B/C/_index.md']), SELF, ancestor);
    expect(result.removed).toEqual([]);
  });

  it('ссылка в чужую ветку остаётся', () => {
    const result = filterCanvas(canvasWith(['X/Y/тема.md']), SELF, ancestor);
    expect(result.removed).toEqual([]);
  });

  it('рёбра удалённых нод тоже убираются', () => {
    const raw = canvasWith(['A/B/сосед.md', SELF, 'A/_index.md']);
    const result = filterCanvas(raw, SELF, ancestor);
    const data = JSON.parse(result.text);
    expect(data.nodes.map((n: { file: string }) => n.file)).toEqual(['A/B/сосед.md']);
    expect(data.edges).toEqual([]);
  });

  it('ноды не-file типа не трогаются', () => {
    const raw = JSON.stringify({
      nodes: [
        { id: 'a', type: 'text', text: 'привет' },
        { id: 'b', type: 'file', file: SELF },
      ],
      edges: [],
    });
    const data = JSON.parse(filterCanvas(raw, SELF, ancestor).text);
    expect(data.nodes).toEqual([{ id: 'a', type: 'text', text: 'привет' }]);
  });

  it('§15.12 — битый JSON не трогаем и не падаем', () => {
    const broken = '{"nodes": [{"id": "a", "type": "file", "file": "A/B/схем';
    const result = filterCanvas(broken, SELF, ancestor);
    expect(result.malformed).toBe(true);
    expect(result.text).toBe(broken);
    expect(result.removed).toEqual([]);
  });

  it('JSON без nodes считается битым и не переписывается', () => {
    const result = filterCanvas('{"что-то": 1}', SELF, ancestor);
    expect(result.malformed).toBe(true);
    expect(result.text).toBe('{"что-то": 1}');
  });

  it('пустой массив null-ов не ломает фильтр', () => {
    const raw = JSON.stringify({ nodes: [null, { id: 'x', type: 'file' }], edges: [] });
    expect(() => filterCanvas(raw, SELF, ancestor)).not.toThrow();
    expect(filterCanvas(raw, SELF, ancestor).removed).toEqual([]);
  });

  it('без нарушений текст возвращается байт в байт', () => {
    const raw = '{"nodes":[],"edges":[]}';
    expect(filterCanvas(raw, SELF, ancestor).text).toBe(raw);
  });

  it('пути нормализуются перед сравнением', () => {
    const raw = canvasWith(['./A/B/схема.canvas']);
    expect(filterCanvas(raw, SELF, ancestor).removed).toEqual(['./A/B/схема.canvas']);
  });

  it('EMPTY_CANVAS — валидный JSONCanvas', () => {
    expect(JSON.parse(EMPTY_CANVAS)).toEqual({ nodes: [], edges: [] });
  });

  it('канвас-лист рядом с соседом-канвасом: предком не считается', () => {
    const result = filterCanvas(canvasWith(['A/B/другой.canvas']), SELF, ancestor);
    expect(result.removed).toEqual([]);
  });
});
