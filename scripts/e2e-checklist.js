(async () => {
  // Закрываем по-настоящему (клик по фону резолвит промисы модалок), остатки — руками.
  for (const el of [...document.querySelectorAll('.modal-container .modal-bg')]) el.click();
  await new Promise((r) => setTimeout(r, 250));
  for (const el of [...document.querySelectorAll('.modal-container')]) el.remove();
  await app.plugins.disablePlugin('neuro-structure');
  await app.plugins.enablePlugin('neuro-structure');
  await NS.sleep(1500);
  const p = NS.p();
  const R = {};   // сводка по чек-листу §15
  const ok = (k, v) => { R[k] = v; };

  const mk = async (fn, ...answers) => {
    window.__nsStep = 'mk(' + answers.join(',') + ') после: ' + Object.keys(R).slice(-1);
    const done = fn();
    for (const a of answers) a.startsWith('#') ? await NS.choose(a.slice(1)) : await NS.prompt(a);
    /*
     * Ожидание ограничено: вечно висящая команда превращалась в CDP-таймаут
     * драйвера и «зомби»-прогон в странице. Пусть лучше упадёт с понятным
     * текстом — какая команда и на каком шаге.
     */
    await Promise.race([
      done,
      NS.sleep(15000).then(() => { throw new Error('mk: команда не завершилась за 15 с — ' + window.__nsStep); }),
    ]);
    await NS.sleep(250);
  };
  const node = (t) => p.index.snapshot().nodes.find(n => n.title === t);
  // Имя файла-узла зависит от соглашения (§ «имя файла-узла»), поэтому пути
  // берём у индекса, а не прописываем руками.
  const containerOf = (folder) => p.index.containerFile(folder);
  // Начинаем с чистого пространства: чек-лист должен давать один и тот же
  // результат при любом числе повторов.
  const space = app.vault.getFolderByPath('Знания');
  if (space) for (const child of [...space.children]) await app.vault.delete(child, true);
  const work = app.vault.getFolderByPath('Работа');
  if (work) for (const child of [...work.children]) {
    if (child.path !== 'Работа/заметка.md') await app.vault.delete(child, true);
  }
  await NS.sleep(600);
  p.rebuildIndex();
  await NS.sleep(700);
  // Чек-лист должен переживать повторный запуск: файловая система могла остаться
  // от прошлого прогона, а Obsidian ещё не заметить удаления с диска.
  const freshFile = async (path, body) => {
    const existing = app.vault.getFileByPath(path);
    if (existing) await app.vault.delete(existing, true);
    return app.vault.create(path, body);
  };
  const freshFolder = async (path) => {
    if (!app.vault.getFolderByPath(path)) await app.vault.createFolder(path);
  };

  // §15.1
  await mk(() => p.commandCreateRoot(), 'Книга X');
  await mk(() => p.commandCreateChild(node('Книга X').uid, 'note'), 'Глава A');
  const chapterWasFile = !!app.vault.getFileByPath('Знания/10 Книга X/10 Глава A.md');
  await mk(() => p.commandCreateChild(node('Глава A').uid, 'note'), 'Тема 1');
  ok('§15.1 книга→глава→тема, глава сама стала папкой',
     chapterWasFile && !!containerOf('Знания/10 Книга X/10 Глава A'));

  // §15.2
  const v = await p.moveNode(node('Глава A'), node('Тема 1'));
  ok('§15.2 отказ MOVE_INTO_DESCENDANT', !v.ok && v.violation.code === 'MOVE_INTO_DESCENDANT');

  // §15.4-7, 12 — канвас
  await mk(() => p.commandCreateChild(node('Тема 1').uid, 'canvas'), 'схема');
  await mk(() => p.commandCreateChild(node('Глава A').uid, 'note'), 'Тема 2');
  const CANVAS = node('схема').path;
  const file = app.vault.getFileByPath(CANVAS);
  const write = async (files) => {
    await app.vault.modify(file, JSON.stringify({ nodes: files.map((f,i)=>({id:'n'+i,type:'file',file:f})), edges: [] }));
    await NS.sleep(1300);
    return JSON.parse(await app.vault.read(file)).nodes.map(n => n.file);
  };
  ok('§15.4 self-ссылка убрана',   (await write([CANVAS])).length === 0);
  ok('§15.5 родитель убран',       (await write([node('Тема 1').path])).length === 0);
  ok('§15.6 дед убран',            (await write([node('Глава A').path])).length === 0);
  ok('§15.7 сосед остался',        (await write([node('Тема 2').path])).length === 1);
  const broken = '{"nodes": [{"id":"a","type":"file","file":"x';
  await app.vault.modify(file, broken); await NS.sleep(1300);
  ok('§15.12 битый JSON не тронут', (await app.vault.read(file)) === broken);
  await app.vault.modify(file, '{"nodes":[],"edges":[]}'); await NS.sleep(800);

  // §15.8
  const before = app.vault.getFolderByPath('Знания/10 Книга X/10 Глава A/10 Тема 1');
  await app.vault.delete(app.vault.getFileByPath(node('схема').path), true);
  await NS.sleep(900);
  ok('§15.8 autoDemote выключен — папка осталась', !!app.vault.getFolderByPath(before.path) && p.settings.autoDemote === false);

  // §15.9
  await freshFile('Работа/ссылки.md', 'см. [[20 Тема 2]]');
  await NS.sleep(500);
  await mk(() => p.commandRename(node('Тема 2').uid), '20 Тема Два');
  await NS.sleep(700);
  ok('§15.9 ссылки починены', (await app.vault.read(app.vault.getFileByPath('Работа/ссылки.md'))).includes('[[20 Тема Два]]'));

  // §15.13-15
  const T1 = 'Знания/10 Книга X/10 Глава A/10 Тема 1';
  await freshFolder(T1 + '/изображения');
  await freshFile(T1 + '/изображения/pic.png', 'PNG');
  await freshFolder(T1 + '/изображения/подпапка');
  await freshFile(T1 + '/изображения/подпапка/_index.md', '---\nns-uid: FAKE\n---\n');
  await freshFolder(T1 + '/repo');
  for (let i = 0; i < 200; i++) await freshFile(T1 + '/repo/f' + i + '.js', 'x');
  await NS.sleep(800);
  p.index.rebuild();
  const t = performance.now(); p.index.rebuild(); const ms = performance.now() - t;
  // «Guard молчит» — значит нет окна нарушения. Любое другое открытое окно
  // (например, недозакрытое окно создания) к делу отношения не имеет.
  ok('§15.13 хранилище видно, guard молчит',
     !!p.index.storageAt(T1 + '/изображения') && document.querySelectorAll('.ns-conflict').length === 0);
  /*
   * §15.14 читался как ADR-9: узел под обычной папкой не появляется, пока
   * цепочка от корня прервана. Правило отменено — обычные папки прозрачны.
   * Проверяем то, что осталось верным и важнее: сама папка узлом не стала,
   * лишней заметки в ней не завелось, а узел под ней виден и присоединён
   * к ближайшему узлу сверху, а не к папке.
   */
  const subNode = p.index.byFilePath(T1 + '/изображения/подпапка/_index.md');
  const topic = p.index.byFilePath(containerOf(T1) ?? '');
  ok('§15.14 обычная папка прозрачна: узел под ней виден, папка осталась папкой',
     !!subNode && subNode.parentUid === topic?.uid
     && p.index.containerFile(T1 + '/изображения') === null
     && !!p.index.storageAt(T1 + '/изображения'));
  ok('§15.15 repo не обойдён, пересборка ' + ms.toFixed(1) + ' мс', p.index.snapshot().attachments.filter(a=>a.path.includes('/repo/')).length === 0 && ms < 200);

  // §15.16
  await p.commandToNode(T1 + '/изображения'); await NS.sleep(800);
  const becameFile = containerOf(T1 + '/изображения');
  const became = becameFile ? p.index.byFilePath(becameFile) : null;
  if (became) { await p.commandToStorage(became.uid); await NS.sleep(800); }
  ok('§15.16 в узел и обратно', !!became && !!p.index.storageAt(T1 + '/изображения') && !!app.vault.getFileByPath(T1 + '/изображения/pic.png'));

  /*
   * §15.3 — сторонний перенос в обход UI.
   *
   * Сценарий прежний — канвас, вынесенный в корень пространства, — но теперь
   * схема по умолчанию разрешает канвас на любом уровне, и сам по себе такой
   * перенос законен. Поэтому на время проверки сужаем уровень книги до заметок:
   * проверяем механизм guard'а, а не конкретную раскладку схемы.
   */
  const savedSchema = JSON.parse(JSON.stringify(p.settings.schema));
  p.settings.schema = p.settings.schema.map((l, i) => (i === 0 ? { ...l, allowedKinds: ['note'] } : l));
  await p.saveSettings(); await NS.sleep(900);

  const canvasB = node('Обзор') || await (async () => { await mk(() => p.commandCreateChild(node('Книга X').uid, 'canvas'), 'Обзор'); return node('Обзор'); })();
  await app.fileManager.renameFile(app.vault.getFileByPath(canvasB.path), 'Знания/Обзор.canvas');
  await NS.sleep(1500);
  const modal = document.querySelector('.modal-container');
  const caught = !!modal && modal.textContent.includes('Нарушение структуры');
  if (modal) [...modal.querySelectorAll('button')].find(b => b.textContent === 'Отменить действие')?.click();
  await NS.sleep(1200);
  ok('§15.3 guard поймал сторонний перенос и откатил', caught && !app.vault.getFileByPath('Знания/Обзор.canvas'));

  p.settings.schema = savedSchema; await p.saveSettings(); await NS.sleep(700);

  // §15.10
  const files = NS.files().filter(f => f.startsWith('Знания')).sort();
  await app.plugins.disablePlugin('neuro-structure'); await NS.sleep(1200);
  const same = JSON.stringify(files) === JSON.stringify(NS.files().filter(f => f.startsWith('Знания')).sort());
  const explorerBack = !document.body.classList.contains('ns-hide-native-explorer');
  const bookFile = containerOf('Знания/10 Книга X') ?? 'Знания/10 Книга X/_index.md';
  const mdOk = (await app.vault.read(app.vault.getFileByPath(bookFile))).startsWith('---');
  await app.plugins.enablePlugin('neuro-structure'); await NS.sleep(1500);
  ok('§15.10 без плагина vault цел и читается', same && explorerBack && mdOk);

  // Порядок после лавины touch
  const bk = NS.p().index.roots()[0];
  const orderBefore = NS.p().index.children(bk.uid).map(n => n.order);
  for (const c of NS.p().index.children(bk.uid)) NS.p().index.touch(c.path);
  const orderAfter = NS.p().index.children(NS.p().index.roots()[0].uid).map(n => n.order);
  ok('порядок детей стабилен после touch', JSON.stringify(orderBefore) === JSON.stringify(orderAfter));

  /*
   * Окно создания: секции живут за `ns-hidden`, и однажды «Описание» с «Иконкой»
   * молча пропали у файла и канваса в свободном режиме. Юнит-тесты этого не
   * видят — проверяем видимость прямо в DOM.
   */
  const sectionsVisible = async (open, what) => {
    const done = open();
    await NS.waitFor('.ns-create'); await NS.sleep(350);
    if (what) {
      const seg = [...document.querySelectorAll('.ns-create-what .ns-create-segment')]
        .find(x => x.textContent.trim().startsWith(what));
      if (seg) { seg.click(); await NS.sleep(250); }
    }
    // Подписей в строке может быть несколько: цвет названия и метка живут рядом.
    const shown = [...document.querySelectorAll('.ns-create .ns-create-row')]
      .filter(r => getComputedStyle(r).display !== 'none')
      .flatMap(r => [...r.querySelectorAll('.ns-create-label')].map(l => l.textContent ?? ''));
    const has = (word) => shown.some(t => t && t.startsWith(word));
    const result = has('Описание') && has('Иконка') && has('Метка') && has('Цвет названия')
      && document.querySelectorAll('.ns-create .ns-label-strip').length === 2
      && document.querySelectorAll('.ns-create .ns-icon-cell').length > 0;
    for (const el of [...document.querySelectorAll('.modal-container .modal-bg')]) el.click();
    await NS.sleep(200);
    for (const el of [...document.querySelectorAll('.modal-container')]) el.remove();
    done.catch(() => {});
    await NS.sleep(250);
    return result;
  };

  const freeFolder = 'Знания/Свободная';
  if (!app.vault.getAbstractFileByPath(freeFolder)) await app.vault.createFolder(freeFolder);
  await NS.sleep(400);
  let sectionsOk = true;
  for (const what of ['Документ', 'Канвас', 'Папка']) {
    if (!(await sectionsVisible(() => NS.p().commandCreateIn({ type: 'folder', path: freeFolder }), what))) {
      sectionsOk = false;
      R['_секции_пропали_у'] = what;
    }
  }
  ok('в окне создания есть описание, иконка, метка и цвет названия', sectionsOk);

  await NS.p().activateView(); await NS.expandAll();
  R['_дерево'] = NS.rows().map(r => `${'  '.repeat(r.level-1)}${r.title}`);
  R['_провалено'] = Object.entries(R).filter(([k,v]) => v === false).map(([k])=>k);
  return R;
})()
