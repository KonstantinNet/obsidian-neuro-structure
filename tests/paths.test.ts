import { describe, expect, it } from 'vitest';
import { basename, dirname, extname, isAncestorPathOf, isDotted, isInside, isSelfOrInside, isVaultRoot, joinPath, nodeScopeFolder, normalizePath, pad, readNumberPrefix, sanitizeFileName, segments, stem, stripNumberPrefix } from '../src/util/paths';

describe('normalizePath', () => {
  it('схлопывает слэши и убирает краевые', () => {
    expect(normalizePath('/A//B/')).toBe('A/B');
    expect(normalizePath('./A/./B')).toBe('A/B');
    expect(normalizePath('')).toBe('');
  });

  it('приводит windows-разделители — §11 требует только "/"', () => {
    expect(normalizePath('A\\B\\c.md')).toBe('A/B/c.md');
  });
});

describe('dirname / basename / extname / stem', () => {
  it('верхний уровень даёт пустую папку', () => {
    expect(dirname('a.md')).toBe('');
    expect(dirname('A/B/c.md')).toBe('A/B');
  });

  it('basename умеет отрезать расширение', () => {
    expect(basename('A/B/c.md')).toBe('c.md');
    expect(basename('A/B/c.md', '.md')).toBe('c');
  });

  it('точка в начале имени не считается расширением', () => {
    expect(extname('.gitignore')).toBe('');
    expect(extname('A/схема.canvas')).toBe('.canvas');
    expect(extname('A/без-расширения')).toBe('');
  });

  it('stem — имя без расширения', () => {
    expect(stem('A/01 Глава A.md')).toBe('01 Глава A');
  });
});

describe('isInside', () => {
  it('вложенность на любой глубине, сам путь не считается', () => {
    expect(isInside('A', 'A/B/c.md')).toBe(true);
    expect(isInside('A', 'A')).toBe(false);
    expect(isSelfOrInside('A', 'A')).toBe(true);
  });

  it('не путает префикс имени с вложенностью', () => {
    expect(isInside('A', 'AB/c.md')).toBe(false);
  });

  it('пустая папка — корень vault', () => {
    expect(isInside('', 'A/b.md')).toBe(true);
    expect(isInside('', '')).toBe(false);
  });
});

describe('isAncestorPathOf — ядро ADR-1', () => {
  it('контейнер является предком всего, что лежит в его папке', () => {
    expect(isAncestorPathOf('A/B/_index.md', 'A/B/C/_index.md')).toBe(true);
    expect(isAncestorPathOf('A/_index.md', 'A/B/C/тема.md')).toBe(true);
  });

  it('лист предком быть не может: у него нет папки-контейнера', () => {
    expect(isAncestorPathOf('A/B/тема.md', 'A/B/что-то.md')).toBe(false);
  });

  it('сам себе не предок', () => {
    expect(isAncestorPathOf('A/B/_index.md', 'A/B/_index.md')).toBe(false);
  });

  it('потомок не предок предка, сосед — не предок соседа', () => {
    expect(isAncestorPathOf('A/B/C/_index.md', 'A/B/_index.md')).toBe(false);
    expect(isAncestorPathOf('A/B/_index.md', 'A/D/тема.md')).toBe(false);
  });
});

describe('nodeScopeFolder', () => {
  it('контейнер владеет своей папкой, лист — ничем', () => {
    expect(nodeScopeFolder('A/B/_index.md')).toBe('A/B');
    expect(nodeScopeFolder('A/B/тема.md')).toBe(null);
  });

  it('уважает настраиваемое имя файла-узла', () => {
    expect(nodeScopeFolder('A/B/index.md', 'index.md')).toBe('A/B');
  });
});

describe('вспомогательное', () => {
  it('joinPath игнорирует пустые сегменты', () => {
    expect(joinPath('A', '', 'b.md')).toBe('A/b.md');
  });

  it('segments и isDotted', () => {
    expect(segments('A/B')).toEqual(['A', 'B']);
    expect(isDotted('A/.obsidian/plugins')).toBe(true);
    expect(isDotted('A/B')).toBe(false);
  });

  it('sanitizeFileName убирает запрещённое и не отдаёт пустоту', () => {
    expect(sanitizeFileName('Гла/ва: №1')).toBe('Гла ва №1');
    expect(sanitizeFileName('   ')).toBe('Без названия');
    expect(sanitizeFileName('..')).toBe('Без названия');
  });

  it('числовые префиксы', () => {
    expect(pad(7)).toBe('07');
    expect(pad(120)).toBe('120');
    expect(stripNumberPrefix('01 Глава A')).toBe('Глава A');
    expect(stripNumberPrefix('Глава A')).toBe('Глава A');
    expect(readNumberPrefix('20 Тема')).toBe(20);
    expect(readNumberPrefix('Тема')).toBe(null);
  });
});

/**
 * В проекте два `normalizePath`: наш и одноимённый из `obsidian`. Первый
 * возвращает для корня `''`, второй — `'/'`. Сравнение с `''` однажды молча
 * перестало работать именно из-за этого: команда порядка в корне уходила не в
 * ту ветку, и сортировка не менялась вовсе.
 */
describe('isVaultRoot', () => {
  it('узнаёт корень в обоих написаниях', () => {
    expect(isVaultRoot('')).toBe(true);
    expect(isVaultRoot('/')).toBe(true);
    expect(isVaultRoot('.')).toBe(true);
    expect(isVaultRoot('  ')).toBe(true);
  });

  it('обычный путь корнем не считает', () => {
    expect(isVaultRoot('Знания')).toBe(false);
    expect(isVaultRoot('/Знания')).toBe(false);
  });
});
