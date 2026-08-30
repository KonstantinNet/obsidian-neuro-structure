/**
 * Демонстрационные данные: одно дерево, в котором встречается всё, что плагин
 * умеет показывать.
 *
 * Нужны, чтобы проверять дерево руками, не выдумывая каждый раз файлы: уровни,
 * оба формата, все пять типов документа, все восемь меток, свободный режим,
 * подсветка кода, скрытые файлы, теги, свой порядок у отдельного уровня.
 *
 * Всё создаётся штатными операциями, а не записью в vault напрямую: демо заодно
 * прогоняет тот же путь, которым идёт человек.
 */
import { LABEL_COLORS } from '../model/labels';
import { DOC_FORMS, type DocFormName } from '../model/forms';
import type { HNode } from '../model/types';
import { joinPath, normalizePath } from '../util/paths';
import { createChild, createPlainFile, createRoot, createStorageFolder } from './create';
import { patchFile, patchFolder } from './meta';
import { trashItems } from './trash';
import { getFile, type OpsContext } from './context';

/** Имя корня демо. По нему же оно и удаляется — целиком и без остатка. */
export const DEMO_ROOT = 'Демо';

export interface DemoReport {
  root: string;
  nodes: number;
  folders: number;
  files: number;
}

/**
 * Файлы кода — по одному на язык, который стоит проверить глазами.
 * C# здесь обязателен: с него начался просмотр исходников.
 */
const CODE_SAMPLES: { name: string; body: string }[] = [
  {
    name: 'Program.cs',
    body: [
      'namespace Демо;',
      '',
      '/// <summary>Точка входа — проверяем подсветку C#.</summary>',
      'public static class Program',
      '{',
      '    public static void Main(string[] args)',
      '    {',
      '        var items = new List<string> { "книга", "глава", "тема" };',
      '        foreach (var item in items) Console.WriteLine($"уровень: {item}");',
      '    }',
      '}',
    ].join('\n'),
  },
  {
    name: 'index.ts',
    body: [
      "export interface Узел {",
      '  uid: string;',
      '  title: string;',
      '  children: Узел[];',
      '}',
      '',
      'export const глубина = (node: Узел): number =>',
      '  1 + Math.max(0, ...node.children.map(глубина));',
    ].join('\n'),
  },
  {
    name: 'разбор.py',
    body: [
      'from pathlib import Path',
      '',
      '',
      'def обойти(корень: Path) -> list[Path]:',
      '    """Возвращает все markdown-файлы по порядку."""',
      '    return sorted(p for p in корень.rglob("*.md") if p.is_file())',
    ].join('\n'),
  },
  {
    name: 'запрос.sql',
    body: [
      '-- Темы, у которых нет ни одного ребёнка',
      'SELECT n.uid, n.title',
      '  FROM nodes n',
      '  LEFT JOIN nodes c ON c.parent_uid = n.uid',
      ' WHERE c.uid IS NULL',
      ' ORDER BY n.order;',
    ].join('\n'),
  },
  {
    name: 'конфиг.yaml',
    body: ['spaces:', '  - path: "Знания"', '    zone: sync', '    structure:', '      mode: strict'].join('\n'),
  },
  {
    name: 'ответ.json',
    body: JSON.stringify({ ok: true, узлов: 3, форматы: ['md', 'canvas'] }, null, 2),
  },
];

/** Крошечная картинка: проверяет, что медиа не перехватывается (RESERVED_EXTENSIONS). */
const SVG_SAMPLE = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">',
  '  <rect width="120" height="60" rx="8" fill="#7c6cf6"/>',
  '  <text x="60" y="36" font-size="16" text-anchor="middle" fill="white">демо</text>',
  '</svg>',
].join('\n');

/**
 * Собирает демо-дерево в указанном пространстве.
 *
 * Если корень уже есть — операция отказывается: молча дописывать второй набор
 * в существующее дерево значит превратить проверку в кашу.
 */
export async function seedDemo(ctx: OpsContext, spacePath: string): Promise<DemoReport> {
  const report: DemoReport = { root: '', nodes: 0, folders: 0, files: 0 };

  const root = await createRoot(ctx, spacePath, {
    kind: 'note',
    title: DEMO_ROOT,
    form: 'reference',
    icon: 'flask-conical',
    description: 'Витрина возможностей: удаляется одной командой',
  });
  // Путь — фактический, из созданного узла: с числовым префиксом папка
  // называется «10 Демо», и собранный руками путь врал бы.
  const rootPath = root.folderPath ?? root.path;
  report.root = rootPath;
  report.nodes += 1;
  await addTags(ctx, root, ['демо', 'витрина']);

  // ── уровни: книга → глава → тема → тема (рекурсивный хвост схемы) ──
  const book = await child(ctx, root, {
    title: 'Книга с главами',
    form: 'note',
    icon: 'book',
    description: 'Три уровня вглубь плюс рекурсивный хвост',
    label: 'blue',
  });
  report.nodes += 1;

  const chapter = await child(ctx, book, { title: 'Глава первая', form: 'note', description: 'У главы есть свои темы' });
  report.nodes += 1;
  const topic = await child(ctx, chapter, { title: 'Тема', form: 'note' });
  report.nodes += 1;
  await child(ctx, topic, { title: 'Подтема', form: 'note', description: 'Схема разрешает темам вкладываться без предела' });
  report.nodes += 1;
  await child(ctx, chapter, {
    title: 'Очень длинное название главы, которое обязано аккуратно обрезаться в узкой панели',
    form: 'note',
  });
  report.nodes += 1;

  // ── все пять типов документа ──
  const forms = await child(ctx, root, {
    title: 'Типы документов',
    form: 'reference',
    icon: 'layout-list',
    description: 'Пустой, заметка, чек-лист, справка, журнал',
  });
  report.nodes += 1;
  for (const form of DOC_FORMS) {
    await child(ctx, forms, { title: form.label, form: form.name });
    report.nodes += 1;
  }

  // ── все восемь меток ──
  const labels = await child(ctx, root, {
    title: 'Метки',
    form: 'reference',
    icon: 'palette',
    description: 'Восемь цветов темы; показ настраивается точкой или цветом названия',
  });
  report.nodes += 1;
  for (const color of LABEL_COLORS) {
    await child(ctx, labels, { title: color.title, form: 'note', label: color.name });
    report.nodes += 1;
  }

  // ── канвас как узел ──
  await child(ctx, root, {
    kind: 'canvas',
    title: 'Карта связей',
    icon: 'layout-dashboard',
    description: 'Канвас — узел без детей: контейнером быть не может (§7.1)',
    label: 'purple',
  });
  report.nodes += 1;

  // ── свободный режим: обычная папка, схема внутрь не смотрит ──
  // Путь берём возвращённый: имя могло разойтись с задуманным из-за занятости.
  const free = await createStorageFolder(ctx, root.folderPath ?? rootPath, 'Свободная папка', {
    icon: 'folder-open',
    description: 'Обычная папка: файлы внутри без единого ns-*',
    label: 'yellow',
  });
  report.folders += 1;

  const plain = await createPlainFile(ctx, free, { kind: 'note', title: 'Обычная заметка', form: 'plain' });
  await patchFile(ctx, plain, {
    icon: 'sticky-note',
    description: 'Иконка и описание лежат в реестре, файл остаётся чистым',
    label: 'green',
  });
  report.files += 1;

  await createPlainFile(ctx, free, { kind: 'note', title: 'Ещё одна заметка', form: 'plain' });
  report.files += 1;

  // ── подсветка кода ──
  const code = await createStorageFolder(ctx, free, 'Код', {
    icon: 'file-code',
    description: 'Только чтение, 22 грамматики',
  });
  report.folders += 1;
  for (const sample of CODE_SAMPLES) {
    await writeRawFile(ctx, joinPath(code, sample.name), sample.body);
    report.files += 1;
  }
  await writeRawFile(ctx, joinPath(free, 'значок.svg'), SVG_SAMPLE);
  report.files += 1;

  /*
   * Файл с точки. Obsidian такие в vault не загружает вовсе, поэтому он виден
   * только по кнопке-глазу — ради этого он здесь и лежит.
   */
  await writeRawFile(ctx, joinPath(free, '.скрытая заметка.md'), 'Видно только когда включён показ скрытых файлов.\n');
  report.files += 1;

  /*
   * Свой порядок ровно у одного уровня: демонстрирует, что сортировка не
   * наследуется вниз — внутри «Кода» порядок останется общим.
   */
  await patchFolder(ctx, free, { sort: 'name-asc' });

  return report;
}

/**
 * Корни демо в пространстве.
 *
 * Ищем через индекс, а не по пути: при `numberPrefix` папка называется
 * «10 Демо», и проверка по имени молча пропускала бы повторное создание.
 */
export function demoRoots(ctx: OpsContext, spacePath: string): HNode[] {
  const space = normalizePath(spacePath);
  return ctx.index
    .roots()
    .filter((n) => n.title === DEMO_ROOT && (n.spacePath === space || n.path.startsWith(`${space}/`)));
}

/** Есть ли уже демо в этом пространстве. */
export function demoExists(ctx: OpsContext, spacePath: string): boolean {
  return demoRoots(ctx, spacePath).length > 0;
}

/**
 * Убирает демо целиком: и файлы, и записи реестра.
 *
 * В корзину, а не мимо неё: правило «guard никогда не удаляет пользовательский
 * контент» (§8.3) распространяется и на нас — вдруг человек что-то дописал внутрь.
 */
export async function removeDemo(ctx: OpsContext, spacePath: string): Promise<number> {
  // Убираем все найденные корни, а не первый: пока защита от повтора была
  // сломана, их могло накопиться несколько.
  const roots = demoRoots(ctx, spacePath);
  let removed = 0;

  for (const root of roots) {
    const rootPath = normalizePath(root.folderPath ?? root.path);
    const folder = ctx.app.vault.getAbstractFileByPath(rootPath);
    if (!folder) continue;

    // В нашу корзину, как и всё остальное удаление: из `.neuro/attic/trash`
    // можно вернуть, из системной — нет.
    await trashItems(ctx, [folder]);

    ctx.meta.removeSubtree(rootPath);
    removed += 1;
  }

  if (removed > 0) {
    await ctx.persist();
    ctx.index.rebuild();
  }
  return removed;
}

// ───────────────────────────── вспомогательное ─────────────────────────────

async function child(
  ctx: OpsContext,
  parent: HNode,
  spec: { kind?: 'note' | 'canvas'; title: string; form?: DocFormName; icon?: string; description?: string; label?: string },
): Promise<HNode> {
  return createChild(ctx, parent, {
    kind: spec.kind ?? 'note',
    title: spec.title,
    form: spec.form,
    icon: spec.icon,
    description: spec.description,
    label: spec.label,
  });
}

/** Теги нужны, чтобы было что показать в панели фильтров. */
async function addTags(ctx: OpsContext, node: HNode, tags: string[]): Promise<void> {
  const file = getFile(ctx.app, node.path);
  await ctx.lock.withSuppressed(async () => {
    await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm.tags = tags;
    });
  });
}

/** Файлы, которые операции создавать не умеют: код, картинки, скрытое. */
async function writeRawFile(ctx: OpsContext, path: string, body: string): Promise<void> {
  const target = normalizePath(path);
  await ctx.lock.withSuppressed(async () => {
    if (ctx.app.vault.getAbstractFileByPath(target)) return;
    // Точка в начале имени — файл невидим для vault, но adapter его создаёт.
    if (target.split('/').pop()?.startsWith('.')) await ctx.app.vault.adapter.write(target, body);
    else await ctx.app.vault.create(target, body);
  });
}
