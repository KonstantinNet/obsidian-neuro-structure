// Хелперы, живущие в окне Obsidian: драйвер модалок, снимок дерева, сброс состояния.
// Загружаются в страницу перед e2e-checklist.js (см. obsidian-drive.mjs).
window.NS = {
  p: () => app.plugins.plugins['neuro-structure'],
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),

  async cmd(id) {
    app.commands.executeCommandById(id);
    await window.NS.sleep(150);
  },

  // Ввести текст в PromptModal и подтвердить.
  async prompt(text) {
    await window.NS.sleep(200);
    const input = document.querySelector('.modal-container .ns-prompt-input');
    if (!input) throw new Error('PromptModal не найден');
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await window.NS.sleep(400);
  },

  // Выбрать вариант в ChoiceModal по подписи.
  async choose(label) {
    await window.NS.sleep(200);
    const items = [...document.querySelectorAll('.modal-container .ns-choice-item')];
    const item = items.find((el) => el.textContent.includes(label));
    if (!item) throw new Error('ChoiceModal: нет варианта ' + label + ' (есть: ' + items.map(i=>i.textContent).join('|') + ')');
    item.click();
    await window.NS.sleep(300);
  },

  hasModal() {
    return !!document.querySelector('.modal-container');
  },

  // Плоский снимок того, что реально нарисовано в дереве.
  rows() {
    return [...document.querySelectorAll('.ns-tree .ns-row')].map((el) => ({
      indent: parseInt(el.style.paddingLeft, 10),
      level: Number(el.getAttribute('aria-level')),
      title: el.querySelector('.ns-title')?.textContent ?? '',
      type: el.querySelector('.ns-type-label')?.textContent ?? '',
      expanded: el.getAttribute('aria-expanded'),
      violation: !!el.querySelector('.ns-violation'),
      hint: !!el.querySelector('.ns-hint'),
      canvas: el.classList.contains('ns-row-canvas'),
      zone: [...el.querySelectorAll('[class*=ns-zone-]')].map(z => z.className.replace(/.*ns-zone-/,''))[0] ?? null,
    }));
  },

  // Раскрыть всё дерево, кликая по шевронам, пока появляются новые строки.
  async expandAll() {
    for (let i = 0; i < 12; i++) {
      const closed = [...document.querySelectorAll('.ns-tree .ns-row')].filter(
        (el) => el.getAttribute('aria-expanded') === 'false',
      );
      if (closed.length === 0) break;
      closed.forEach((el) => el.querySelector('.ns-chevron')?.click());
      await window.NS.sleep(120);
    }
    await window.NS.sleep(200);
  },

  files() {
    return app.vault.getAllLoadedFiles().map((f) => f.path).filter((p) => p !== '/').sort();
  },
};
window.NS.reset = async () => {
  for (let i = 0; i < 6; i++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await window.NS.sleep(80);
  }
  const folder = app.vault.getFolderByPath('Знания');
  if (folder) for (const child of [...folder.children]) await app.vault.delete(child, true);
  await window.NS.sleep(400);
  window.NS.p().rebuildIndex();
  await window.NS.sleep(500);
  return window.NS.files().filter((f) => f.startsWith('Знания'));
};
'reset ready';
// Ожидание элемента вместо фиксированных пауз — модалки открываются неравномерно.
window.NS.waitFor = async (selector, timeout = 5000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const el = document.querySelector(selector);
    if (el) return el;
    await window.NS.sleep(50);
  }
  throw new Error('Не дождался: ' + selector);
};

window.NS.prompt = async (text) => {
  const input = await window.NS.waitFor('.modal-container .ns-prompt-input');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await window.NS.sleep(500);
};

window.NS.choose = async (label) => {
  await window.NS.waitFor('.modal-container .ns-choice-item');
  const items = [...document.querySelectorAll('.modal-container .ns-choice-item')];
  const item = items.find((el) => el.textContent.includes(label));
  if (!item) throw new Error('ChoiceModal: нет варианта ' + label);
  item.click();
  await window.NS.sleep(300);
};

window.NS.cmd = async (id) => {
  app.commands.executeCommandById(id);
  await window.NS.sleep(200);
};

window.NS.row = (title) =>
  [...document.querySelectorAll('.ns-tree .ns-row')].find(
    (r) => r.querySelector('.ns-title')?.textContent === title,
  );

window.NS.notices = () => [...document.querySelectorAll('.notice')].map((n) => n.textContent);
window.NS.closeModals = async () => {
  /*
   * Сперва честно: клик по фону закрывает Modal через его жизненный цикл, и
   * промис (askCreate/askUser) резолвится. Голый `el.remove()` оставлял промис
   * висеть навсегда — вместе с ним висла и команда, которая его ждала.
   * Снятие руками остаётся только страховкой для контейнеров без фона.
   */
  for (const el of [...document.querySelectorAll('.modal-container .modal-bg')]) el.click();
  await window.NS.sleep(250);
  for (const el of [...document.querySelectorAll('.modal-container')]) el.remove();
  await window.NS.sleep(150);
  return document.querySelectorAll('.modal-container').length;
};
window.NS.reset = async () => {
  await window.NS.closeModals();
  const folder = app.vault.getFolderByPath('Знания');
  if (folder) for (const child of [...folder.children]) await app.vault.delete(child, true);
  await window.NS.sleep(400);
  window.NS.p().rebuildIndex();
  await window.NS.sleep(600);
  return { files: window.NS.files().filter((f) => f.startsWith('Знания')), modals: document.querySelectorAll('.modal-container').length };
};
'helpers ready';
