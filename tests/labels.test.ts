/** Цветные метки: их ставит человек, и только там, где нужно. */
import { describe, expect, it } from 'vitest';
import { LABEL_COLORS, effectiveLabel, isLabelColor, labelColor, labelTitle, readLabel, readTitleColor } from '../src/model/labels';

describe('палитра', () => {
  it('имена уникальны, подписи и токены заполнены', () => {
    expect(new Set(LABEL_COLORS.map((c) => c.name)).size).toBe(LABEL_COLORS.length);
    expect(LABEL_COLORS.every((c) => c.title !== '' && c.token.startsWith('var(--color-'))).toBe(true);
  });

  it('цвета берутся из темы, а не задаются числами', () => {
    for (const c of LABEL_COLORS) expect(c.token).toMatch(/^var\(--color-[a-z]+\)$/);
  });
});

describe('чтение из frontmatter', () => {
  it('известный цвет принимается, регистр не важен', () => {
    expect(readLabel('red')).toBe('red');
    expect(readLabel(' GREEN ')).toBe('green');
  });

  it('чужое значение не ломает узел, а просто игнорируется', () => {
    expect(readLabel('салатовый')).toBeUndefined();
    expect(readLabel(42)).toBeUndefined();
    expect(readLabel(undefined)).toBeUndefined();
    expect(readLabel('')).toBeUndefined();
  });

  it('isLabelColor отсекает мусор', () => {
    expect(isLabelColor('blue')).toBe(true);
    expect(isLabelColor('blue ')).toBe(false);
  });
});

describe('подписи', () => {
  it('без метки — так и говорим', () => {
    expect(labelTitle(undefined)).toBe('Без метки');
    expect(labelColor(undefined)).toBe(null);
    expect(labelColor('нет такого')).toBe(null);
  });

  it('известная метка называется по-русски', () => {
    expect(labelTitle('red')).toBe('Красная');
  });
});

/**
 * Цвет названия и метка — две независимые оси, но на одной строке.
 * Два разных цвета читаются как ошибка, поэтому точка по умолчанию следует
 * за цветом названия; оставить ей свой цвет можно только явно.
 */
describe('цвет названия и метка', () => {
  it('без цвета названия точка своя', () => {
    expect(effectiveLabel('red', undefined, false)).toBe('red');
  });

  it('с цветом названия точка перекрашивается в него', () => {
    expect(effectiveLabel('red', 'blue', false)).toBe('blue');
  });

  it('галочка возвращает точке её собственный цвет', () => {
    expect(effectiveLabel('red', 'blue', true)).toBe('red');
  });

  it('без метки точки нет, какой бы ни был цвет названия', () => {
    expect(effectiveLabel(undefined, 'blue', false)).toBeUndefined();
    expect(effectiveLabel(undefined, 'blue', true)).toBeUndefined();
  });

  it('цвет названия читается тем же набором, что и метка', () => {
    expect(readTitleColor('green')).toBe('green');
    expect(readTitleColor('мурена')).toBeUndefined();
  });
});
