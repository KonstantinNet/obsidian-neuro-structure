/**
 * §10.3 — мобильная замена drag&drop.
 *
 * Drag&drop на тач-экранах ненадёжен и конфликтует со скроллом. Список
 * родителей уже отфильтрован по `canMove()`: недопустимые просто не
 * показываются — это лучше, чем показать и потом отказать.
 */
import { FuzzySuggestModal, Notice, type App, type FuzzyMatch } from 'obsidian';
import type { HNode } from '../model/types';
import type NeuroStructurePlugin from '../main';

export class MoveModal extends FuzzySuggestModal<HNode> {
  constructor(
    app: App,
    private plugin: NeuroStructurePlugin,
    private node: HNode,
  ) {
    super(app);
    this.setPlaceholder(`Куда переместить «${node.title}»`);
    this.setInstructions([
      { command: '↑↓', purpose: 'выбор' },
      { command: '↵', purpose: 'переместить' },
      { command: 'esc', purpose: 'отмена' },
    ]);
  }

  getItems(): HNode[] {
    return this.plugin.index
      .snapshot()
      .nodes.filter((candidate) => this.plugin.checkMove(this.node, candidate).ok)
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  getItemText(item: HNode): string {
    const trail = this.plugin.index.breadcrumbs(item.uid).map((n) => n.title).join(' → ');
    return trail;
  }

  renderSuggestion(match: FuzzyMatch<HNode>, el: HTMLElement): void {
    const node = match.item;
    const schema = this.plugin.index.schemaFor(node.spacePath);
    el.addClass('ns-move-suggestion');
    el.createDiv({ cls: 'ns-move-title', text: this.getItemText(node) });
    el.createDiv({
      cls: 'ns-move-meta',
      text: `${schema.level(node.typeName)?.label ?? node.typeName} · ${node.path}`,
    });
  }

  onChooseItem(item: HNode): void {
    void this.plugin.moveNode(this.node, item).then((verdict) => {
      if (verdict.ok) new Notice(`«${this.node.title}» → «${item.title}»`, 3000);
    });
  }
}
