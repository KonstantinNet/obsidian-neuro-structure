/**
 * §8 — страховочная сеть постфактум.
 *
 * §8.4: Quick switcher, глобальный поиск, нативный проводник, сторонние плагины
 * и Obsidian Sync меняют структуру в обход нашего UI. Obsidian не даёт pre-commit
 * хуков на файловые операции, поэтому guard ловит нарушение уже после факта.
 */
import { Notice, TFolder, type TAbstractFile } from 'obsidian';
import type { HierarchyIndex } from '../model/index-store';
import type { OpsContext } from '../ops/context';
import { revertMove } from '../ops/move';
import { basename, dirname, extname, joinPath, normalizePath } from '../util/paths';
import { renameRaw } from '../util/adapter-io';
import type { GuardVerdict } from './verdict';
import { describe, journalLine } from './verdict';
import type { Violation } from '../model/types';

export interface GuardHooks {
  /** Строгий режим — показать модалку выбора. Возвращает решение пользователя. */
  askUser(verdict: GuardVerdict): Promise<'fix' | 'except' | 'revert' | 'ignore'>;
  /** Отметить узел исключением (§12). */
  addException(uid: string): Promise<void>;
  /** Перерисовать дерево. */
  requestRender(): void;
  /** Дописать строку в `.neuro/journal/` (§16.3). */
  journal(line: string): Promise<void>;
}

export class VaultGuard {
  constructor(
    private ctx: OpsContext,
    private index: HierarchyIndex,
    private hooks: GuardHooks,
  ) {}

  /** Событие `rename` — самое опасное: им реализуется и перемещение, и переименование. */
  async onMoved(file: TAbstractFile, oldPath: string): Promise<void> {
    this.index.touch(oldPath);
    this.index.touch(file.path);

    /*
     * Строгость — по НОВОМУ пути. Вынос файла из пространства наружу — легальный
     * способ вывести его из-под схемы: пространство от потери узла не ломается,
     * а возвращать файл, который человек сознательно забрал, guard не вправе.
     */
    const mode = this.index.modeFor(file.path);
    if (mode === 'off') {
      this.hooks.requestRender();
      return;
    }

    const verdicts = this.inspect(file.path);
    if (verdicts.length === 0) {
      this.hooks.requestRender();
      return;
    }
    for (const verdict of verdicts) {
      const outcome = await this.react(verdict, mode, oldPath, file instanceof TFolder);
      // Откат вернул всё как было — остальные вердикты этого события устарели,
      // вторая модалка про уже несуществующее состояние только путала бы.
      if (outcome === 'reverted') break;
    }
    this.hooks.requestRender();
  }

  async onCreated(file: TAbstractFile): Promise<void> {
    this.index.touch(file.path);
    const mode = this.index.modeFor(file.path);
    if (mode !== 'off') {
      for (const verdict of this.inspect(file.path)) {
        await this.react(verdict, mode, null, file instanceof TFolder);
      }
    }
    this.hooks.requestRender();
  }

  async onDeleted(file: TAbstractFile): Promise<void> {
    this.index.touch(dirname(file.path));
    // По префиксу, а не по точному пути: у удалённой папки в реестре остались бы
    // висеть записи всех вложенных путей — навсегда, их некому больше чистить.
    this.ctx.meta.removeSubtree(normalizePath(file.path));
    this.hooks.requestRender();
  }

  /**
   * Проверка положения пути. Возвращает вердикты с предложенным исправлением.
   * Ничего не меняет.
   */
  inspect(path: string): GuardVerdict[] {
    const p = normalizePath(path);
    const out: GuardVerdict[] = [];

    /*
     * Для папки узел ищем через `containerFile`, а не по собранному имени:
     * при соглашении «файл по папке» (умолчание) контейнер называется не
     * `_index.md`, и жёсткое имя оставляло перенос папки-узла вовсе без проверок.
     */
    const container = this.index.containerFile(p);
    const node = this.index.byFilePath(p) ?? (container ? this.index.byFilePath(container) : null);
    if (node) {
      for (const v of node.violations) {
        out.push({ violation: v, fix: this.fixFor(v), path: v.path ?? node.path });
      }
      return out;
    }

    // Файл в управляемом пространстве, но узлом не стал — почему?
    const space = this.index.spaceFor(p);
    if (!space || space.mode === 'off') return out;

    const ext = extname(p).toLowerCase();
    const isNodeFile = ext === '.md' || ext === '.canvas';
    if (!isNodeFile) return out;

    // §4.3, свойство 2: содержимое папки-хранилища не подчиняется ничему.
    // Любые файлы, любая вложенность, любые .md и .canvas внутри — включая
    // `_index.md`, который по ADR-9 там просто файл с необычным именем.
    // Проверка идёт ПЕРВОЙ: иначе положенный в vault кодовый проект со своими
    // `_index.md` завалит пользователя модалками на ровном месте.
    if (this.nearestStorage(p) !== null) return out;

    if (basename(p) === this.ctx.settings.indexFileName) {
      // Остаётся единственный настоящий случай ORPHAN_INDEX: файл-узел лежит
      // прямо в папке пространства, где родителя у него быть не может (§4.1).
      if (dirname(p) === normalizePath(space.path)) {
        out.push({
          violation: {
            code: 'ORPHAN_INDEX',
            message: 'Файл-узел лежит в корне пространства, где родителя у него быть не может',
            path: p,
          },
          fix: { type: 'none' },
          path: p,
        });
      }
    }

    return out;
  }

  /** Ближайшая папка-хранилище вверх по пути. */
  private nearestStorage(path: string): string | null {
    let dir = dirname(normalizePath(path));
    let guard = 0;
    while (dir !== '' && guard++ < 100) {
      if (this.index.storageAt(dir)) return dir;
      dir = dirname(dir);
    }
    return null;
  }

  private fixFor(v: Violation): GuardVerdict['fix'] {
    switch (v.code) {
      case 'PARENT_MISMATCH':
        return { type: 'sync-frontmatter' };
      case 'CONTAINER_WITHOUT_INDEX':
        return { type: 'create-index' };
      case 'MOVE_INTO_DESCENDANT':
      case 'SELF_PARENT':
        return { type: 'move-to-attic' };
      default:
        return { type: 'none' };
    }
  }

  /** §8.3 — реакция по режиму строгости. `'reverted'` — состояние возвращено. */
  private async react(
    verdict: GuardVerdict,
    mode: 'soft' | 'strict' | 'hard' | 'off',
    oldPath: string | null,
    movedFolder: boolean,
  ): Promise<'reverted' | 'done'> {
    const text = describe(verdict.violation);

    if (mode === 'soft') {
      new Notice(`Neuro Structure — ${text}`, 6000);
      await this.hooks.journal(journalLine('detect', verdict, 'soft: только уведомление'));
      return 'done';
    }

    if (mode === 'hard') {
      if (oldPath && (await this.tryRevert(verdict, oldPath, movedFolder))) return 'reverted';
      new Notice(`Neuro Structure — ${text}`, 6000);
      await this.hooks.journal(journalLine('detect', verdict, 'hard: откат невозможен'));
      return 'done';
    }

    // strict — спрашиваем.
    const answer = await this.hooks.askUser(verdict);
    if (answer === 'revert') {
      // Нарушение пришло от создания — прежнего пути нет и откатывать нечего.
      // Журналим честно, а не как «пользователь оставил как есть».
      if (!oldPath) {
        new Notice('Откат невозможен: объект только что создан', 6000);
        await this.hooks.journal(journalLine('detect', verdict, 'откат невозможен: нет прежнего пути'));
        return 'done';
      }
      if (await this.tryRevert(verdict, oldPath, movedFolder)) return 'reverted';
      new Notice('Откат невозможен: прежний путь занят', 6000);
      return 'done';
    }
    if (answer === 'fix') {
      await this.applyFix(verdict);
      return 'done';
    }
    if (answer === 'except') {
      const node = this.index.byFilePath(verdict.path);
      if (node) await this.hooks.addException(node.uid);
      await this.hooks.journal(journalLine('except', verdict, 'помечено исключением'));
      return 'done';
    }
    await this.hooks.journal(journalLine('ignore', verdict, 'пользователь оставил как есть'));
    return 'done';
  }

  private async tryRevert(verdict: GuardVerdict, oldPath: string, movedFolder: boolean): Promise<boolean> {
    try {
      const node = this.index.byFilePath(normalizePath(verdict.path));
      /*
       * Ветку выбираем по тому, ЧТО переименовывалось (тип объекта из события),
       * а не по текущему состоянию узла: переименование файла могло само
       * сделать папку контейнером, и откат «как папки» пытался бы переименовать
       * папку в путь внутри неё самой.
       */
      if (movedFolder && node?.folderPath) {
        /*
         * Узел-контейнер: событие rename принесло старый путь ПАПКИ, а вердикт —
         * путь файла-узла внутри неё. Откатывается папка, и только через
         * `renameFolderNode` («сперва файл, потом папка»): прямой renameFile
         * файла в путь папки оставил бы папку без контейнера, а файл — без
         * расширения.
         */
        if (this.ctx.app.vault.getAbstractFileByPath(normalizePath(oldPath))) return false;
        const { renameFolderNode } = await import('../ops/container-name');
        await renameFolderNode(this.ctx, node.folderPath, oldPath);
      } else {
        await revertMove(this.ctx, verdict.path, oldPath);
      }
      new Notice(`Neuro Structure вернул файл на прежнее место:\n${oldPath}`, 6000);
      await this.hooks.journal(journalLine('revert', verdict, `возвращено в ${oldPath}`));
      return true;
    } catch (err) {
      console.warn('[neuro-structure] откат не удался', err);
      return false;
    }
  }

  /** Автофиксы. Ни один из них не удаляет пользовательский контент (§8.3). */
  private async applyFix(verdict: GuardVerdict): Promise<void> {
    switch (verdict.fix.type) {
      case 'sync-frontmatter': {
        const node = this.index.byFilePath(verdict.path);
        if (!node) return;
        const { syncMirror } = await import('../ops/move');
        await syncMirror(this.ctx, node.path, node.parentUid, node.order);
        new Notice('Зеркало frontmatter приведено в соответствие с путём', 4000);
        await this.hooks.journal(journalLine('fix', verdict, 'frontmatter синхронизирован'));
        return;
      }
      case 'create-index': {
        const { convertFolderToNode } = await import('../ops/promote');
        const { noteBody } = await import('../ops/create');
        const folder = verdict.path;
        await convertFolderToNode(
          this.ctx,
          folder,
          ({ typeName, title, uid }) => noteBody({ uid, type: typeName, order: 10, parentUid: null, title }),
          // Это ремонт: недостающие звенья цепочки достраиваем без вопросов.
          { includeAncestors: true },
        );
        new Notice('Папка превращена в узел', 4000);
        await this.hooks.journal(journalLine('fix', verdict, 'создан _index.md'));
        return;
      }
      case 'move-to-attic': {
        await this.moveToAttic(verdict);
        return;
      }
      default:
        new Notice('Автоматического исправления для этого нарушения нет', 4000);
    }
  }

  /**
   * §8.3 / §16.3 — конфликты уезжают в чердак Нейромозга, своей свалки не заводим.
   * `.neuro/` — папка с точки, vault её не индексирует, поэтому перенос идёт
   * через adapter. Ссылки при этом не чинятся — и это правильно: файл сознательно
   * выводится из иерархии, а не переезжает внутри неё.
   */
  private async moveToAttic(verdict: GuardVerdict): Promise<void> {
    const source = normalizePath(verdict.path);
    const target = this.ctx.app.vault.getAbstractFileByPath(source);
    if (!target) return;
    const adapter = this.ctx.app.vault.adapter;
    const atticDir = '.neuro/attic/conflicts';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = joinPath(atticDir, `${stamp} ${basename(source)}`);
    await this.ctx.lock.withSuppressed(() => renameRaw(adapter, source, dest));
    new Notice(`Перенесено в ${atticDir}`, 6000);
    await this.hooks.journal(journalLine('attic', verdict, dest));
  }
}
