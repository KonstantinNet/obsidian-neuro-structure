/**
 * Грамматики языков. Порядок важен: `clike` — база для javascript, go, csharp,
 * c, cpp и java; `javascript` — база для jsx и typescript; `jsx` + `typescript` —
 * для tsx. Prism не подтягивает зависимости сам.
 *
 * Набор выбран сознательно и закрывает то, что реально лежит в репозиториях
 * рядом с заметками. Каждая грамматика — 1–6 КБ.
 */
import Prism from './prism-core';

import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-css';

import 'prismjs/components/prism-python';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';

import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-ini';
import 'prismjs/components/prism-docker';
import 'prismjs/components/prism-makefile';

/*
 * Глобальный `Prism` был нужен только компонентам грамматик выше — убираем,
 * чтобы не висеть в globalThis после выгрузки плагина и не конфликтовать
 * с чужим Prism (другой плагин, своя версия).
 */
delete (globalThis as { Prism?: unknown }).Prism;

export default Prism;

/** Есть ли грамматика — иначе показываем текст без подсветки, а не пустоту. */
export function hasGrammar(name: string): boolean {
  return name !== '' && Object.prototype.hasOwnProperty.call(Prism.languages, name);
}

/**
 * Подсветка. Возвращает HTML; при любой неудаче — `null`, и вызывающий
 * покажет исходный текст. Сломанная подсветка не должна мешать читать файл.
 */
export function highlight(code: string, language: string): string | null {
  if (!hasGrammar(language)) return null;
  try {
    return Prism.highlight(code, Prism.languages[language], language);
  } catch (err) {
    console.warn('[neuro-structure] подсветка не удалась', language, err);
    return null;
  }
}
