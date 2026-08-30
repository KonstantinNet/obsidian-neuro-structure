/** §10.5 — управляемый блок оглавления и генерация frontmatter. */
import { describe, expect, it } from 'vitest';
import {
  CHILDREN_BLOCK_END,
  CHILDREN_BLOCK_START,
  frontmatterBlock,
  removeChildrenBlock,
  renderChildrenBlock,
  upsertChildrenBlock,
} from '../src/model/frontmatter';

describe('frontmatterBlock', () => {
  it('собирает YAML-блок в порядке полей', () => {
    expect(
      frontmatterBlock({ 'ns-uid': '01J9', 'ns-type': 'chapter', 'ns-order': 20, 'ns-parent': 'ABC' }),
    ).toBe('---\nns-uid: 01J9\nns-type: chapter\nns-order: 20\nns-parent: ABC\n---\n');
  });

  it('пропускает undefined — корень без родителя', () => {
    expect(frontmatterBlock({ 'ns-uid': 'X', 'ns-parent': undefined })).toBe('---\nns-uid: X\n---\n');
  });

  it('кавычит значения, которые YAML прочитал бы не так', () => {
    expect(frontmatterBlock({ title: 'true' })).toContain('title: "true"');
    expect(frontmatterBlock({ title: '2024' })).toContain('title: "2024"');
    expect(frontmatterBlock({ title: '# решётка' })).toContain('title: "# решётка"');
    expect(frontmatterBlock({ title: 'Глава A' })).toContain('title: Глава A');
  });

  it('числа и булевы пишутся как есть', () => {
    expect(frontmatterBlock({ 'ns-order': 10, draft: false })).toContain('ns-order: 10');
    expect(frontmatterBlock({ draft: false })).toContain('draft: false');
  });
});

describe('блок %% ns:children %%', () => {
  it('рендерит список ссылок', () => {
    expect(renderChildrenBlock(['[[01 Глава A]]', '[[02 Глава B]]'])).toBe(
      `${CHILDREN_BLOCK_START}\n- [[01 Глава A]]\n- [[02 Глава B]]\n${CHILDREN_BLOCK_END}`,
    );
  });

  it('пустой список — блок без строк', () => {
    expect(renderChildrenBlock([])).toBe(`${CHILDREN_BLOCK_START}\n${CHILDREN_BLOCK_END}`);
  });

  it('вставляет блок в конец файла', () => {
    const out = upsertChildrenBlock('# Глава A\n\nтекст', ['[[Тема 1]]']);
    expect(out).toBe(`# Глава A\n\nтекст\n\n${CHILDREN_BLOCK_START}\n- [[Тема 1]]\n${CHILDREN_BLOCK_END}\n`);
  });

  it('перегенерирует существующий блок, не трогая остальное', () => {
    const source = `# Глава\n\n${CHILDREN_BLOCK_START}\n- [[Старое]]\n${CHILDREN_BLOCK_END}\n\nПослесловие`;
    const out = upsertChildrenBlock(source, ['[[Новое]]']);
    expect(out).toBe(`# Глава\n\n${CHILDREN_BLOCK_START}\n- [[Новое]]\n${CHILDREN_BLOCK_END}\n\nПослесловие`);
  });

  it('не создаёт блок, если детей нет', () => {
    expect(upsertChildrenBlock('# Глава', [])).toBe('# Глава');
  });

  it('очищает существующий блок, когда детей не осталось', () => {
    const source = `# Глава\n\n${CHILDREN_BLOCK_START}\n- [[Старое]]\n${CHILDREN_BLOCK_END}`;
    expect(upsertChildrenBlock(source, [])).toBe(`# Глава\n\n${CHILDREN_BLOCK_START}\n${CHILDREN_BLOCK_END}`);
  });

  it('removeChildrenBlock убирает блок целиком', () => {
    const source = `# Глава\n\n${CHILDREN_BLOCK_START}\n- [[Тема]]\n${CHILDREN_BLOCK_END}\n\nХвост`;
    expect(removeChildrenBlock(source)).toBe('# Глава\n\nХвост');
  });

  it('removeChildrenBlock ничего не делает без блока', () => {
    expect(removeChildrenBlock('# Глава')).toBe('# Глава');
  });

  it('пустой файл получает только блок', () => {
    expect(upsertChildrenBlock('', ['[[Тема]]'])).toBe(
      `${CHILDREN_BLOCK_START}\n- [[Тема]]\n${CHILDREN_BLOCK_END}\n`,
    );
  });
});
