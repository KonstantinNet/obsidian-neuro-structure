/**
 * Разбор markdown на дерево по заголовкам.
 *
 * Задача: вставили цельный документ — он должен лечь в иерархию так, как
 * написан. Есть разметка заголовками — получаем узлы; нет — один документ,
 * и это не ошибка, а нормальный исход.
 *
 * Модуль чистый: ни `obsidian`, ни файловой системы (§16.7).
 */

export interface ImportNode {
  title: string;
  /** Уровень заголовка в исходнике: 1 для `#`, 2 для `##`. */
  level: number;
  /** Текст до первого вложенного заголовка. */
  body: string;
  children: ImportNode[];
}

export interface ImportPlan {
  /** Заголовок всего документа, если он начинался с одного H1. */
  title: string | null;
  /** Текст, не попавший ни в один раздел (преамбула). */
  body: string;
  children: ImportNode[];
  /** Frontmatter исходника — в узлы не переносится, но показывается пользователю. */
  frontmatter: string | null;
}

export interface SplitOptions {
  /**
   * До какого уровня заголовков резать. Всё глубже остаётся текстом внутри узла.
   * 0 — не резать вовсе: один документ целиком.
   */
  maxLevel: number;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^(\s*)(```|~~~)/;

/**
 * Разбирает markdown. Заголовки внутри блоков кода игнорируются — иначе
 * комментарий вида `# TODO` в примере на bash порезал бы документ пополам.
 */
export function splitMarkdown(text: string, opts: SplitOptions = { maxLevel: 6 }): ImportPlan {
  const { frontmatter, rest } = stripFrontmatter(text);
  const lines = rest.split('\n');

  const plan: ImportPlan = { title: null, body: '', children: [], frontmatter };
  const preamble: string[] = [];
  // Стек открытых разделов: каждый следующий вкладывается в подходящий предыдущий.
  const stack: ImportNode[] = [];
  let fence: string | null = null;

  const pushLine = (line: string) => {
    if (stack.length === 0) preamble.push(line);
    else stack[stack.length - 1].body += (stack[stack.length - 1].body === '' ? '' : '\n') + line;
  };

  for (const line of lines) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[2];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      pushLine(line);
      continue;
    }
    if (fence !== null) {
      pushLine(line);
      continue;
    }

    const heading = HEADING.exec(line);
    if (!heading || opts.maxLevel < 1 || heading[1].length > opts.maxLevel) {
      pushLine(line);
      continue;
    }

    const level = heading[1].length;
    const node: ImportNode = { title: heading[2].trim() || 'Без названия', level, body: '', children: [] };

    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length === 0) plan.children.push(node);
    else stack[stack.length - 1].children.push(node);
    stack.push(node);
  }

  plan.body = trimBlank(preamble.join('\n'));
  for (const node of walk(plan.children)) node.body = trimBlank(node.body);

  // Документ вида «один H1, а под ним всё остальное»: H1 — это заголовок
  // самого документа, а не первый его раздел.
  if (plan.body === '' && plan.children.length === 1 && plan.children[0].level === 1) {
    const root = plan.children[0];
    plan.title = root.title;
    plan.body = root.body;
    plan.children = root.children;
  }

  return plan;
}

function* walk(nodes: ImportNode[]): Generator<ImportNode> {
  for (const node of nodes) {
    yield node;
    yield* walk(node.children);
  }
}

function trimBlank(text: string): string {
  return text.replace(/^\s*\n/, '').replace(/\s+$/, '');
}

export function stripFrontmatter(text: string): { frontmatter: string | null; rest: string } {
  if (!text.startsWith('---\n')) return { frontmatter: null, rest: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { frontmatter: null, rest: text };
  return {
    frontmatter: text.slice(4, end),
    rest: text.slice(end + 4).replace(/^\n/, ''),
  };
}

/** Сколько узлов создаст план — показывается в диалоге до нажатия «Импортировать». */
export function countNodes(plan: ImportPlan): number {
  let total = 1; // сам корневой документ
  for (const _ of walk(plan.children)) total++;
  return total;
}

/** Плоское превью дерева для диалога. */
export function previewLines(plan: ImportPlan, rootTitle: string): { depth: number; title: string; size: number }[] {
  const out = [{ depth: 0, title: plan.title ?? rootTitle, size: plan.body.length }];
  const push = (nodes: ImportNode[], depth: number) => {
    for (const node of nodes) {
      out.push({ depth, title: node.title, size: node.body.length });
      push(node.children, depth + 1);
    }
  };
  push(plan.children, 1);
  return out;
}

/**
 * Глубина, дальше которой резать нельзя, потому что схема кончится.
 * Возвращает максимальный уровень заголовка, который ещё поместится.
 */
export function levelBudget(availableDepth: number): number {
  return Math.max(0, availableDepth);
}
