/**
 * §7.3 — создание узлов.
 */
import type { HNode, NodeKind, SidecarMeta } from '../model/types';
import { NsError } from '../model/types';
import { DEFAULT_FORM, formTemplate, type DocFormName } from '../model/forms';
import { EMPTY_CANVAS } from '../model/canvas';
import { frontmatterBlock } from '../model/frontmatter';
import { ulid } from '../util/ulid';
import { dirname, joinPath, normalizePath, pad, sanitizeFileName } from '../util/paths';
import { ensureFolder, indexPathOf, uniqueFolderPath, uniquePath, type OpsContext } from './context';
import { normalizeIconId, patchFolder } from './meta';
import { promote } from './promote';
import { nextOrder } from './reorder';

/**
 * Тело нового документа. Frontmatter — зеркало (§4.2), источник правды — путь;
 * исключение — `ns-icon`, `ns-form` и `ns-description`: их из пути не вывести.
 */
export function noteBody(fields: {
  uid: string;
  type: string;
  order: number;
  parentUid: string | null;
  title: string;
  /** Переопределение иконки по умолчанию; пусто ⇒ поле не пишется вовсе. */
  icon?: string | null;
  /** Форма документа; базовая заметка поля не получает — она и так по умолчанию. */
  form?: DocFormName;
  description?: string | null;
  label?: string | null;
  /** Цвет названия и иконки — отдельная ось от метки. */
  titleColor?: string | null;
  /** Точка сохраняет свой цвет вопреки цвету названия. */
  labelOwn?: boolean | null;
  now?: Date;
}): string {
  const form = fields.form ?? DEFAULT_FORM;
  return (
    frontmatterBlock({
      'ns-uid': fields.uid,
      'ns-type': fields.type,
      'ns-order': fields.order,
      'ns-parent': fields.parentUid ?? undefined,
      'ns-form': form === DEFAULT_FORM ? undefined : form,
      'ns-icon': fields.icon ? normalizeIconId(fields.icon) : undefined,
      'ns-description': fields.description?.trim() ? fields.description.trim() : undefined,
      'ns-label': fields.label ?? undefined,
      'ns-title-color': fields.titleColor ?? undefined,
      'ns-label-own': fields.labelOwn ? true : undefined,
    }) +
    '\n' +
    formTemplate(form, fields.title, fields.now)
  );
}

/** Что именно создаём. Собирается окном создания и передаётся сюда как есть. */
export interface NodeSpec {
  kind: NodeKind;
  title: string;
  /** Форма документа; для канваса игнорируется. */
  form?: DocFormName;
  /** Явно выбранная иконка; пусто ⇒ работает иконка формы либо уровня. */
  icon?: string | null;
  description?: string | null;
  /** Цветная метка; пусто ⇒ точки в дереве нет. */
  label?: string | null;
  /** Цвет названия и иконки. */
  titleColor?: string | null;
  /** Точка сохраняет свой цвет вопреки цвету названия. */
  labelOwn?: boolean | null;
  /**
   * Заводить ли узлу собственную папку сразу.
   *
   * `undefined` — прежнее поведение: корень пространства сразу контейнер.
   * Явное `false` делает его листом — так «Документ» отличается от «Узла».
   */
  container?: boolean;
}

/**
 * Имя файла с числовым префиксом либо без него, по настройке пространства.
 *
 * Ширина префикса здесь всегда «по значению»: десятый ребёнок получит `100 X`
 * при соседях `10…90`, и порядок на диске до ближайшей перестановки будет
 * неточен. Это осознанный компромисс — выравнивание ширины требует
 * переименовать всех соседей, чем и занимается reorder (`prefixWidth`);
 * порядок в дереве при этом всегда честный, он живёт в `ns-order`.
 */
export function childFileName(title: string, order: number, numberPrefix: boolean): string {
  const clean = sanitizeFileName(title);
  return numberPrefix ? `${pad(order)} ${clean}` : clean;
}

/**
 * Узел прямо в указанной папке — даже если сама папка узлом не является.
 *
 * Нужен потому, что обычные папки прозрачны: узел под ними присоединяется к
 * ближайшему узлу сверху и получает его уровень + 1. Раньше здесь приходилось
 * сперва превращать в узлы все папки по дороге — и в них появлялись заметки,
 * которых человек не просил.
 */
export async function createNodeIn(ctx: OpsContext, folderPath: string, spec: NodeSpec): Promise<HNode> {
  const { kind, title, icon, description, label, titleColor, labelOwn } = spec;
  const form = kind === 'canvas' ? undefined : (spec.form ?? DEFAULT_FORM);
  const folder = normalizePath(folderPath);
  const space = ctx.index.spaceFor(folder);
  if (!space) throw new NsError('OUTSIDE_SPACE', folder);

  const schema = ctx.index.schemaFor(normalizePath(space.path));
  // Пробный путь внутри папки: и уровень, и родителя считаем для будущего узла.
  const probe = joinPath(folder, 'ns-probe');
  const parent = ctx.index.nearestNodeAbove(probe);
  const depth = ctx.index.nodeDepthFor(probe);

  const type = schema.typeNameAt(depth);
  if (!type) throw new NsError('DEPTH_EXCEEDED', String(depth));
  if (!schema.kindAllowed(type, kind)) throw new NsError('KIND_NOT_ALLOWED', `${type}/${kind}`);

  const siblings = parent ? ctx.index.children(parent.uid) : ctx.index.roots();
  const order = nextOrder(siblings.filter((n) => dirname(n.folderPath ?? n.path) === folder));
  const name = childFileName(title, order, space.numberPrefix);
  const uid = ulid();

  if (kind === 'canvas') {
    const path = uniquePath(ctx.app, joinPath(folder, `${name}.canvas`));
    await ctx.lock.withSuppressed(() => ctx.app.vault.create(path, EMPTY_CANVAS));
    ctx.index.hintUid(path, uid);
    ctx.meta.set(path, sidecarFor(uid, order, icon, description, label, titleColor, labelOwn));
    await ctx.persist();
    ctx.index.touch(path);
    const madeCanvas = ctx.index.byFilePath(path);
    if (!madeCanvas) throw new NsError('CREATE_REINDEX_FAILED', path);
    return madeCanvas;
  }

  const body = noteBody({
    uid,
    type,
    order,
    parentUid: parent ? parent.uid : null,
    title: sanitizeFileName(title),
    icon,
    form,
    description,
    label,
    titleColor,
    labelOwn,
  });

  // Узел со своей папкой либо лист — как и везде, решает `spec.container`.
  let path: string;
  if (spec.container === false) {
    path = uniquePath(ctx.app, joinPath(folder, `${name}.md`));
    await ctx.lock.withSuppressed(() => ctx.app.vault.create(path, body));
  } else {
    const own = uniqueFolderPath(ctx.app, joinPath(folder, name));
    path = indexPathOf(ctx.settings, own);
    await ctx.lock.withSuppressed(async () => {
      await ensureFolder(ctx.app, own);
      await ctx.app.vault.create(path, body);
    });
  }

  ctx.index.hintUid(path, uid);
  ctx.index.touch(path);
  const made = ctx.index.byFilePath(path);
  if (!made) throw new NsError('CREATE_REINDEX_FAILED', path);
  return made;
}

export async function createChild(ctx: OpsContext, given: HNode, spec: NodeSpec): Promise<HNode> {
  const { kind, title, icon, description, label, titleColor, labelOwn } = spec;
  const form = kind === 'canvas' ? undefined : (spec.form ?? DEFAULT_FORM);
  /*
   * Родителя перечитываем из индекса: вызывающий мог держать снимок, сделанный
   * до того, как первый ребёнок превратил лист в контейнер. Со снимком
   * `promote` был бы вызван повторно и упал бы на «папка уже существует».
   */
  const parent = ctx.index.get(given.uid) ?? given;
  const space = ctx.index.spaceFor(parent.path);
  const schema = ctx.index.schemaFor(parent.spacePath);

  // 1. схема
  const childType = schema.allowedChildType(parent.typeName);
  if (!childType) throw new NsError('LEAF_TYPE', parent.typeName);
  if (!schema.kindAllowed(childType, kind)) throw new NsError('KIND_NOT_ALLOWED', `${childType}/${kind}`);
  if (!schema.depthAllowed(parent.depth + 1)) throw new NsError('DEPTH_EXCEEDED', String(parent.depth + 1));

  // 2. родитель должен стать контейнером
  const container = parent.folderPath ? parent : await promote(ctx, parent);
  if (!container.folderPath) throw new NsError('PROMOTE_FAILED', parent.path);

  // 3. путь
  const order = nextOrder(ctx.index.children(container.uid));
  const numberPrefix = space ? space.numberPrefix : ctx.settings.numberPrefix;
  const name = childFileName(title, order, numberPrefix);
  const ext = kind === 'canvas' ? 'canvas' : 'md';
  const path = uniquePath(ctx.app, joinPath(container.folderPath, `${name}.${ext}`));

  // 4. содержимое
  const uid = ulid();
  const body =
    kind === 'canvas'
      ? EMPTY_CANVAS
      : noteBody({
          uid,
          type: childType,
          order,
          parentUid: container.uid,
          title: sanitizeFileName(title),
          icon,
          form,
          description,
          label,
          titleColor,
          labelOwn,
        });

  await ctx.lock.withSuppressed(async () => {
    await ctx.app.vault.create(path, body);
  });
  // Индекс узнаёт uid сразу, не дожидаясь разбора frontmatter (см. uidHints).
  ctx.index.hintUid(path, uid);

  // Канвас не имеет frontmatter — uid и порядок кладём в sidecar (§4.2).
  if (kind === 'canvas') {
    ctx.meta.set(path, sidecarFor(uid, order, icon, description, label, titleColor, labelOwn));
    await ctx.persist();
  }

  ctx.index.touch(path);
  const created = ctx.index.byFilePath(path);
  if (!created) throw new NsError('CREATE_REINDEX_FAILED', path);
  return created;
}

/** Узел верхнего уровня внутри пространства. */
export async function createRoot(ctx: OpsContext, spacePath: string, spec: NodeSpec): Promise<HNode> {
  const { kind, title, icon, description, label, titleColor, labelOwn } = spec;
  const form = kind === 'canvas' ? undefined : (spec.form ?? DEFAULT_FORM);
  const space = ctx.index.spaceFor(spacePath);
  const schema = ctx.index.schemaFor(normalizePath(spacePath));
  const rootType = schema.typeNameAt(0);
  if (!schema.kindAllowed(rootType, kind)) throw new NsError('KIND_NOT_ALLOWED', `${rootType}/${kind}`);

  await ctx.lock.withSuppressed(() => ensureFolder(ctx.app, spacePath));
  const order = nextOrder(ctx.index.roots().filter((r) => r.spacePath === normalizePath(spacePath)));
  const numberPrefix = space ? space.numberPrefix : ctx.settings.numberPrefix;
  const name = childFileName(title, order, numberPrefix);
  const uid = ulid();

  if (kind === 'canvas') {
    const path = uniquePath(ctx.app, joinPath(spacePath, `${name}.canvas`));
    await ctx.lock.withSuppressed(() => ctx.app.vault.create(path, EMPTY_CANVAS));
    ctx.index.hintUid(path, uid);
    ctx.meta.set(path, sidecarFor(uid, order, icon, description, label, titleColor, labelOwn));
    await ctx.persist();
    ctx.index.touch(path);
    const created = ctx.index.byFilePath(path);
    if (!created) throw new NsError('CREATE_REINDEX_FAILED', path);
    return created;
  }

  /*
   * Лист по явной просьбе: в окне создания «Документ» и «Узел» — разные вещи,
   * и документ верхнего уровня обязан оставаться листом, пока в него не
   * положат ребёнка (тогда сработает autoPromote).
   */
  if (spec.container === false) {
    const path = uniquePath(ctx.app, joinPath(spacePath, `${name}.md`));
    await ctx.lock.withSuppressed(async () => {
      await ctx.app.vault.create(
        path,
        noteBody({
          uid,
          type: rootType,
          order,
          parentUid: null,
          title: sanitizeFileName(title),
          icon,
          description,
          label,
          titleColor,
          labelOwn,
          form,
        }),
      );
    });
    ctx.index.hintUid(path, uid);
    ctx.index.touch(path);
    const leaf = ctx.index.byFilePath(path);
    if (!leaf) throw new NsError('CREATE_REINDEX_FAILED', path);
    return leaf;
  }

  // Иначе корень сразу делается контейнером: у книги почти всегда будут главы.
  const folder = joinPath(spacePath, name);
  const indexPath = indexPathOf(ctx.settings, folder);
  await ctx.lock.withSuppressed(async () => {
    await ensureFolder(ctx.app, folder);
    await ctx.app.vault.create(
      indexPath,
      noteBody({
        uid,
        type: rootType,
        order,
        parentUid: null,
        title: sanitizeFileName(title),
        icon,
        form,
        description,
        label,
        titleColor,
        labelOwn,
      }),
    );
  });
  ctx.index.hintUid(indexPath, uid);
  ctx.index.touch(indexPath);
  const created = ctx.index.byFilePath(indexPath);
  if (!created) throw new NsError('CREATE_REINDEX_FAILED', indexPath);
  return created;
}

/**
 * §4.3 — обычная папка внутри узла: вложения, картинки, кодовый проект.
 *
 * Никакого `_index.md` она не получает, поэтому узлом не становится и схеме
 * не подчиняется. Одно правило (ADR-8) закрывает и вложения, и архивы.
 */
export async function createStorageFolder(
  ctx: OpsContext,
  parentFolderPath: string,
  name: string,
  meta: {
    icon?: string | null;
    description?: string | null;
    label?: string | null;
    titleColor?: string | null;
    labelOwn?: boolean | null;
  } = {},
): Promise<string> {
  const path = uniqueFolderPath(ctx.app, joinPath(parentFolderPath, sanitizeFileName(name)));
  await ctx.lock.withSuppressed(() => ensureFolder(ctx.app, path));
  // Иконка и описание папки — в sidecar: у папки нет файла под frontmatter.
  if (meta.icon || meta.description || meta.label || meta.titleColor) {
    await patchFolder(ctx, path, {
      icon: meta.icon ?? null,
      description: meta.description ?? null,
      label: meta.label ?? null,
      titleColor: meta.titleColor ?? null,
      labelOwn: meta.labelOwn ? true : null,
    });
  }
  ctx.index.touch(path);
  return path;
}

function sidecarFor(
  uid: string,
  order: number,
  icon: string | null | undefined,
  description: string | null | undefined,
  label?: string | null,
  titleColor?: string | null,
  labelOwn?: boolean | null,
): SidecarMeta & { uid: string } {
  const meta: SidecarMeta & { uid: string } = { uid, order };
  if (icon) meta.icon = normalizeIconId(icon);
  if (description?.trim()) meta.description = description.trim();
  if (label) meta.label = label;
  if (titleColor) meta.titleColor = titleColor;
  if (labelOwn) meta.labelOwn = 'true';
  return meta;
}

/**
 * Свободный режим: обычный файл внутри папки-хранилища.
 *
 * §1, не-цель: «обычные папки с файлами живут внутри иерархии, не будучи её
 * частью». Значит и создавать в них надо по-старому — без `ns-*`, без порядка,
 * без промоутов и без проверки схемы. Заготовка формы при этом остаётся:
 * она про содержимое файла, а не про его место в иерархии.
 *
 * Так рядом сосуществуют два способа работы: строгий для узлов и обычный
 * Obsidian для всего остального.
 */
export async function createPlainFile(
  ctx: OpsContext,
  folderPath: string,
  spec: { kind: NodeKind; title: string; form?: DocFormName },
): Promise<string> {
  const name = sanitizeFileName(spec.title);
  const ext = spec.kind === 'canvas' ? '.canvas' : '.md';
  const path = uniquePath(ctx.app, joinPath(folderPath, `${name}${ext}`));
  const body = spec.kind === 'canvas' ? EMPTY_CANVAS : formTemplate(spec.form, name);

  await ctx.lock.withSuppressed(async () => {
    await ensureFolder(ctx.app, folderPath);
    await ctx.app.vault.create(path, body);
  });
  ctx.index.touch(path);
  return path;
}
