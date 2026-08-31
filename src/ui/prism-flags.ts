/**
 * Флаги Prism выставляются ДО загрузки его ядра — оно читает их один раз,
 * при инициализации, из глобального `Prism`.
 *
 * `manual: true` критичен: иначе Prism на старте пробежит по всему документу
 * Obsidian и попытается подсветить чужие блоки кода. Модуль намеренно без
 * импортов — только так он гарантированно выполнится первым.
 */
const globalScope = globalThis as {
  Prism?: { manual?: boolean; disableWorkerMessageHandler?: boolean };
  __nsPrismBackup?: unknown;
};
/*
 * Obsidian сам кладёт свой Prism в глобал (loadPrism — подсветка код-блоков в
 * режиме чтения). Если он успел загрузиться до нас, запоминаем его, чтобы
 * prism-languages вернул глобал на место, — иначе подсветка в чужих заметках
 * пропадала до перезапуска.
 */
globalScope.__nsPrismBackup = globalScope.Prism;
globalScope.Prism = { manual: true, disableWorkerMessageHandler: true };
export {};
