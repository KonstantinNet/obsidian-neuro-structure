/** Карта расширений для просмотра кода. */
import { describe, expect, it } from 'vitest';
import {
  CODE_LANGUAGES,
  DEFAULT_CODE_EXTENSIONS,
  RESERVED_EXTENSIONS,
  labelFor,
  languageFor,
  normalizeExtension,
  sanitizeExtensions,
} from '../src/model/code-languages';

describe('languageFor', () => {
  it('покрывает заказанные языки', () => {
    const expected: [string, string][] = [
      ['js', 'javascript'],
      ['ts', 'typescript'],
      ['py', 'python'],
      ['go', 'go'],
      ['rs', 'rust'],
      ['sql', 'sql'],
      ['sh', 'bash'],
      ['yaml', 'yaml'],
      ['yml', 'yaml'],
      ['json', 'json'],
      ['html', 'markup'],
      ['css', 'css'],
      ['cs', 'csharp'],
    ];
    for (const [ext, prism] of expected) {
      expect(languageFor(ext)?.prism, ext).toBe(prism);
    }
  });

  it('C# подписан как C#, а не csharp', () => {
    expect(labelFor('cs')).toBe('C#');
  });

  it('регистр и точка не важны', () => {
    expect(languageFor('.TS')?.prism).toBe('typescript');
    expect(normalizeExtension('  .YML ')).toBe('yml');
  });

  it('неизвестное расширение — не наше', () => {
    expect(languageFor('psd')).toBe(null);
    expect(labelFor('psd')).toBe('PSD');
  });

  it('текстовые файлы открываются без подсветки, а не отбрасываются', () => {
    expect(languageFor('txt')).toEqual({ prism: '', label: 'Текст' });
  });
});

describe('sanitizeExtensions', () => {
  it('markdown и canvas перехватывать нельзя: их держит Obsidian', () => {
    expect(sanitizeExtensions(['md', 'canvas', 'ts'])).toEqual(['ts']);
    expect(RESERVED_EXTENSIONS.has('md')).toBe(true);
    expect(RESERVED_EXTENSIONS.has('canvas')).toBe(true);
  });

  it('картинки и медиа остаются за Obsidian', () => {
    expect(sanitizeExtensions(['png', 'mp4', 'pdf', 'go'])).toEqual(['go']);
  });

  it('дубли и мусор отсекаются', () => {
    expect(sanitizeExtensions(['ts', '.TS', ' ts ', '', '   '])).toEqual(['ts']);
  });

  it('список по умолчанию сам себя переживает', () => {
    expect(sanitizeExtensions(DEFAULT_CODE_EXTENSIONS)).toEqual(
      DEFAULT_CODE_EXTENSIONS.filter((e) => !RESERVED_EXTENSIONS.has(e)),
    );
  });

  it('в списке по умолчанию нет ничего зарезервированного', () => {
    for (const ext of DEFAULT_CODE_EXTENSIONS) {
      if (ext === 'svg') continue; // svg описан, но вычищается санитайзером
      expect(RESERVED_EXTENSIONS.has(ext), ext).toBe(false);
    }
  });

  it('каждый язык карты ссылается на непустую подпись', () => {
    for (const [ext, lang] of Object.entries(CODE_LANGUAGES)) {
      expect(lang.label, ext).not.toBe('');
    }
  });
});
