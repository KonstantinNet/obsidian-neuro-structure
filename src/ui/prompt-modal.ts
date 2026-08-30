/**
 * Простой ввод строки: имя нового узла, переименование.
 * Отдельная модалка нужна, потому что на мобилке `window.prompt` недоступен.
 */
import { Modal, Setting, type App } from 'obsidian';

export class PromptModal extends Modal {
  private value: string;
  private submitted = false;

  constructor(
    app: App,
    private title: string,
    initial: string,
    private resolve: (value: string | null) => void,
    private cta = 'ОК',
  ) {
    super(app);
    this.value = initial;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: this.title });

    const setting = new Setting(contentEl).addText((t) => {
      t.setValue(this.value).onChange((v) => {
        this.value = v;
      });
      t.inputEl.addClass('ns-prompt-input');
      t.inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.submit();
        }
      });
      window.setTimeout(() => {
        t.inputEl.focus();
        t.inputEl.select();
      }, 0);
    });
    setting.settingEl.addClass('ns-prompt-setting');

    new Setting(contentEl)
      .addButton((b) => b.setButtonText(this.cta).setCta().onClick(() => this.submit()))
      .addButton((b) => b.setButtonText('Отмена').onClick(() => this.close()));
  }

  private submit(): void {
    const value = this.value.trim();
    if (value === '') return;
    this.submitted = true;
    this.close();
    this.resolve(value);
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.submitted) this.resolve(null);
  }
}

export function prompt(app: App, title: string, initial = '', cta = 'ОК'): Promise<string | null> {
  return new Promise((resolve) => new PromptModal(app, title, initial, resolve, cta).open());
}

/** Выбор одного варианта из списка — используется для kind и пространства. */
export class ChoiceModal<T> extends Modal {
  private picked = false;

  constructor(
    app: App,
    private title: string,
    private items: { value: T; label: string; description?: string; icon?: string }[],
    private resolve: (value: T | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('ns-choice');
    contentEl.createEl('h3', { text: this.title });
    for (const item of this.items) {
      const row = contentEl.createDiv({ cls: 'ns-choice-item' });
      row.tabIndex = 0;
      row.createDiv({ cls: 'ns-choice-label', text: item.label });
      if (item.description) row.createDiv({ cls: 'ns-choice-desc', text: item.description });
      const choose = () => {
        this.picked = true;
        this.close();
        this.resolve(item.value);
      };
      row.onclick = choose;
      row.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          choose();
        }
      };
    }
    window.setTimeout(() => (contentEl.querySelector('.ns-choice-item') as HTMLElement | null)?.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.picked) this.resolve(null);
  }
}

export function choose<T>(
  app: App,
  title: string,
  items: { value: T; label: string; description?: string }[],
): Promise<T | null> {
  return new Promise((resolve) => new ChoiceModal(app, title, items, resolve).open());
}

/**
 * Подтверждение необратимого действия.
 *
 * Отдельно от `choose`, потому что здесь важен акцент: опасная кнопка красная
 * и не в фокусе, а Escape и клик мимо означают «нет». Удаление — единственное
 * место в плагине, где мы трогаем пользовательский контент безвозвратно.
 */
export function confirmAction(
  app: App,
  title: string,
  message: string,
  cta = 'Удалить',
): Promise<boolean> {
  return new Promise((resolve) => {
    let decided = false;
    const modal = new (class extends Modal {
      onOpen(): void {
        this.contentEl.empty();
        this.contentEl.createEl('h3', { text: title });
        this.contentEl.createEl('p', { text: message });
        const buttons = this.contentEl.createDiv({ cls: 'ns-create-buttons' });
        const cancel = buttons.createEl('button', { text: 'Отмена' });
        cancel.onclick = () => this.close();
        const ok = buttons.createEl('button', { cls: 'mod-warning', text: cta });
        ok.onclick = () => {
          decided = true;
          resolve(true);
          this.close();
        };
        window.setTimeout(() => cancel.focus(), 0);
      }

      onClose(): void {
        this.contentEl.empty();
        if (!decided) resolve(false);
      }
    })(app);
    modal.open();
  });
}
