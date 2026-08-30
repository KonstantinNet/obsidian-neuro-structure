/**
 * §8.3 — модалка строгого режима.
 * [Исправить] · [Оставить, пометить исключением] · [Отменить действие]
 */
import { Modal, type App } from 'obsidian';
import type { GuardVerdict } from '../guard/verdict';
import { VIOLATION_LABELS } from '../guard/verdict';

export type ConflictChoice = 'fix' | 'except' | 'revert' | 'ignore';

export class ConflictModal extends Modal {
  private resolved = false;

  constructor(
    app: App,
    private verdict: GuardVerdict,
    private canRevert: boolean,
    private resolve: (choice: ConflictChoice) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('ns-conflict');
    contentEl.createEl('h3', { text: 'Нарушение структуры' });
    contentEl.createEl('p', {
      cls: 'ns-conflict-code',
      text: VIOLATION_LABELS[this.verdict.violation.code] ?? this.verdict.violation.code,
    });
    contentEl.createEl('p', { text: this.verdict.violation.message });
    contentEl.createEl('code', { cls: 'ns-conflict-path', text: this.verdict.path });

    const buttons = contentEl.createDiv({ cls: 'ns-conflict-buttons' });

    if (this.verdict.fix.type !== 'none') {
      const fix = buttons.createEl('button', { text: 'Исправить', cls: 'mod-cta' });
      fix.onclick = () => this.finish('fix');
    }
    if (this.canRevert) {
      const revert = buttons.createEl('button', { text: 'Отменить действие' });
      revert.onclick = () => this.finish('revert');
    }
    const except = buttons.createEl('button', { text: 'Оставить, пометить исключением' });
    except.onclick = () => this.finish('except');

    contentEl.createDiv({ cls: 'ns-conflict-note' }).setText(
      'Плагин никогда не удаляет файлы: максимум переносит обратно или в .neuro/attic/conflicts/.',
    );
  }

  private finish(choice: ConflictChoice): void {
    this.resolved = true;
    this.close();
    this.resolve(choice);
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.resolved) this.resolve('ignore');
  }
}
