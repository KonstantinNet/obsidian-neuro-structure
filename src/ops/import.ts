/**
 * Импорт цельного markdown в иерархию.
 *
 * Разметка заголовками превращается во вложенность узлов. Там, где схема
 * уровней кончается, резать перестаём и оставшиеся разделы возвращаем в текст
 * узла обычными заголовками: потерять содержимое нельзя ни при каких условиях.
 */
import type { HNode } from '../model/types';
import { NsError } from '../model/types';
import type { ImportNode, ImportPlan } from '../model/import-md';
import { createChild, createRoot } from './create';
import type { Schema } from '../model/schema';
import type { OpsContext } from './context';
import { getFile } from './context';

export interface ImportRequest {
  plan: ImportPlan;
  /** Имя корневого узла, если в исходнике не было единственного H1. */
  rootTitle: string;
  /** Куда: узел-родитель либо корень пространства. */
  parent: HNode | null;
  spacePath: string;
}

export interface ImportResult {
  root: HNode;
  created: number;
  /** Разделы, которые не влезли в схему и остались текстом. */
  inlined: number;
}

export async function importMarkdown(ctx: OpsContext, req: ImportRequest): Promise<ImportResult> {
  const title = req.plan.title ?? req.rootTitle;
  if (title.trim() === '') throw new NsError('EMPTY_TITLE');

  const schema = ctx.index.schemaFor(req.parent ? req.parent.spacePath : req.spacePath);
  const root = req.parent
    ? await createChild(ctx, req.parent, { kind: 'note', title })
    : await createRoot(ctx, req.spacePath, { kind: 'note', title });

  const counters = { created: 1, inlined: 0 };
  await fill(ctx, root, req.plan.body, req.plan.children, schema, counters);
  return { root: ctx.index.get(root.uid) ?? root, created: counters.created, inlined: counters.inlined };
}

/** Разворачивает узел и его детей; при исчерпании схемы уходит в текст. */
async function fill(
  ctx: OpsContext,
  node: HNode,
  body: string,
  children: ImportNode[],
  schema: Schema,
  counters: { created: number; inlined: number },
): Promise<void> {
  const canSplit =
    children.length > 0 &&
    schema.allowedChildType(node.typeName) !== null &&
    schema.depthAllowed(node.depth + 1);

  if (!canSplit) {
    const tail = children.map((child) => flatten(child, 2)).join('\n\n');
    counters.inlined += children.reduce((n, c) => n + count(c), 0);
    await appendBody(ctx, node, [body, tail].filter((s) => s !== '').join('\n\n'));
    return;
  }

  await appendBody(ctx, node, body);
  for (const child of children) {
    // Родителя берём заново на каждом шаге: первый ребёнок делает его контейнером.
    const parent = ctx.index.get(node.uid) ?? node;
    const created = await createChild(ctx, parent, { kind: 'note', title: child.title });
    counters.created++;
    await fill(ctx, ctx.index.get(created.uid) ?? created, child.body, child.children, schema, counters);
  }
}

async function appendBody(ctx: OpsContext, node: HNode, body: string): Promise<void> {
  if (body.trim() === '') return;
  const file = getFile(ctx.app, node.path);
  await ctx.lock.withSuppressed(async () => {
    await ctx.app.vault.process(file, (raw) => `${raw.replace(/\s+$/, '')}\n\n${body}\n`);
  });
}

/** Раздел обратно в markdown — с заголовками, чтобы структура осталась видна. */
export function flatten(node: ImportNode, level: number): string {
  const heading = '#'.repeat(Math.min(6, level)) + ' ' + node.title;
  const parts = [heading, node.body, ...node.children.map((c) => flatten(c, level + 1))];
  return parts.filter((p) => p !== '').join('\n\n');
}

function count(node: ImportNode): number {
  return 1 + node.children.reduce((n, c) => n + count(c), 0);
}
