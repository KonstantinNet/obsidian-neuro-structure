/**
 * Грамматики Prism: проверяем, что все заявленные языки действительно
 * загружены и что зависимости между ними не разъехались (Prism не подтягивает
 * их сам — clike нужен javascript, javascript нужен jsx, и так далее).
 */
import { describe, expect, it } from 'vitest';
import Prism, { hasGrammar, highlight } from '../src/ui/prism-languages';
import { CODE_LANGUAGES } from '../src/model/code-languages';

describe('загруженные грамматики', () => {
  it('каждый язык из карты расширений действительно есть', () => {
    const needed = [...new Set(Object.values(CODE_LANGUAGES).map((l) => l.prism))].filter((n) => n !== '');
    for (const name of needed) {
      expect(hasGrammar(name), name).toBe(true);
    }
  });

  it('C# загружен вместе со своей базой clike', () => {
    expect(hasGrammar('csharp')).toBe(true);
    expect(hasGrammar('clike')).toBe(true);
  });

  it('tsx требует и jsx, и typescript — обе на месте', () => {
    expect(hasGrammar('jsx')).toBe(true);
    expect(hasGrammar('typescript')).toBe(true);
    expect(hasGrammar('tsx')).toBe(true);
  });

  it('Prism не пытается подсвечивать документ сам', () => {
    expect(Prism.manual).toBe(true);
  });
});

describe('highlight', () => {
  it('размечает ключевые слова C#', () => {
    const html = highlight('public class Foo { }', 'csharp');
    expect(html).toContain('token keyword');
    expect(html).toContain('class');
  });

  it('размечает строки в python', () => {
    const html = highlight('name = "мир"', 'python');
    expect(html).toContain('token string');
  });

  it('размечает yaml и json', () => {
    expect(highlight('key: value', 'yaml')).toContain('token');
    expect(highlight('{"a": 1}', 'json')).toContain('token');
  });

  it('экранирует html: тег из файла не станет тегом в DOM', () => {
    // Prism экранирует «&» и «<»; одинокий «>» тега не открывает, и этого хватает.
    const html = highlight('const a = "<script>alert(1)</script>";', 'javascript');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('</script>');
    expect(html).toContain('&lt;script');
  });

  it('разметка внутри html-файла тоже экранируется', () => {
    // Prism режет тег на токены, поэтому «&lt;div» подряд не встречается —
    // важно, что живого «<div» в выдаче нет, а «<» превратился в «&lt;».
    const html = highlight('<div onclick="x">&amp;</div>', 'markup');
    expect(html).not.toMatch(/<div\b/);
    expect(html).not.toMatch(/<\/div>/);
    expect(html).toContain('&lt;');
  });

  it('неизвестный язык не подсвечивается, а честно возвращает null', () => {
    expect(highlight('что угодно', 'brainfuck')).toBe(null);
    expect(highlight('что угодно', '')).toBe(null);
  });

  it('пустой файл не роняет подсветку', () => {
    expect(highlight('', 'javascript')).toBe('');
  });
});
