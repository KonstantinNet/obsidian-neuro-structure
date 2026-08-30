/**
 * Правка «мягких» свойств узла: иконка, описание, форма документа.
 *
 * Их объединяет одно: восстановить их из файловой системы нельзя, поэтому
 * они хранятся по-настоящему — во frontmatter заметки либо в sidecar-карте,
 * если файла под frontmatter нет (канвас, папка-хранилище).
 */
import type { HNode } from '../model/types';
import type { MetaPatch } from '../model/meta-registry';
import type { DocFormName } from '../model/forms';
import { normalizePath } from '../util/paths';
import { ulid } from '../util/ulid';
import { isPathUid } from '../model/index-store';
import { nextOrder } from './reorder';
import { getFile, type OpsContext } from './context';

/** В настройках Obsidian id иконки иногда приходит с префиксом `lucide-`. */
export function normalizeIconId(icon: string): string {
  return icon.trim().replace(/^lucide-/, '');
}

/*
 * Нормализация «мягких» полей — одна на все три адресата патча (узел, папка,
 * обычный файл): раньше она была продублирована с расхождениями, и файл,
 * например, не чистил префикс `lucide-` у иконки.
 */
function normIcon(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return normalizeIconId(value) || null;
}

function normText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value?.trim() ? value.trim() : null;
}

type Patch = {
  icon?: string | null;
  description?: string | null;
  form?: DocFormName | null;
  label?: string | null;
  /** Цвет названия и иконки — отдельная ось от метки. */
  titleColor?: string | null;
  /** Точка сохраняет свой цвет вопреки цвету названия. */
  labelOwn?: boolean | null;
  sort?: string | null;
};

const FRONTMATTER_KEYS = {
  icon: 'ns-icon',
  description: 'ns-description',
  form: 'ns-form',
  label: 'ns-label',
  titleColor: 'ns-title-color',
  labelOwn: 'ns-label-own',
} as const;

/**
 * Применяет патч к узлу. `null` в поле означает «убрать», `undefined` — «не трогать».
 * Пустые значения не оставляют в файле мусорных ключей.
 */
export async function patchNode(ctx: OpsContext, node: HNode, patch: Patch): Promise<void> {
  const normalized: Patch = {
    ...patch,
    icon: normIcon(patch.icon),
    description: normText(patch.description),
    // `false` во frontmatter не пишем: отсутствие ключа и есть «выключено».
    labelOwn: patch.labelOwn === undefined ? undefined : patch.labelOwn ? true : null,
  };

  if (node.kind === 'canvas') {
    // У канваса нет frontmatter — «мягкие» свойства уходят в реестр.
    ctx.meta.patch(node.path, { uid: ctx.meta.get(node.path)?.uid ?? node.uid, ...sidecarPatch(normalized) });
    await ctx.persist();
  } else {
    const file = getFile(ctx.app, node.path);
    await ctx.lock.withSuppressed(async () => {
      await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        for (const key of ['icon', 'description', 'form', 'label', 'titleColor', 'labelOwn'] as const) {
          const value = normalized[key];
          if (value === undefined) continue;
          if (value === null) delete fm[FRONTMATTER_KEYS[key]];
          else fm[FRONTMATTER_KEYS[key]] = value;
        }
      });
    });
  }

  ctx.index.touch(node.path);
}

/**
 * Патч для реестра. Форма документа сюда не попадает намеренно: `form` описывает
 * содержимое markdown-заметки, а у канваса и папки её нет.
 */
function sidecarPatch(patch: Patch): MetaPatch {
  const out: MetaPatch = {};
  for (const key of ['icon', 'description', 'label', 'titleColor', 'sort'] as const) {
    if (patch[key] !== undefined) out[key] = patch[key];
  }
  // В реестре булево не храним: там только строки и числа.
  if (patch.labelOwn !== undefined) out.labelOwn = patch.labelOwn ? 'true' : null;
  return out;
}

/** Иконка и описание папки-хранилища: у неё нет файла под frontmatter. */
export async function patchFolder(
  ctx: OpsContext,
  folderPath: string,
  patch: {
    icon?: string | null;
    description?: string | null;
    label?: string | null;
    titleColor?: string | null;
    labelOwn?: boolean | null;
    sort?: string | null;
  },
): Promise<void> {
  const path = normalizePath(folderPath);
  ctx.meta.patch(path, {
    icon: normIcon(patch.icon),
    description: normText(patch.description),
    label: patch.label === undefined ? undefined : (patch.label ?? null),
    titleColor: patch.titleColor === undefined ? undefined : (patch.titleColor ?? null),
    labelOwn: patch.labelOwn === undefined ? undefined : patch.labelOwn ? 'true' : null,
    sort: patch.sort === undefined ? undefined : (patch.sort ?? null),
  });
  await ctx.persist();
  ctx.index.touch(path);
}

/**
 * Метка обычного файла. Хранится рядом, а не внутри: свободный режим обещает
 * файлы без единого `ns-*`, и метка не повод это обещание нарушать.
 */
export async function patchFile(
  ctx: OpsContext,
  filePath: string,
  patch: {
    label?: string | null;
    icon?: string | null;
    description?: string | null;
    titleColor?: string | null;
    labelOwn?: boolean | null;
  },
): Promise<void> {
  const path = normalizePath(filePath);
  /*
   * Всё уходит в реестр, а не во frontmatter: свободный файл обязан остаться
   * чистым, без единого `ns-*` — это и есть «свободный режим».
   */
  ctx.meta.patch(path, {
    label: patch.label === undefined ? undefined : (patch.label ?? null),
    icon: normIcon(patch.icon),
    description: normText(patch.description),
    titleColor: patch.titleColor === undefined ? undefined : (patch.titleColor ?? null),
    labelOwn: patch.labelOwn === undefined ? undefined : patch.labelOwn ? 'true' : null,
  });
  await ctx.persist();
  ctx.index.touch(path);
}

/** Совместимость с прежним вызовом: иконка узла — частный случай патча. */
export async function setNodeIcon(ctx: OpsContext, node: HNode, icon: string | null): Promise<void> {
  await patchNode(ctx, node, { icon });
}

/**
 * Достраивает служебные поля файлу, который только что стал узлом —
 * например, когда его перетащили в папку узла.
 *
 * Без этого он остался бы полуузлом: с временным uid из пути, без порядка
 * и без зеркала родителя. Внешне он узел, а внутренние ссылки на него
 * поставить не на что.
 */
export async function adoptNode(ctx: OpsContext, path: string): Promise<void> {
  const node = ctx.index.byFilePath(normalizePath(path));
  if (!node) return;

  const schema = ctx.index.schemaFor(node.spacePath);
  const siblings = node.parentUid ? ctx.index.children(node.parentUid) : ctx.index.roots();
  const order = nextOrder(siblings.filter((s) => s.uid !== node.uid));
  const uid = isPathUid(node.uid) ? ulid() : node.uid;

  if (node.kind === 'canvas') {
    ctx.meta.patch(node.path, { uid, order });
    await ctx.persist();
  } else {
    const file = getFile(ctx.app, node.path);
    await ctx.lock.withSuppressed(async () => {
      await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        fm['ns-uid'] = uid;
        fm['ns-type'] = schema.typeNameAt(node.depth);
        fm['ns-order'] = order;
        if (node.parentUid) fm['ns-parent'] = node.parentUid;
        else delete fm['ns-parent'];
      });
    });
  }

  ctx.index.hintUid(node.path, uid);
  ctx.index.touch(node.path);
}
