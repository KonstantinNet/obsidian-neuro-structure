/**
 * Ядро Prism. Компоненты языков написаны под глобальный `Prism`, поэтому
 * ссылку надо положить в `globalThis` до их загрузки — этим и занят модуль.
 */
import './prism-flags';
import Prism from 'prismjs';

(globalThis as { Prism?: unknown }).Prism = Prism;

/*
 * Подстраховка к prism-flags: в среде без `window` ядро Prism не читает
 * глобальные флаги вовсе. Выставляем признак ещё раз — авто-подсветка
 * проверяет его в момент срабатывания таймера, а не при загрузке.
 */
Prism.manual = true;

export default Prism;
