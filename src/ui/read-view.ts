/**
 * Сквозное чтение.
 *
 * Дерево отвечает на вопрос «что где лежит», но читать книгу, щёлкая по главам,
 * невозможно. Этот вью собирает узел и всех его потомков в один прокручиваемый
 * документ и всё время сообщает, где читатель находится: подсвечивает раздел
 * в оглавлении, ведёт дерево слева за прокруткой и показывает, что дальше.
 *
 * Файлы при этом не трогаются: собирается представление, а не новый документ.
 */
import {
  ItemView,
  MarkdownRenderer,
  Notice,
  setIcon,
  type WorkspaceLeaf,
} from 'obsidian';
import { effectiveIcon } from '../model/forms';
import { stripFrontmatter } from '../model/import-md';
import { basename, extname } from '../util/paths';
import type { HNode } from '../model/types';
import type NeuroStructurePlugin from '../main';

export const VIEW_TYPE_READ = 'neuro-structure-read';

/** Что читаем: узел с потомками либо обычную папку с markdown-файлами. */
export type ReadSource =
  | { type: 'node'; uid: string }
  | { type: 'folder'; path: string };

/** Больше этого разделов за раз не собираем: страница перестанет отвечать. */
const MAX_SECTIONS = 200;

interface Section {
  path: string;
  title: string;
  depth: number;
  el: HTMLElement;
  tocEl: HTMLElement;
}

export class ReadView extends ItemView {
  private source: ReadSource | null = null;
  private sections: Section[] = [];
  private current = -1;
  private rendering = false;
  private renderQueued = false;
  private scrollQueued = false;
  /** Гасит слежение за прокруткой, пока идёт программный переход. */
  private jumping = false;

  private titleEl!: HTMLElement;
  private crumbsEl!: HTMLElement;
  private tocEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private navEl!: HTMLElement;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: NeuroStructurePlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_READ;
  }

  getIcon(): string {
    return 'book-open-text';
  }

  getDisplayText(): string {
    const root = this.rootNode();
    if (root) return `Читать: ${root.title}`;
    if (this.source?.type === 'folder') return `Читать: ${basename(this.source.path)}`;
    return 'Сквозное чтение';
  }

  /** Содержит ли открытая подборка этот файл — от этого зависит, прыгать или открывать заново. */
  contains(path: string): boolean {
    return this.sections.some((s) => s.path === path);
  }

  async setSource(source: ReadSource): Promise<void> {
    this.source = source;
    await this.render();
    // Новая подборка открывается с начала: остаточная прокрутка от предыдущего
    // документа иначе успевает сработать и показывает конец вместо начала.
    if (this.bodyEl) this.bodyEl.scrollTop = 0;
    this.current = -1;
    this.setCurrent(0, false);
  }

  /** Прокрутить к разделу. Возвращает false, если такого раздела здесь нет. */
  scrollTo(path: string): boolean {
    const index = this.sections.findIndex((s) => s.path === path);
    if (index === -1) return false;
    this.goTo(index);
    return true;
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('ns-read');
    this.buildFrame();
    this.registerDomEvent(this.bodyEl, 'scroll', () => this.onScroll());
    await this.render();
  }

  async onClose(): Promise<void> {
    this.contentEl.removeClass('ns-read');
    this.contentEl.empty();
    this.sections = [];
  }

  /**
   * Пересборка по изменению файлов. Место чтения сохраняется: терять его
   * посреди длинного документа — худшее, что может сделать читалка.
   */
  async refresh(): Promise<void> {
    if (!this.source) return;
    const at = this.sections[this.current]?.path;
    const offset = this.bodyEl?.scrollTop ?? 0;
    await this.render();
    if (at && this.scrollTo(at)) return;
    if (this.bodyEl) this.bodyEl.scrollTop = offset;
  }

  // ────────────────────────────── каркас ──────────────────────────────

  private buildFrame(): void {
    const { contentEl } = this;
    contentEl.empty();

    const head = contentEl.createDiv({ cls: 'ns-read-header' });
    this.crumbsEl = head.createDiv({ cls: 'ns-read-breadcrumbs' });
    this.titleEl = head.createDiv({ cls: 'ns-read-heading' });

    this.tocEl = contentEl.createDiv({ cls: 'ns-read-toc' });
    this.bodyEl = contentEl.createDiv({ cls: 'ns-read-scroll' });
    this.navEl = contentEl.createDiv({ cls: 'ns-read-nav' });
  }

  // ────────────────────────────── сборка ──────────────────────────────

  private rootNode(): HNode | null {
    return this.source?.type === 'node' ? this.plugin.index.get(this.source.uid) : null;
  }

  private async render(): Promise<void> {
    /*
     * Пересборка 200 секций легко длится дольше дебаунса файловых событий.
     * Пришедший в это время refresh нельзя терять — читалка оставалась бы со
     * старым содержимым до следующего события; запоминаем и перерисовываем ещё раз.
     */
    if (this.rendering) {
      this.renderQueued = true;
      return;
    }
    this.rendering = true;
    // Пока перестраиваем DOM, слежение за прокруткой молчит: браузер по пути
    // выдаёт промежуточные позиции, и раздел «прыгал» бы на случайный.
    this.jumping = true;
    try {
      if (!this.bodyEl) this.buildFrame();
      this.sections = [];
      this.current = -1;
      this.bodyEl.empty();
      this.tocEl.empty();
      this.navEl.empty();

      const plan = this.collect();
      if (plan.length === 0) {
        this.titleEl.setText('Сквозное чтение');
        this.crumbsEl.setText('');
        this.bodyEl.createDiv({ cls: 'ns-empty' }).setText(
          'Выберите узел или папку и вызовите «Читать целиком».',
        );
        return;
      }

      this.renderHeader();
      const shown = plan.slice(0, MAX_SECTIONS);
      for (const item of shown) this.addSection(item);
      if (plan.length > shown.length) {
        this.bodyEl.createDiv({ cls: 'ns-read-cut' }).setText(
          `Показаны первые ${shown.length} из ${plan.length} документов.`,
        );
      }

      this.renderNav();
      for (const section of this.sections) await this.fillSection(section);
      this.setCurrent(0, false);
    } finally {
      this.rendering = false;
      window.setTimeout(() => {
        this.jumping = false;
      }, 200);
      if (this.renderQueued) {
        this.renderQueued = false;
        void this.render();
      }
    }
  }

  /** Плоский список документов в порядке чтения. */
  private collect(): { path: string; title: string; depth: number }[] {
    if (!this.source) return [];

    if (this.source.type === 'folder') {
      // Обычная папка: читаем её markdown-файлы подряд. Иерархии здесь нет,
      // поэтому и глубина у всех одна.
      return this.plugin.index
        .listStorageChildren(this.source.path)
        .filter((e) => !e.isFolder && extname(e.path).toLowerCase() === '.md')
        .map((e) => ({ path: e.path, title: basename(e.path, '.md'), depth: 0 }));
    }

    const root = this.plugin.index.get(this.source.uid);
    if (!root) return [];
    const out: { path: string; title: string; depth: number }[] = [];
    const walk = (node: HNode, depth: number) => {
      out.push({ path: node.path, title: node.title, depth });
      for (const child of this.plugin.index.children(node.uid)) walk(child, depth + 1);
    };
    walk(root, 0);
    return out;
  }

  private renderHeader(): void {
    const root = this.rootNode();
    this.crumbsEl.empty();
    this.titleEl.empty();

    if (root) {
      const chain = [...this.plugin.index.ancestors(root.uid)].reverse();
      this.crumbsEl.setText(chain.length > 0 ? chain.map((n) => n.title).join(' › ') : root.spacePath);
      this.titleEl.setText(root.title);
    } else if (this.source?.type === 'folder') {
      this.crumbsEl.setText(this.source.path);
      this.titleEl.setText(basename(this.source.path));
    }
  }

  private addSection(item: { path: string; title: string; depth: number }): void {
    const el = this.bodyEl.createDiv({ cls: 'ns-read-section' });
    el.style.setProperty('--ns-read-depth', String(Math.min(item.depth, 4)));

    const head = el.createDiv({ cls: 'ns-read-head' });
    const node = this.plugin.index.byFilePath(item.path);
    const level = node ? this.plugin.index.schemaFor(node.spacePath).level(node.typeName) : null;
    setIcon(
      head.createSpan({ cls: 'ns-read-icon' }),
      node
        ? effectiveIcon({ explicit: node.icon, kind: node.kind, form: node.form, levelIcon: level?.icon })
        : 'file-text',
    );
    head.createEl(headingTag(item.depth), { cls: 'ns-read-title', text: item.title });

    const edit = head.createEl('button', {
      cls: 'ns-read-edit',
      attr: { title: 'Открыть в редакторе', 'aria-label': 'Открыть в редакторе' },
    });
    setIcon(edit, 'pencil');
    edit.onclick = () => void this.plugin.openPath(item.path, { forceEditor: true });

    if (node?.description) head.createSpan({ cls: 'ns-read-desc', text: node.description });

    const tocEl = this.tocEl.createDiv({ cls: 'ns-read-toc-item' });
    tocEl.style.paddingLeft = `${8 + Math.min(item.depth, 4) * 12}px`;
    tocEl.setText(item.title);
    tocEl.onclick = () => this.goTo(this.sections.findIndex((s) => s.path === item.path));

    this.sections.push({ path: item.path, title: item.title, depth: item.depth, el, tocEl });
  }

  private async fillSection(section: Section): Promise<void> {
    const body = section.el.createDiv({ cls: 'ns-read-body' });
    const node = this.plugin.index.byFilePath(section.path);

    if (node?.kind === 'canvas') {
      // Канвас в текст не разворачивается — это визуализация, а не документ.
      const link = body.createEl('a', { cls: 'ns-read-canvas', text: 'Открыть канвас' });
      link.onclick = (e) => {
        e.preventDefault();
        void this.plugin.openPath(section.path, { forceEditor: true });
      };
      return;
    }

    const file = this.app.vault.getFileByPath(section.path);
    if (!file) return;
    try {
      const text = stripFrontmatter(await this.app.vault.cachedRead(file)).rest.trim();
      if (text === '') {
        body.createDiv({ cls: 'ns-read-empty' }).setText('пусто');
        return;
      }
      await MarkdownRenderer.render(this.app, text, body, section.path, this);
    } catch (err) {
      console.error('[neuro-structure] не удалось отрисовать документ', section.path, err);
      new Notice(`Не удалось прочитать ${section.path}`, 4000);
    }
  }

  // ────────────────────────── где мы сейчас ──────────────────────────

  private renderNav(): void {
    this.navEl.empty();
    const prev = this.navEl.createEl('button', { cls: 'ns-read-nav-btn' });
    const counter = this.navEl.createDiv({ cls: 'ns-read-counter' });
    const next = this.navEl.createEl('button', { cls: 'ns-read-nav-btn ns-read-nav-next' });
    prev.onclick = () => this.goTo(this.current - 1);
    next.onclick = () => this.goTo(this.current + 1);
    this.updateNav(prev, counter, next);
  }

  private updateNav(prev?: HTMLElement, counter?: HTMLElement, next?: HTMLElement): void {
    const prevEl = prev ?? (this.navEl.children[0] as HTMLElement | undefined);
    const counterEl = counter ?? (this.navEl.children[1] as HTMLElement | undefined);
    const nextEl = next ?? (this.navEl.children[2] as HTMLElement | undefined);
    if (!prevEl || !counterEl || !nextEl) return;

    const before = this.sections[this.current - 1];
    const after = this.sections[this.current + 1];

    prevEl.empty();
    setIcon(prevEl.createSpan({ cls: 'ns-icon' }), 'chevron-left');
    prevEl.createSpan({ text: before ? before.title : 'Начало' });
    prevEl.toggleClass('ns-disabled', !before);

    nextEl.empty();
    nextEl.createSpan({ text: after ? after.title : 'Конец' });
    setIcon(nextEl.createSpan({ cls: 'ns-icon' }), 'chevron-right');
    nextEl.toggleClass('ns-disabled', !after);

    counterEl.setText(
      this.sections.length === 0 ? '' : `${Math.max(this.current, 0) + 1} из ${this.sections.length}`,
    );
  }

  private goTo(index: number): void {
    const section = this.sections[index];
    if (!section) return;
    this.setCurrent(index, true);
    // Пока идёт программная прокрутка, слежение молчит: иначе промежуточные
    // разделы дёргали бы дерево по пути к цели.
    this.jumping = true;
    section.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => {
      this.jumping = false;
    }, 400);
  }

  private onScroll(): void {
    if (this.jumping || this.scrollQueued || this.sections.length === 0) return;
    this.scrollQueued = true;
    window.requestAnimationFrame(() => {
      this.scrollQueued = false;
      this.setCurrent(this.sectionAtTop(), true);
    });
  }

  /**
   * Текущий раздел — последний, чья шапка уже ушла выше линии чтения.
   * Линия взята на четверти высоты: у самого верха переключение казалось бы
   * запаздывающим, а по центру — опережающим.
   */
  private sectionAtTop(): number {
    const line = this.bodyEl.getBoundingClientRect().top + this.bodyEl.clientHeight * 0.25;
    let index = 0;
    for (let i = 0; i < this.sections.length; i++) {
      if (this.sections[i].el.getBoundingClientRect().top <= line) index = i;
      else break;
    }
    return index;
  }

  private setCurrent(index: number, notify: boolean): void {
    if (index < 0 || index >= this.sections.length) return;
    if (index === this.current) return;
    this.current = index;

    this.sections.forEach((s, i) => {
      s.tocEl.toggleClass('ns-read-toc-current', i === index);
      s.el.toggleClass('ns-read-section-current', i === index);
    });
    this.sections[index].tocEl.scrollIntoView({ block: 'nearest' });
    this.updateNav();

    // Дерево слева должно показывать, где читатель находится сейчас.
    if (notify) this.plugin.onReadingSection(this.sections[index].path);
  }
}

/** Заголовки идут по глубине, но не мельче h6. */
function headingTag(depth: number): keyof HTMLElementTagNameMap {
  return (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'][Math.min(depth, 5)] ?? 'h6') as keyof HTMLElementTagNameMap;
}
