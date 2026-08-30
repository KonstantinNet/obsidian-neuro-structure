/** Разбор markdown на дерево по заголовкам. */
import { describe, expect, it } from 'vitest';
import { countNodes, previewLines, splitMarkdown, stripFrontmatter } from '../src/model/import-md';

describe('stripFrontmatter', () => {
  it('отрезает блок и отдаёт остаток', () => {
    const { frontmatter, rest } = stripFrontmatter('---\ntitle: X\n---\n# Заголовок\n');
    expect(frontmatter).toBe('title: X');
    expect(rest).toBe('# Заголовок\n');
  });

  it('текст без блока не трогает', () => {
    expect(stripFrontmatter('# Заголовок')).toEqual({ frontmatter: null, rest: '# Заголовок' });
  });

  it('незакрытый блок не считается frontmatter', () => {
    expect(stripFrontmatter('---\ntitle: X\n').frontmatter).toBe(null);
  });
});

describe('splitMarkdown', () => {
  it('документ без заголовков остаётся одним куском', () => {
    const plan = splitMarkdown('Просто текст.\nЕщё строка.');
    expect(plan.title).toBe(null);
    expect(plan.children).toEqual([]);
    expect(plan.body).toBe('Просто текст.\nЕщё строка.');
    expect(countNodes(plan)).toBe(1);
  });

  it('один H1 становится заголовком документа, а не первым разделом', () => {
    const plan = splitMarkdown('# Docker\n\nВведение.\n\n## Сети\n\nПро сети.\n');
    expect(plan.title).toBe('Docker');
    expect(plan.body).toBe('Введение.');
    expect(plan.children.map((c) => c.title)).toEqual(['Сети']);
  });

  it('вложенность заголовков превращается во вложенность узлов', () => {
    const plan = splitMarkdown(
      '# Книга\n\n## Глава A\n\nтекст A\n\n### Тема 1\n\nтекст 1\n\n### Тема 2\n\n## Глава B\n',
    );
    expect(plan.title).toBe('Книга');
    expect(plan.children.map((c) => c.title)).toEqual(['Глава A', 'Глава B']);
    expect(plan.children[0].children.map((c) => c.title)).toEqual(['Тема 1', 'Тема 2']);
    expect(plan.children[0].body).toBe('текст A');
    expect(plan.children[0].children[0].body).toBe('текст 1');
  });

  it('несколько H1 остаются разделами, а не заголовком документа', () => {
    const plan = splitMarkdown('# Первый\n\nа\n\n# Второй\n\nб\n');
    expect(plan.title).toBe(null);
    expect(plan.children.map((c) => c.title)).toEqual(['Первый', 'Второй']);
  });

  it('преамбула до первого заголовка не теряется', () => {
    const plan = splitMarkdown('Вступление.\n\n# Раздел\n\nтело\n');
    expect(plan.title).toBe(null);
    expect(plan.body).toBe('Вступление.');
    expect(plan.children.map((c) => c.title)).toEqual(['Раздел']);
  });

  it('заголовки внутри блока кода не режут документ', () => {
    const plan = splitMarkdown('# Docker\n\n```bash\n# это комментарий\n## и это тоже\n```\n\n## Настоящий раздел\n');
    expect(plan.children.map((c) => c.title)).toEqual(['Настоящий раздел']);
    expect(plan.body).toContain('# это комментарий');
  });

  it('тильда-блоки тоже учитываются', () => {
    const plan = splitMarkdown('# X\n\n~~~\n# не заголовок\n~~~\n');
    expect(plan.children).toEqual([]);
  });

  it('maxLevel ограничивает глубину резки', () => {
    const source = '# Книга\n\n## Глава\n\n### Тема\n\nтекст\n';
    const plan = splitMarkdown(source, { maxLevel: 2 });
    expect(plan.children.map((c) => c.title)).toEqual(['Глава']);
    expect(plan.children[0].children).toEqual([]);
    // Более глубокий заголовок остался обычным текстом.
    expect(plan.children[0].body).toContain('### Тема');
  });

  it('maxLevel: 0 — не резать вовсе', () => {
    const plan = splitMarkdown('# Книга\n\n## Глава\n', { maxLevel: 0 });
    expect(plan.children).toEqual([]);
    expect(plan.body).toContain('# Книга');
  });

  it('пропуск уровня не ломает дерево', () => {
    const plan = splitMarkdown('# Книга\n\n### Сразу третий\n\nтекст\n');
    expect(plan.title).toBe('Книга');
    expect(plan.children.map((c) => c.title)).toEqual(['Сразу третий']);
  });

  it('заголовок без текста получает запасное название', () => {
    const plan = splitMarkdown('## \n\nтекст\n');
    expect(plan.children[0].title).toBe('Без названия');
  });

  it('frontmatter исходника в узлы не переносится', () => {
    const plan = splitMarkdown('---\ntags: [x]\n---\n# Книга\n\nтело\n');
    expect(plan.frontmatter).toBe('tags: [x]');
    expect(plan.body).toBe('тело');
  });

  it('countNodes считает вместе с корнем', () => {
    const plan = splitMarkdown('# Книга\n\n## A\n\n## B\n\n### C\n');
    expect(countNodes(plan)).toBe(4);
  });

  it('previewLines даёт плоское дерево с отступами', () => {
    const plan = splitMarkdown('# Книга\n\n## A\n\n### C\n\n## B\n');
    expect(previewLines(plan, 'Импорт').map((l) => `${'  '.repeat(l.depth)}${l.title}`)).toEqual([
      'Книга',
      '  A',
      '    C',
      '  B',
    ]);
  });

  it('без H1 корень берёт имя, предложенное пользователем', () => {
    const plan = splitMarkdown('## A\n\n## B\n');
    expect(previewLines(plan, 'Мой импорт')[0].title).toBe('Мой импорт');
  });

  it('пустой ввод не падает', () => {
    const plan = splitMarkdown('');
    expect(plan.body).toBe('');
    expect(plan.children).toEqual([]);
  });
});
