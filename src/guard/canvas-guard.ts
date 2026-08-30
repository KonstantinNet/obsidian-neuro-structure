/**
 * §9 — canvas guard.
 *
 * Tier 1 (файловая валидация) — основа, работает всегда и не может сломаться
 * на апдейте Obsidian. Tier 2 (live-патч) — опциональный ускоритель за флагом,
 * с обязательным feature-detect. Tier 2 никогда не является единственной защитой.
 */
import { Notice, TFile, debounce, type WorkspaceLeaf } from 'obsidian';
import { around } from 'monkey-around';
import { filterCanvas } from '../model/canvas';
import type { HierarchyIndex } from '../model/index-store';
import type { MutationLock } from '../guard/mutation-lock';
import type { App, Plugin } from 'obsidian';
import { normalizePath } from '../util/paths';

export interface CanvasGuardHooks {
  journal(line: string): Promise<void>;
  mode(): 'off' | 'file' | 'live';
  /** Строгость пространства, в котором лежит канвас. */
  spaceMode(path: string): 'off' | 'soft' | 'strict' | 'hard';
}

export class CanvasGuard {
  private patched = false;
  private unpatch: (() => void) | null = null;
  private readonly check: (file: TFile) => void;

  constructor(
    private plugin: Plugin,
    private app: App,
    private index: HierarchyIndex,
    private lock: MutationLock,
    private hooks: CanvasGuardHooks,
  ) {
    // Дебаунс 500 мс: canvas пишется на каждый чих, валидировать каждый раз незачем.
    this.check = debounce((file: TFile) => void this.validateCanvas(file), 500, true);
  }

  onModified(file: TFile): void {
    if (this.hooks.mode() === 'off') return;
    if (file.extension !== 'canvas') return;
    if (this.hooks.spaceMode(file.path) === 'off') return;
    this.check(file);
  }

  /** §9.2 — tier 1. */
  async validateCanvas(file: TFile): Promise<void> {
    if (this.hooks.mode() === 'off') return;

    let removed: string[] = [];
    let malformed = false;

    await this.lock.withSuppressed(() =>
      // vault.process — атомарный read-modify-write, защищает от потери правок
      // при одновременной записи.
      this.app.vault.process(file, (raw) => {
        const result = filterCanvas(raw, file.path, (candidate, self) =>
          this.index.isAncestorOfPath(candidate, self),
        );
        removed = result.removed;
        malformed = result.malformed;
        return result.text;
      }),
    );

    if (malformed) return; // битый JSON не трогаем никогда
    if (removed.length === 0) return;

    new Notice(`Нарушение иерархии — убрано из канваса:\n${removed.join('\n')}`, 6000);
    await this.hooks.journal(
      `${new Date().toISOString()}\tneuro-structure\tcanvas-fix\t${file.path}\t${removed.join(', ')}`,
    );
    await this.reloadOpenCanvas(file);
  }

  /**
   * §9.2, критическая каверза: у открытого канваса своя копия данных в памяти,
   * и следующее действие пользователя перезапишет файл нашей правкой наружу.
   */
  private async reloadOpenCanvas(file: TFile): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
      const view = leaf.view as unknown as {
        file?: { path: string };
        setViewData?: (data: string, clear: boolean) => void | Promise<void>;
      };
      if (view?.file?.path !== file.path) continue;
      try {
        // недокументированно; при отсутствии просто просим перезайти
        await view.setViewData?.(await this.app.vault.read(file), true);
      } catch {
        new Notice('Переоткройте канвас, чтобы увидеть исправление', 6000);
      }
    }
  }

  /**
   * §9.3 — tier 2. Ставится лениво, при первом открытии канваса:
   * до этого прототипа просто не существует.
   */
  tryPatch(): boolean {
    if (this.patched) return true;
    if (this.hooks.mode() !== 'live') return false;

    const leaf: WorkspaceLeaf | undefined = this.app.workspace.getLeavesOfType('canvas')[0];
    const canvas = (leaf?.view as unknown as { canvas?: Record<string, unknown> } | undefined)?.canvas;
    if (!canvas || typeof canvas['createFileNode'] !== 'function') return false; // feature detection

    const guard = this;
    this.unpatch = around(Object.getPrototypeOf(canvas) as Record<string, unknown>, {
      createFileNode(old: unknown) {
        const original = old as (this: unknown, opts: unknown) => unknown;
        return function (this: { view?: { file?: { path: string } } }, opts: unknown) {
          const target = (opts as { file?: { path?: string } } | undefined)?.file?.path;
          const self = this?.view?.file?.path;
          if (target && self && guard.index.isSelfOrAncestorPath(target, self)) {
            new Notice('Нельзя вложить канвас в самого себя или в родителя');
            return null;
          }
          return original.call(this, opts);
        };
      },
    });
    // `around` возвращает функцию отмены — Obsidian вызовет её на выгрузке плагина.
    // Без этого патч переживёт отключение плагина.
    this.plugin.register(() => this.releasePatch());
    this.patched = true;
    return true;
  }

  private releasePatch(): void {
    this.unpatch?.();
    this.unpatch = null;
    this.patched = false;
  }

  /** Снять/переставить патч после смены настройки. */
  refresh(): void {
    if (this.hooks.mode() !== 'live') this.releasePatch();
    else this.tryPatch();
  }

  /** Разовая проверка всех канвасов управляемых пространств — команда «Проверить канвасы». */
  async validateAll(): Promise<number> {
    let fixed = 0;
    const files = this.app.vault.getFiles().filter((f) => f.extension === 'canvas');
    for (const file of files) {
      if (this.hooks.spaceMode(normalizePath(file.path)) === 'off') continue;
      const before = await this.app.vault.read(file);
      await this.validateCanvas(file);
      const after = await this.app.vault.read(file);
      if (before !== after) fixed++;
    }
    return fixed;
  }
}
