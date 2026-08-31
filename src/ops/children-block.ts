/**
 * §10.5 — управляемый блок оглавления `%% ns:children %%` в файле-узле.
 *
 * Даёт нативную навигацию и корректный граф Obsidian, не требуя ручной
 * работы: иерархия выражена расположением файлов, а граф рисует только
 * настоящие ссылки. Включён по умолчанию.
 */
import type { TFile } from 'obsidian';
import type { HNode } from '../model/types';
import { removeChildrenBlock, upsertChildrenBlock } from '../model/frontmatter';
import { getFile, type OpsContext } from './context';

export async function regenerateChildrenBlock(ctx: OpsContext, node: HNode): Promise<void> {
  if (!node.folderPath) return; // блок живёт только в файле-узле контейнера
  if (!node.path.endsWith('.md')) return;

  const children = ctx.index.children(node.uid);
  const file: TFile = getFile(ctx.app, node.path);

  // `generateMarkdownLink` уважает настройки vault (wiki/markdown, относительные пути).
  const links = children.map((child) => {
    const target = ctx.app.vault.getFileByPath(child.path);
    if (!target) return `[[${child.title}]]`;
    return ctx.app.fileManager.generateMarkdownLink(target, node.path, undefined, child.title);
  });

  await ctx.lock.withSuppressed(async () => {
    // vault.process — атомарный read-modify-write (§9.2).
    await ctx.app.vault.process(file, (raw) =>
      ctx.settings.generateChildrenBlock ? upsertChildrenBlock(raw, links) : removeChildrenBlock(raw),
    );
  });
}

/** Перегенерация для узла и всех его предков — состав детей мог поменяться выше. */
export async function refreshChildrenBlocks(ctx: OpsContext, node: HNode): Promise<void> {
  const targets = [node, ...ctx.index.ancestors(node.uid)];
  for (const t of targets) {
    await regenerateChildrenBlock(ctx, t).catch((err) => {
      console.error('[neuro-structure] не удалось обновить оглавление', t.path, err);
    });
  }
}

/**
 * Перегенерация для узла и всего, что под ним. Нужна после операций, которые
 * создают сразу много узлов, — например импорта: без блоков граф Obsidian
 * не знает про вложенность вовсе, потому что она выражена не ссылками.
 */
export async function refreshSubtreeChildrenBlocks(ctx: OpsContext, root: HNode): Promise<void> {
  const walk = async (node: HNode): Promise<void> => {
    await regenerateChildrenBlock(ctx, node).catch((err) => {
      console.error('[neuro-structure] не удалось обновить оглавление', node.path, err);
    });
    for (const child of ctx.index.children(node.uid)) await walk(child);
  };
  await walk(root);
  // Родители выше тоже могли получить нового ребёнка.
  for (const ancestor of ctx.index.ancestors(root.uid)) {
    await regenerateChildrenBlock(ctx, ancestor).catch((err) => {
      console.error('[neuro-structure] не удалось обновить оглавление', ancestor.path, err);
    });
  }
}
