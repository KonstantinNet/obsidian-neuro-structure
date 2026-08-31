/**
 * Регрессии ревью — модельный слой.
 *
 * Каждый тест закрепляет конкретный найденный баг; если что-то из этого упало,
 * скорее всего вернулась одна из причин, описанных в CLAUDE.md.
 */
import { describe, expect, it } from 'vitest';
import { HierarchyIndex } from '../src/model/index-store';
import { frontmatterBlock } from '../src/model/frontmatter';
import { stripFrontmatter } from '../src/model/import-md';
import { appendSpaceBlock, listSpacePaths, removeSpaceBlock } from '../src/model/spaces';
import { pad } from '../src/util/paths';
import { config, FakeVault, space } from './fixtures';

describe('вложенные пространства', () => {
  const nested = () =>
    new FakeVault()
      .file('Прочее.md', { 'ns-uid': 'FREE' })
      .file('Знания/Книга/_index.md', { 'ns-uid': 'B', 'ns-order': 10 });

  it('корневое пространство «/» не дублирует узлы вложенного', () => {
    const index = new HierarchyIndex(nested(), config([space(''), space('Знания')]));
    index.rebuild();

    const uids = index.roots().map((r) => r.uid);
    expect(new Set(uids).size).toBe(uids.length);
    // Узел из «Знаний» принадлежит своему пространству, а не корневому.
    expect(index.get('B')?.spacePath).toBe('Знания');
  });

  it('рескан внешнего пространства не роняет узлы вложенного', () => {
    const vault = nested();
    const index = new HierarchyIndex(vault, config([space(''), space('Знания')]));
    index.rebuild();

    // touch по пути внешнего пространства пересобирает его целиком.
    vault.file('Другое.md', { 'ns-uid': 'FREE2' });
    index.touch('Другое.md');

    expect(index.get('B')).not.toBe(null);
    const uids = index.roots().map((r) => r.uid);
    expect(new Set(uids).size).toBe(uids.length);
  });

  it('повторный touch корня пространства не плодит дубликаты корней', () => {
    const vault = nested();
    const index = new HierarchyIndex(vault, config([space('Знания')]));
    index.rebuild();
    index.touch('Знания/Книга/_index.md');
    index.touch('Знания/Книга/_index.md');

    expect(index.roots().map((r) => r.uid)).toEqual(['B']);
  });
});

describe('порядок из frontmatter важнее кэша индекса', () => {
  it('правка ns-order в файле-контейнере видна после точечного touch', () => {
    const vault = new FakeVault()
      .file('Знания/Книга/_index.md', { 'ns-uid': 'B', 'ns-order': 10 })
      .file('Знания/Книга/Глава/_index.md', { 'ns-uid': 'CH', 'ns-order': 10, 'ns-parent': 'B' })
      .file('Знания/Книга/Глава2/_index.md', { 'ns-uid': 'CH2', 'ns-order': 20, 'ns-parent': 'B' });
    const index = new HierarchyIndex(vault, config([space('Знания')]));
    index.rebuild();
    expect(index.children('B').map((n) => n.uid)).toEqual(['CH', 'CH2']);

    // Внешняя правка frontmatter: глава уезжает в конец.
    vault.file('Знания/Книга/Глава/_index.md', { 'ns-uid': 'CH', 'ns-order': 30, 'ns-parent': 'B' });
    index.touch('Знания/Книга/Глава/_index.md');

    expect(index.get('CH')?.order).toBe(30);
    expect(index.children('B').map((n) => n.uid)).toEqual(['CH2', 'CH']);
  });
});

describe('лист с именем папки пространства', () => {
  it('не становится «владельцем» корня пространства', () => {
    const vault = new FakeVault()
      .file('Знания/Знания.md', { 'ns-uid': 'L' })
      .file('Знания/вложение.png');
    const index = new HierarchyIndex(vault, config([space('Знания')]));
    index.rebuild();

    // Сам файл — обычный лист.
    expect(index.owningNode('Знания/Знания.md')?.uid).toBe('L');
    // Но соседям он не хозяин: контейнером он не является.
    expect(index.owningNode('Знания/вложение.png')).toBe(null);
  });
});

describe('своё имя файла-узла', () => {
  it('isAncestorOfPath уважает настроенный indexFileName', () => {
    const vault = new FakeVault()
      .file('Знания/Книга/index.md', { 'ns-uid': 'B' })
      .file('Знания/Книга/Тема.md', { 'ns-uid': 'T', 'ns-parent': 'B' });
    const index = new HierarchyIndex(
      vault,
      config([space('Знания')], { indexFileName: 'index.md' }),
    );
    index.rebuild();

    expect(index.isAncestorOfPath('Знания/Книга/index.md', 'Знания/Книга/Тема.md')).toBe(true);
    expect(index.isAncestorOf('B', 'T')).toBe(true);
    expect(index.isAncestorOf('B', 'B')).toBe(false);
  });
});

describe('formatScalar — YAML-ломающие значения', () => {
  it('значение с « #» берётся в кавычки — иначе YAML режет его как комментарий', () => {
    expect(frontmatterBlock({ 'ns-description': 'до #после' })).toContain('"до #после"');
  });

  it('значение с «:» на конце берётся в кавычки — иначе ломается весь блок', () => {
    expect(frontmatterBlock({ 'ns-description': 'Внимание:' })).toContain('"Внимание:"');
  });
});

describe('stripFrontmatter — строгая закрывашка', () => {
  it('«----» и «---текст» — не конец frontmatter', () => {
    const text = '---\na: b\n----\nещё\n---\nтело';
    const { frontmatter, rest } = stripFrontmatter(text);
    expect(frontmatter).toBe('a: b\n----\nещё');
    expect(rest).toBe('тело');
  });

  it('пустой frontmatter по-прежнему распознаётся', () => {
    const { frontmatter, rest } = stripFrontmatter('---\n---\nтело');
    expect(frontmatter).toBe('');
    expect(rest).toBe('тело');
  });
});

describe('spaces.yaml — хвостовые комментарии', () => {
  it('комментарий после пути не мешает узнать пространство', () => {
    const text = 'spaces:\n  - path: "Знания" # главное\n  - path: Работа # тоже\n';
    expect(listSpacePaths(text)).toEqual(['Знания', 'Работа']);
    // Уже описанное пространство не дублируется.
    expect(appendSpaceBlock(text, 'Знания')).toBe(null);
    // И удаляется, несмотря на комментарий.
    expect(removeSpaceBlock(text, 'Работа')).not.toBe(null);
  });
});

describe('pad — ширина префикса', () => {
  it('по умолчанию два знака, шире — по просьбе', () => {
    expect(pad(7)).toBe('07');
    expect(pad(7, 3)).toBe('007');
    expect(pad(120)).toBe('120');
    expect(pad(120, 3)).toBe('120');
  });
});

describe('второй круг — прозрачность и вложенные пространства', () => {
  it('папка с вложенным пространством не становится прозрачной для внешнего', () => {
    const vault = new FakeVault()
      .file('Знания/Папка/чистый.md')
      .file('Знания/Папка/Вложенное/Книга/_index.md', { 'ns-uid': 'NB', 'ns-order': 10 });
    const index = new HierarchyIndex(
      vault,
      config([space('Знания'), space('Знания/Папка/Вложенное')]),
    );
    index.rebuild();

    // Свободный файл не затянуло в иерархию внешнего пространства.
    expect(index.byFilePath('Знания/Папка/чистый.md')).toBe(null);
    expect(index.get('NB')?.spacePath).toBe('Знания/Папка/Вложенное');
    const uids = index.roots().map((r) => r.uid);
    expect(new Set(uids).size).toBe(uids.length);
  });
});

describe('второй круг — зеркало ns-parent у корня', () => {
  it('узел, вытащенный в корень пространства, получает PARENT_MISMATCH', () => {
    const vault = new FakeVault().file('Знания/Сирота/_index.md', {
      'ns-uid': 'ORPH',
      'ns-parent': 'CH_OLD',
    });
    const index = new HierarchyIndex(vault, config([space('Знания')]));
    index.rebuild();

    expect(index.get('ORPH')?.violations.map((v) => v.code)).toContain('PARENT_MISMATCH');
  });

  it('честный корень без ns-parent нарушений не получает', () => {
    const vault = new FakeVault().file('Знания/Книга/_index.md', { 'ns-uid': 'B' });
    const index = new HierarchyIndex(vault, config([space('Знания')]));
    index.rebuild();
    expect(index.get('B')?.violations).toEqual([]);
  });
});

describe('второй круг — formatScalar', () => {
  it('перевод строки и числоподобные значения берутся в кавычки', () => {
    expect(frontmatterBlock({ 'ns-description': 'первая\nвторая' })).toContain(
      JSON.stringify('первая\nвторая'),
    );
    for (const v of ['12e5', '0x1A', '.5']) {
      expect(frontmatterBlock({ 'ns-description': v })).toContain(`"${v}"`);
    }
    // Обычный текст по-прежнему без кавычек.
    expect(frontmatterBlock({ 'ns-description': 'Глава 5' })).toContain(': Глава 5');
  });
});

describe('второй круг — MetaRegistry.removeSubtree', () => {
  it('удаляет сам путь и вложенные, не задевая похожие префиксы', async () => {
    const { MetaRegistry } = await import('../src/model/meta-registry');
    const reg = new MetaRegistry();
    reg.set('A', { label: 'red' });
    reg.set('A/x.md', { icon: 'star' });
    reg.set('AB/x.md', { icon: 'code' });

    reg.removeSubtree('A');

    expect(reg.get('A')).toBe(null);
    expect(reg.get('A/x.md')).toBe(null);
    // «AB» — не внутри «A»: префикс сравнивается по сегментам, не по строке.
    expect(reg.get('AB/x.md')?.icon).toBe('code');
  });
});

