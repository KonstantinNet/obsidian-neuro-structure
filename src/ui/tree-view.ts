/**
 * §10.1 — собственный ItemView.
 *
 * ADR-3: официального API у нативного проводника нет, monkey-patch ломается
 * на апдейтах. Свой view стабилен и одинаков на мобилке.
 */
import { ItemView, Scope, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import Tree from './Tree.svelte';
import { TreeController } from './tree-controller';
import type NeuroStructurePlugin from '../main';

export const VIEW_TYPE_NS = 'neuro-structure-tree';

export class HierarchyView extends ItemView {
  private component: ReturnType<typeof mount> | null = null;
  readonly controller: TreeController;

  constructor(leaf: WorkspaceLeaf, plugin: NeuroStructurePlugin) {
    super(leaf);
    this.controller = new TreeController(plugin);

    /*
     * Свой `Scope` вместо команды с горячей клавишей.
     *
     * Сочетания с модификатором Obsidian разбирает своим keymap раньше, чем
     * событие дойдёт до DOM панели, — поэтому `Cmd+Backspace` слушателем не
     * ловился. Команда это чинила, но заводила лишнюю строку в настройках
     * горячих клавиш и грозила конфликтом с чужими привязками.
     *
     * `Scope` живёт вместе с view: работает, только когда работа идёт в
     * панели, в списке горячих клавиш не появляется и ничего не перехватывает
     * у остального Obsidian.
     */
    this.scope = new Scope(this.app.scope);
    const remove = (event: KeyboardEvent): boolean => {
      /*
       * Scope панели активен и когда фокус в её полях ввода — в поиске, в датах
       * фильтра. Там Backspace обязан стирать символ, а не открывать «Удалить?».
       * `true` = пропустить событие дальше, к обычной обработке.
       */
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return true;
      }
      event.preventDefault();
      void this.controller.deleteMarked();
      return false;
    };
    this.scope.register(['Mod'], 'Backspace', remove);
    this.scope.register([], 'Backspace', remove);
    this.scope.register([], 'Delete', remove);
  }

  getViewType(): string {
    return VIEW_TYPE_NS;
  }

  getDisplayText(): string {
    return 'Иерархия';
  }

  getIcon(): string {
    return 'list-tree';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('ns-tree');
    this.component = mount(Tree, {
      target: this.contentEl,
      props: { controller: this.controller },
    });

    /*
     * Клавиши ловим на всей панели, а не на строке.
     *
     * У строки есть `tabindex`, но фокус на ней держится не всегда: после
     * контекстного меню, после модалки, после клика по пустому месту он
     * уезжает выше. Delete и стрелки от этого переставали работать —
     * ровно так это и выглядело со стороны: «горячая клавиша не работает».
     * `containerEl` перекрывает всю панель, поэтому событие доходит всегда.
     */
    this.registerDomEvent(this.containerEl, 'keydown', (event: KeyboardEvent) => {
      this.controller.handleKey(event);
    });

    this.requestRender();
  }

  async onClose(): Promise<void> {
    if (this.component) {
      await unmount(this.component);
      this.component = null;
    }
    this.contentEl.removeClass('ns-tree');
    this.contentEl.empty();
  }

  requestRender(): void {
    this.controller.requestRender();
  }

  revealPath(path: string): void {
    this.controller.revealPath(path);
  }

  setActivePath(path: string | null): void {
    this.controller.setActivePath(path);
  }
}
