<script lang="ts">
  /**
   * §10.2 — рендер дерева.
   *
   * Дерево — это состояние (раскрытие, выделение, drag, бейджи зон и свежести),
   * и на ручном DOM оно развалится. Отсюда Svelte-компонент, а не голый DOM.
   */
  import { onMount } from 'svelte';
  import { setIcon } from 'obsidian';
  import type { Row, TreeController } from './tree-controller';
  import { DATE_RANGES, toDateInput } from '../model/query';
  import { sortLabel, type SortMode } from '../model/sort';
  import { labelToken } from './tree-controller';

  const { controller }: { controller: TreeController } = $props();

  let rows = $state<Row[]>([]);
  let activePath = $state<string | null>(null);
  let virtualize = $state(false);
  const rowHeight = $derived(controller.rowHeight); // зависит только от платформы
  let scrollTop = $state(0);
  let viewportHeight = $state(600);
  let scroller: HTMLDivElement | null = $state(null);
  // Куда бьёт «+» в шапке. Без подписи это было главной непонятностью дерева.
  let createTarget = $state('в корне пространства');
  let readTarget = $state('выделенное целиком');

  let searchOpen = $state(false);
  let filtersOpen = $state(false);
  let searchText = $state('');
  let strict = $state(false);
  let sinceDays = $state<number | null>(null);
  let activeTags = $state<string[]>([]);
  let tags = $state<{ tag: string; count: number }[]>([]);
  let queryActive = $state(false);
  let sortMode = $state<SortMode>('manual');
  let showZones = $state(false);
  let hiddenShown = $state(false);
  let sortScope = $state('в корне');
  let renamingPath = $state<string | null>(null);
  let renameInitial = $state('');
  let dateFrom = $state('');
  let dateTo = $state('');
  let fromEl: HTMLInputElement | null = $state(null);
  let toEl: HTMLInputElement | null = $state(null);

  /*
   * Значение читаем прямо из полей: календарь шлёт `change`, ручной ввод —
   * `input`, а привязка Svelte обновляется не на всех из них.
   */
  function applyDates() {
    dateFrom = fromEl?.value ?? '';
    dateTo = toEl?.value ?? '';
    sinceDays = null;
    controller.setDateRange(dateFrom, dateTo);
  }
  const ranges = DATE_RANGES;
  const filtersActive = $derived(sinceDays !== null || activeTags.length > 0 || dateFrom !== '' || dateTo !== '');

  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  function onSearchInput() {
    // Дебаунс: поиск по тексту читает файлы, дёргать его на каждую букву незачем.
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => controller.setQueryText(searchText, strict), 250);
  }

  function clearSearch() {
    searchText = '';
    strict = false;
    controller.setQueryText('', false);
  }

  function resetAll() {
    searchText = '';
    strict = false;
    sinceDays = null;
    dateFrom = '';
    dateTo = '';
    activeTags = [];
    controller.clearQuery();
  }

  onMount(() => {
    const unsubscribe = controller.subscribe((next, active) => {
      rows = next;
      activePath = active;
      createTarget = controller.rootLabel();
      readTarget = controller.readLabel();
      queryActive = controller.queryActive();
      tags = controller.availableTags();
      activeTags = controller.getQuery().tags;
      sortMode = controller.sortMode();
      showZones = controller.showZones();
      hiddenShown = controller.hiddenShown();
      sortScope = controller.sortScopeLabel();
      renamingPath = controller.renamingPath();
      renameInitial = controller.renameInitial();
      virtualize = next.length > controller.virtualizeThreshold;
    });
    controller.requestRender();
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) viewportHeight = e.contentRect.height;
    });
    if (scroller) ro.observe(scroller);
    return () => {
      unsubscribe();
      ro.disconnect();
      // Отложенные таймеры не должны дёргать контроллер после размонтирования.
      if (searchTimer) clearTimeout(searchTimer);
      if (hoverTimer) clearTimeout(hoverTimer);
    };
  });

  // Окно виртуализации: считаем только видимые строки плюс запас.
  const OVERSCAN = 12;
  const start = $derived(virtualize ? Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN) : 0);
  const end = $derived(
    virtualize
      ? Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + OVERSCAN)
      : rows.length,
  );
  const visible = $derived(rows.slice(start, end));
  const padTop = $derived(virtualize ? start * rowHeight : 0);
  const padBottom = $derived(virtualize ? Math.max(0, (rows.length - end) * rowHeight) : 0);

  function icon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return {
      update(next: string) {
        node.empty();
        setIcon(node, next);
      },
    };
  }

  function onScroll(e: Event) {
    scrollTop = (e.currentTarget as HTMLDivElement).scrollTop;
  }

  /** Отступ строки по глубине — общая формула для вёрстки и для области сброса. */
  function indentOf(depth: number): number {
    return 6 + depth * 17;
  }

  function rowKey(row: Row): string {
    return row.type === 'node' ? `n:${row.uid}` : `${row.type}:${row.path}`;
  }

  function handleClick(row: Row, event: MouseEvent) {
    if (row.type === 'node') controller.activate(row, event);
    else if (row.type === 'storage') controller.toggleStorage(row.path, event);
    else if (!controller.handleMark(row.path, event)) controller.openPath(row.path, event);
  }

  /**
   * Клавиши уровня строки. Всё, что относится ко всей панели, — удаление,
   * выделение, движение по строкам — живёт во view: там фокус предсказуем.
   */
  function handleKey(row: Row, event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleClick(row, new MouseEvent('click'));
      return;
    }
    if (event.key === 'ArrowRight' && row.type === 'node' && row.hasChildren && !row.expanded) {
      controller.toggle(row.uid);
    } else if (event.key === 'ArrowLeft' && row.type === 'node' && row.expanded) {
      controller.toggle(row.uid);
    } else if (event.key === 'ArrowRight' && row.type === 'storage' && !row.expanded) {
      controller.toggleStorage(row.path);
    } else if (event.key === 'ArrowLeft' && row.type === 'storage' && row.expanded) {
      controller.toggleStorage(row.path);
    } else if (event.key === 'F2') {
      event.preventDefault();
      controller.startRename(
        row.type === 'node' ? { type: 'node', uid: row.uid } : { type: row.type, path: row.path },
      );
    }
  }

  // ── Inline-переименование ──
  // Контракт против двойного срабатывания: Enter коммитит и снимает состояние,
  // последующий blur видит пустое состояние и становится no-op (см. контроллер).
  function renameFocus(node: HTMLInputElement) {
    window.setTimeout(() => {
      // preventScroll: focus() в Electron делает неявный scroll-into-view.
      node.focus({ preventScroll: true });
      node.select();
    }, 0);
  }

  function onRenameKey(event: KeyboardEvent) {
    // Буквы не должны доходить до обработчиков строки и панели.
    event.stopPropagation();
    const input = event.currentTarget as HTMLInputElement;
    if (event.key === 'Enter') {
      event.preventDefault();
      void controller.commitRename(input.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      controller.cancelRename();
    }
  }

  function onContext(row: Row, event: MouseEvent) {
    event.preventDefault();
    controller.contextMenu(row, event);
  }

  // ── Перетаскивание ──
  // Механика на HTML5 DnD (она надёжно даёт события drop), а вид — свой:
  // родной «призрак» браузера статичен, а Obsidian показывает живую плашку
  // с именем и подсказкой, куда именно ляжет объект.
  let dragPath = $state<string | null>(null);
  let dropPath = $state<string | null>(null);
  /*
   * Подсвечивается не строка, а вся область цели — вместе с её содержимым,
   * как папка со всеми детьми в нативном проводнике. Дерево у нас плоское,
   * поэтому область считается диапазоном строк по глубине.
   */
  let dropRegion = $state<Set<string>>(new Set());
  // `rows` в выражении нужен только как зависимость: пересчитать выделение
  // при каждой перерисовке. Само значение всегда берётся из контроллера.
  let selection = $derived.by(() => {
    void rows;
    return controller.markedWithNested();
  });
  let dropFirst = $state<string | null>(null);
  let dropLast = $state<string | null>(null);
  /* Левый край области — отступ самой цели: как в проводнике, блок сужается
     по вложенности, а не растягивается на всю ширину панели. */
  let dropInset = $state(0);
  let rootDropActive = $state(false);
  let ghostEl: HTMLElement | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverPath: string | null = null;

  /** Строки, входящие в область цели: сама цель и всё, что под ней вложено. */
  function regionOf(row: Row): { paths: Set<string>; first: string; last: string } {
    const start = rows.indexOf(row);
    const paths = new Set<string>([row.path]);
    let last = row.path;
    for (let i = start + 1; i < rows.length && rows[i].depth > row.depth; i++) {
      paths.add(rows[i].path);
      last = rows[i].path;
    }
    return { paths, first: row.path, last };
  }

  function clearRegion() {
    dropPath = null;
    dropRegion = new Set();
    dropFirst = null;
    dropLast = null;
    dropInset = 0;
  }

  function makeGhost(row: Row) {
    const el = document.createElement('div');
    el.addClass('drag-ghost', 'ns-drag-ghost');
    const self = el.createDiv({ cls: 'drag-ghost-self' });
    setIcon(self.createSpan(), row.icon);
    self.createSpan({ text: row.title });
    el.createDiv({ cls: 'drag-ghost-action', text: 'перетащите на узел или папку' });
    document.body.appendChild(el);
    return el;
  }

  function moveGhost(x: number, y: number) {
    if (!ghostEl) return;
    ghostEl.style.left = `${x + 12}px`;
    ghostEl.style.top = `${y + 12}px`;
  }

  function setGhostAction(text: string, ok: boolean) {
    if (!ghostEl) return;
    const action = ghostEl.querySelector('.drag-ghost-action');
    if (action) action.textContent = text;
    ghostEl.toggleClass('ns-drag-ghost-blocked', !ok);
  }

  function clearHoverTimer() {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    hoverPath = null;
  }

  function onDragStart(row: Row, event: DragEvent) {
    dragPath = row.path;
    event.dataTransfer?.setData('text/plain', row.path);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      // Прячем родной призрак: вместо него ведём свою плашку за курсором.
      const blank = document.createElement('canvas');
      blank.width = blank.height = 1;
      event.dataTransfer.setDragImage(blank, 0, 0);
    }
    ghostEl = makeGhost(row);
    moveGhost(event.clientX, event.clientY);
  }

  /** Тащат ли что-то не из нашего дерева: файл Obsidian либо файлы системы. */
  function externalDrag(event: DragEvent): boolean {
    if (dragPath) return false;
    if (controller.externalDrag()) return true;
    return [...(event.dataTransfer?.types ?? [])].includes('Files');
  }

  function onDragOver(row: Row, event: DragEvent) {
    if (!dragPath) {
      if (!externalDrag(event)) return;
      const verdict = controller.externalVerdict(row);
      // Плашку рисует сам Obsidian — мы только дописываем в неё, куда уронится.
      controller.setDragAction(verdict.ok ? verdict.action : verdict.action || 'сюда нельзя');
      if (!verdict.ok) {
        clearRegion();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
        clearHoverTimer();
        return;
      }
      event.preventDefault();
      markRegion(row);
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      queueHoverExpand(row);
      return;
    }
    moveGhost(event.clientX, event.clientY);

    const verdict = controller.dropVerdict(dragPath, row);
    setGhostAction(verdict.ok ? verdict.action : verdict.action || 'сюда нельзя', verdict.ok);

    if (!verdict.ok) {
      clearRegion();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      clearHoverTimer();
      return;
    }

    event.preventDefault();
    markRegion(row);
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    queueHoverExpand(row);
  }

  function markRegion(row: Row) {
    const region = regionOf(row);
    dropPath = row.path;
    dropRegion = region.paths;
    dropFirst = region.first;
    dropLast = region.last;
    dropInset = indentOf(row.depth);
  }

  /** Задержали над свёрнутой целью — раскрываем её, чтобы уронить глубже. */
  function queueHoverExpand(row: Row) {
    if (hoverPath === row.path) return;
    clearHoverTimer();
    hoverPath = row.path;
    hoverTimer = setTimeout(() => controller.hoverExpand(row), 700);
  }

  function onDrop(row: Row, event: DragEvent) {
    event.preventDefault();
    const source = dragPath;
    const files = [...(event.dataTransfer?.files ?? [])];
    finishDrag();
    if (source) {
      void controller.drop(source, row);
      return;
    }
    void controller.dropExternal(row, files);
  }

  /** Сброс в пустое место списка — «положить в корень», как в проводнике. */
  function onRootDragOver(event: DragEvent) {
    // Событие уже принято строкой (preventDefault) и всплыло сюда — не наше:
    // без проверки подсвечивался весь скроллер поверх области цели.
    if (event.defaultPrevented) return;
    if (dragPath || !externalDrag(event)) return;
    if (controller.rootDropFolder() === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    rootDropActive = true;
  }

  function onRootDrop(event: DragEvent) {
    /*
     * Drop по строке всплывает сюда уже обработанным, а `finishDrag()` к этому
     * моменту обнулил dragPath — без проверки файлы из системы импортировались
     * бы дважды, а внутренний drag ловил ложный «укажите пространство».
     */
    if (event.defaultPrevented) return;
    if (dragPath) return;
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    rootDropActive = false;
    void controller.dropIntoRoot(files);
  }

  function finishDrag() {
    dragPath = null;
    clearRegion();
    clearHoverTimer();
    ghostEl?.remove();
    ghostEl = null;
  }

  function onDragEnd() {
    finishDrag();
  }
</script>

<div class="ns-tree-toolbar">
  <button
    class="ns-toolbar-btn"
    title="Создать {createTarget}"
    aria-label="Создать {createTarget}"
    onclick={() => controller.createHere()}
  >
    <span class="ns-icon" use:icon={'plus'}></span>
  </button>
  <button
    class="ns-toolbar-btn"
    title="Читать {readTarget}"
    aria-label="Читать целиком"
    onclick={() => controller.readHere()}
  >
    <span class="ns-icon" use:icon={'book-open-text'}></span>
  </button>
  <button class="ns-toolbar-btn" title="Импортировать markdown" aria-label="Импортировать markdown" onclick={() => controller.importHere()}>
    <span class="ns-icon" use:icon={'file-input'}></span>
  </button>
  <button class="ns-toolbar-btn" title="Свернуть всё" aria-label="Свернуть всё" onclick={() => controller.collapseAll()}>
    <span class="ns-icon" use:icon={'chevrons-down-up'}></span>
  </button>
  <button
    class="ns-toolbar-btn"
    class:ns-toolbar-btn-on={searchOpen}
    title="Поиск"
    aria-label="Поиск"
    onclick={() => { searchOpen = !searchOpen; if (!searchOpen) clearSearch(); }}
  >
    <span class="ns-icon" use:icon={'search'}></span>
  </button>
  <button
    class="ns-toolbar-btn"
    class:ns-toolbar-btn-on={sortMode !== 'manual'}
    title="Порядок {sortScope}: {sortLabel(sortMode)}"
    aria-label="Порядок строк"
    onclick={(e) => controller.openSortMenu(e)}
  >
    <span class="ns-icon" use:icon={'arrow-up-narrow-wide'}></span>
  </button>
  <button
    class="ns-toolbar-btn"
    class:ns-toolbar-btn-on={filtersOpen || filtersActive}
    title="Фильтры"
    aria-label="Фильтры"
    onclick={() => (filtersOpen = !filtersOpen)}
  >
    <span class="ns-icon" use:icon={'sliders-horizontal'}></span>
  </button>
  <button
    class="ns-toolbar-btn"
    class:ns-toolbar-btn-on={hiddenShown}
    title={hiddenShown ? 'Скрыть скрытые файлы' : 'Показать скрытые файлы'}
    aria-label="Скрытые файлы"
    onclick={() => controller.toggleHidden()}
  >
    <span class="ns-icon" use:icon={hiddenShown ? 'eye' : 'eye-off'}></span>
  </button>
  <button class="ns-toolbar-btn" title="Пересобрать индекс" aria-label="Пересобрать индекс" onclick={() => controller.rebuild()}>
    <span class="ns-icon" use:icon={'refresh-cw'}></span>
  </button>
</div>

{#if searchOpen}
  <div class="ns-search">
    <span class="ns-icon ns-search-glyph" use:icon={'search'}></span>
    <input
      class="ns-search-input"
      type="text"
      placeholder="Поиск по названиям, описаниям, тегам и тексту"
      bind:value={searchText}
      oninput={onSearchInput}
      onkeydown={(e) => { if (e.key === 'Escape') { searchOpen = false; clearSearch(); } }}
    />
    <label class="ns-search-strict" title="Искать фразу целиком, а не слова вразнобой">
      <input type="checkbox" bind:checked={strict} onchange={onSearchInput} />
      <span>строгое</span>
    </label>
  </div>
{/if}

{#if filtersOpen}
  <div class="ns-filters">
    <div class="ns-filters-label">Изменено</div>
    <div class="ns-filters-chips">
      {#each ranges as range}
        <button
          class="ns-chip"
          class:ns-chip-on={sinceDays === range.days}
          onclick={() => {
            sinceDays = range.days;
            controller.setSinceDays(range.days);
            dateFrom = toDateInput(controller.getQuery().since);
            dateTo = '';
          }}
        >{range.label}</button>
      {/each}
    </div>

    <div class="ns-filters-dates">
      <label>
        <span>от</span>
        <input type="date" bind:this={fromEl} value={dateFrom} oninput={applyDates} onchange={applyDates} />
      </label>
      <label>
        <span>до</span>
        <input type="date" bind:this={toEl} value={dateTo} oninput={applyDates} onchange={applyDates} />
      </label>
    </div>

    <div class="ns-filters-label">Теги</div>
    {#if tags.length === 0}
      <div class="ns-filters-empty">В управляемых пространствах пока нет тегов.</div>
    {:else}
      <div class="ns-filters-chips">
        {#each tags as t}
          <button
            class="ns-chip"
            class:ns-chip-on={activeTags.includes(t.tag)}
            onclick={() => { controller.toggleTag(t.tag); activeTags = controller.getQuery().tags; }}
          >#{t.tag}<span class="ns-chip-count">{t.count}</span></button>
        {/each}
      </div>
    {/if}

    <button class="ns-filters-reset" onclick={resetAll}>Сбросить всё</button>
  </div>
{/if}

{#if queryActive}
  <div class="ns-search-summary">
    Найдено узлов: {rows.filter((r) => r.match).length}
    <button class="ns-chip" onclick={resetAll}>сбросить</button>
  </div>
{/if}

<!-- role="tree": контейнер строк — дерево и для читалок экрана, и для a11y-проверки Svelte. -->
<div
  class="ns-tree-scroller"
  role="tree"
  tabindex="-1"
  class:ns-tree-root-drop={rootDropActive}
  bind:this={scroller}
  onscroll={onScroll}
  ondragover={onRootDragOver}
  ondrop={onRootDrop}
  ondragleave={() => (rootDropActive = false)}
>
  {#if rows.length === 0}
    <div class="ns-empty">
      <p>Пока нет ни одного управляемого пространства.</p>
      <p class="ns-empty-hint">
        Добавьте корень в настройках плагина или заведите <code>.neuro/spaces.yaml</code>.
        Пока ни одно пространство не объявлено строгим, плагин ничего не запрещает.
      </p>
      <button class="ns-empty-btn" onclick={() => controller.openSettings()}>Открыть настройки</button>
    </div>
  {:else}
    <div style:height="{padTop}px"></div>
    {#each visible as row (rowKey(row))}
      <div
        class="ns-row"
        class:ns-row-active={row.path === activePath}
        class:ns-row-marked={selection.has(row.path)}
        class:ns-row-drop-region={dropRegion.has(row.path)}
        class:ns-row-drop-first={dropFirst === row.path}
        class:ns-row-drop-last={dropLast === row.path}
        class:ns-row-drop-head={dropPath === row.path}
        class:ns-row-dragged={dragPath === row.path}
        class:ns-row-title-colored={!!labelToken(row.titleColor)}
        style:--ns-title-color={labelToken(row.titleColor) ?? 'inherit'}
        style:--ns-label={labelToken(row.label) ?? 'transparent'}
        class:ns-row-canvas={row.type === 'node' && row.kind === 'canvas'}
        style:padding-left="{indentOf(row.depth)}px"
        style:--ns-depth={row.depth}
        style:--ns-drop-inset="{dropInset}px"
        style:height="{rowHeight}px"
        role="treeitem"
        tabindex="0"
        aria-level={row.depth + 1}
        aria-expanded={row.type === 'node' ? (row.hasChildren ? row.expanded : undefined) : row.type === 'storage' ? row.expanded : undefined}
        aria-selected={row.path === activePath}
        draggable={renamingPath !== row.path}
        onclick={(e) => handleClick(row, e)}
        onkeydown={(e) => handleKey(row, e)}
        oncontextmenu={(e) => onContext(row, e)}
        ondragstart={(e) => onDragStart(row, e)}
        ondragover={(e) => onDragOver(row, e)}
        ondrop={(e) => onDrop(row, e)}
        ondragend={onDragEnd}
      >
        {#if row.type === 'node' && row.hasChildren}
          <button
            class="ns-chevron"
            class:ns-chevron-open={row.expanded}
            aria-label={row.expanded ? 'Свернуть' : 'Развернуть'}
            onclick={(e) => { e.stopPropagation(); controller.toggle(row.uid); }}
          >
            <span class="ns-icon" use:icon={'chevron-right'}></span>
          </button>
        {:else if row.type === 'storage'}
          <button
            class="ns-chevron"
            class:ns-chevron-open={row.expanded}
            aria-label={row.expanded ? 'Свернуть' : 'Развернуть'}
            onclick={(e) => { e.stopPropagation(); controller.toggleStorage(row.path); }}
          >
            <span class="ns-icon" use:icon={'chevron-right'}></span>
          </button>
        {:else}
          <span class="ns-chevron ns-chevron-empty"></span>
        {/if}

        <span class="ns-type-icon" use:icon={row.icon}></span>
        {#if renamingPath === row.path}
          <input
            class="ns-title ns-rename-input"
            value={renameInitial}
            use:renameFocus
            onclick={(e) => e.stopPropagation()}
            ondblclick={(e) => e.stopPropagation()}
            onkeydown={onRenameKey}
            onblur={(e) => void controller.commitRename((e.currentTarget as HTMLInputElement).value)}
          />
        {:else}
          <span class="ns-title" title={row.tooltip}>{row.title}</span>
        {/if}

        {#if row.match}
          <span class="ns-match">{row.match}</span>
        {/if}
        {#if row.subtitle}
          <!-- Короткое описание вместо метки уровня: уровень и так виден по вложенности. -->
          <span class="ns-subtitle">{row.subtitle}</span>
        {/if}

        <span class="ns-row-tail">
          {#if row.type === 'node' && row.violations.length > 0}
            <!-- §10.2: нарушение — иконка, НЕ цвет. Цвет зарезервирован под зону. -->
            <span
              class="ns-violation"
              title={row.violations.join('\n')}
              aria-label="Нарушение иерархии"
              use:icon={'alert-triangle'}
            ></span>
          {/if}
          {#if row.type === 'storage' && row.looksLikeNode}
            <span
              class="ns-hint"
              title="Похоже, это должен быть узел: внутри лежат заметки с ns-uid"
              aria-label="Похоже, это должен быть узел"
              use:icon={'help-circle'}
            ></span>
          {/if}
          {#if row.type === 'node' && row.freshness && row.freshness !== 'fresh'}
            <span class="ns-freshness ns-freshness-{row.freshness}" title="Свежесть: {row.freshness}"></span>
          {/if}
          {#if labelToken(row.label)}
            <!-- Цвет в дереве значит ровно одно: метку, которую поставил человек. -->
            <span class="ns-label" title="Метка"></span>
          {/if}
          {#if showZones && row.type === 'node' && row.zone}
            <span class="ns-zone ns-zone-{row.zone}" title="Зона: {row.zone}"></span>
          {/if}
          {#if row.canAdd}
            <button
              class="ns-add"
              title={row.type === 'storage' ? 'Создать в этой папке' : 'Создать внутри'}
              aria-label="Создать внутри"
              onclick={(e) => { e.stopPropagation(); controller.createIn(row); }}
            >
              <span class="ns-icon" use:icon={'plus'}></span>
            </button>
          {/if}
        </span>
      </div>
    {/each}
    <div style:height="{padBottom}px"></div>
  {/if}
</div>
