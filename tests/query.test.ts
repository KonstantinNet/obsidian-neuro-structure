/** Поиск и фильтры: где нашлось и почему узел попал в выдачу. */
import { describe, expect, it } from 'vitest';
import {
  DATE_RANGES,
  emptyQuery,
  isActive,
  matchNode,
  matchText,
  normalizeTag,
  sinceFromDays,
  dayStart,
  dayEnd,
  toDateInput,
  type Candidate,
} from '../src/model/query';

const node = (over: Partial<Candidate> = {}): Candidate => ({
  title: 'Сети Docker',
  description: 'bridge, overlay',
  tags: ['#docker', 'сеть'],
  mtime: 1_700_000_000_000,
  ...over,
});

describe('matchText', () => {
  it('свободный режим: слова в любом порядке', () => {
    expect(matchText('Сети Docker', 'docker сети', false)).toBe(true);
    expect(matchText('Сети Docker', 'сети тома', false)).toBe(false);
  });

  it('строгий режим: фраза целиком и в том же порядке', () => {
    expect(matchText('Сети Docker', 'сети docker', true)).toBe(true);
    expect(matchText('Сети Docker', 'docker сети', true)).toBe(false);
  });

  it('регистр не учитывается в обоих режимах', () => {
    expect(matchText('Сети DOCKER', 'docker', true)).toBe(true);
    expect(matchText('Сети DOCKER', 'DoCkEr', false)).toBe(true);
  });

  it('пустой запрос подходит всему', () => {
    expect(matchText('что угодно', '   ', true)).toBe(true);
  });
});

describe('matchNode', () => {
  it('сообщает, где именно нашлось', () => {
    expect(matchNode(node(), { ...emptyQuery(), text: 'сети' })).toBe('title');
    expect(matchNode(node(), { ...emptyQuery(), text: 'overlay' })).toBe('description');
    expect(matchNode(node(), { ...emptyQuery(), text: 'docker' })).toBe('title');
    expect(matchNode(node({ title: 'X', description: undefined }), { ...emptyQuery(), text: 'сеть' })).toBe('tag');
  });

  it('совпадение в тексте — последний по приоритету', () => {
    const q = { ...emptyQuery(), text: 'iptables' };
    expect(matchNode(node({ contentHit: true }), q)).toBe('content');
    expect(matchNode(node({ contentHit: false }), q)).toBe(null);
  });

  it('фильтр по тегам работает как ИЛИ и не зависит от решётки', () => {
    expect(matchNode(node(), { ...emptyQuery(), tags: ['docker'] })).toBe('tag');
    expect(matchNode(node(), { ...emptyQuery(), tags: ['#DOCKER'] })).toBe('tag');
    expect(matchNode(node(), { ...emptyQuery(), tags: ['kubernetes'] })).toBe(null);
    expect(matchNode(node(), { ...emptyQuery(), tags: ['kubernetes', 'сеть'] })).toBe('tag');
  });

  it('дата отсекает раньше остальных проверок', () => {
    const q = { ...emptyQuery(), text: 'сети', since: 1_800_000_000_000 };
    expect(matchNode(node(), q)).toBe(null);
    expect(matchNode(node({ mtime: 1_900_000_000_000 }), q)).toBe('title');
  });

  it('теги и текст сочетаются: нужны оба условия', () => {
    const q = { ...emptyQuery(), text: 'сети', tags: ['docker'] };
    expect(matchNode(node(), q)).toBe('title');
    expect(matchNode(node({ tags: ['other'] }), q)).toBe(null);
  });

  it('только фильтр по тегу, без текста — узел проходит', () => {
    expect(matchNode(node(), { ...emptyQuery(), tags: ['docker'] })).toBe('tag');
  });
});

describe('состояние запроса', () => {
  it('пустой запрос неактивен', () => {
    expect(isActive(emptyQuery())).toBe(false);
    expect(isActive({ ...emptyQuery(), text: '   ' })).toBe(false);
  });

  it('любой заполненный критерий делает запрос активным', () => {
    expect(isActive({ ...emptyQuery(), text: 'x' })).toBe(true);
    expect(isActive({ ...emptyQuery(), tags: ['a'] })).toBe(true);
    expect(isActive({ ...emptyQuery(), since: 1 })).toBe(true);
  });

  it('normalizeTag снимает решётку и регистр', () => {
    expect(normalizeTag('#Docker ')).toBe('docker');
  });

  it('sinceFromDays считает от текущего момента', () => {
    const now = 1_700_000_000_000;
    expect(sinceFromDays(null, now)).toBe(null);
    expect(sinceFromDays(7, now)).toBe(now - 7 * 86_400_000);
  });

  it('диапазоны начинаются с «за всё время»', () => {
    expect(DATE_RANGES[0].days).toBe(null);
  });
});

describe('чистка тега из YAML', () => {
  // Повторяет main.add: `tags:` приходит и списком, и строкой «a, b», и «[a, b]».
  const clean = (raw: string) =>
    raw.trim().replace(/^[#[\]'"]+/, '').replace(/[[\]'",]+$/, '').trim();

  it('снимает решётку, скобки и кавычки', () => {
    expect(clean('#docker')).toBe('docker');
    expect(clean('[k8s')).toBe('k8s');
    expect(clean('сеть]')).toBe('сеть');
    expect(clean('"quoted"')).toBe('quoted');
    expect(clean(' [tag] ')).toBe('tag');
  });

  it('пустой мусор отбрасывается', () => {
    expect(clean('[]')).toBe('');
    expect(clean('   ')).toBe('');
  });
});

describe('диапазон дат «от и до»', () => {
  const node = (mtime: number) => ({ title: 'X', tags: [], mtime });

  it('верхняя граница отсекает слишком свежее', () => {
    const q = { ...emptyQuery(), until: 1_700_000_000_000 };
    expect(matchNode(node(1_600_000_000_000), q)).toBe('title');
    expect(matchNode(node(1_800_000_000_000), q)).toBe(null);
  });

  it('обе границы работают вместе', () => {
    const q = { ...emptyQuery(), since: 1_600_000_000_000, until: 1_700_000_000_000 };
    expect(matchNode(node(1_650_000_000_000), q)).toBe('title');
    expect(matchNode(node(1_500_000_000_000), q)).toBe(null);
    expect(matchNode(node(1_900_000_000_000), q)).toBe(null);
  });

  it('одна только верхняя граница делает запрос активным', () => {
    expect(isActive({ ...emptyQuery(), until: 1 })).toBe(true);
  });

  it('в готовых диапазонах появился год', () => {
    expect(DATE_RANGES.map((r) => r.days)).toContain(365);
  });

  it('день «до» включается целиком, а не обрезается по полуночи', () => {
    const start = dayStart('2026-03-05');
    const end = dayEnd('2026-03-05');
    expect(start).not.toBe(null);
    expect(end! - start!).toBe(24 * 60 * 60 * 1000 - 1);
  });

  it('пустая строка даты границы не задаёт', () => {
    expect(dayStart('')).toBe(null);
    expect(dayEnd('не дата')).toBe(null);
  });

  it('обратное преобразование даёт то же поле ввода', () => {
    expect(toDateInput(dayStart('2026-03-05'))).toBe('2026-03-05');
    expect(toDateInput(null)).toBe('');
  });
});
