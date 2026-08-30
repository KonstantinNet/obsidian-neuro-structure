import type { DocFormName } from './forms';

/**
 * Модель иерархии. §16.7: ни одной зависимости от UI и от `App` —
 * этот каталог должен без правок выноситься в отдельный npm-пакет,
 * которым будут пользоваться конвейер разбора и MCP-серверы.
 */

export type NodeKind = 'note' | 'canvas';

/** Общая форма sidecar-записи для того, что нельзя хранить во frontmatter. */
export interface SidecarMeta {
  uid?: string;
  order?: number;
  icon?: string;
  description?: string;
  /** Цветная метка — её ставит человек, см. `model/labels.ts`. */
  label?: string;
  /** Цвет названия и иконки. Отдельная ось от метки. */
  titleColor?: string;
  /** `'true'` — точка сохраняет свой цвет, даже когда задан цвет названия. */
  labelOwn?: string;
  /**
   * Порядок строк **внутри этой папки**. Задаётся точечно и на вложенные
   * папки не распространяется: сортировка — свойство уровня, а не всего дерева.
   */
  sort?: string;
}

/** §16.7 — плагин иерархии эти поля читает, но не вычисляет: владелец другой слой. */
export type Zone = 'local' | 'sync' | 'shared' | 'public';
export type Freshness = 'fresh' | 'aging' | 'stale';

export type ViolationCode =
  | 'SELF_PARENT'
  | 'MOVE_INTO_DESCENDANT'
  | 'DEPTH_EXCEEDED'
  | 'KIND_NOT_ALLOWED'
  | 'PARENT_IS_LEAF_TYPE'
  | 'ORPHAN_INDEX'
  | 'CONTAINER_WITHOUT_INDEX'
  | 'PARENT_MISMATCH'
  | 'CANVAS_SELF_REF'
  | 'CANVAS_ANCESTOR_REF';

export interface Violation {
  code: ViolationCode;
  /** Человекочитаемое описание для бейджа и модалки. */
  message: string;
  /** Путь, к которому относится нарушение (может отличаться от узла). */
  path?: string;
}

export interface HNode {
  uid: string;
  /** путь до _index.md (контейнер) либо до самого файла (лист) */
  path: string;
  /** путь папки-контейнера; null у листа */
  folderPath: string | null;
  kind: NodeKind;
  title: string;
  /** 0 = корень управляемого дерева */
  depth: number;
  /** имя уровня из схемы: 'book' | 'chapter' | 'topic' | ... */
  typeName: string;
  parentUid: string | null;
  childUids: string[];
  order: number;
  /**
   * Иконка узла, выбранная пользователем (lucide id без префикса).
   * Отсутствует ⇒ берётся иконка уровня из схемы (§4.5).
   *
   * Это не зеркало пути: восстановить её из файловой системы нельзя,
   * поэтому она хранится во frontmatter (`ns-icon`), а для канвасов —
   * в sidecar-карте, как и `ns-uid` (§4.2).
   */
  icon?: string;
  /**
   * Форма документа (`ns-form`): заметка, чек-лист, справка, журнал.
   * Не уровень и не формат файла — см. `model/forms.ts`.
   */
  form?: DocFormName;
  /**
   * Короткое описание (`ns-description`): что внутри узла.
   * Показывается в дереве при наведении — раньше там висела метка уровня,
   * которая ничего не сообщала о содержимом.
   */
  description?: string;
  /** Цветная метка (`ns-label`): точка справа от строки. */
  label?: string;
  /** Цвет названия и иконки (`ns-title-color`). */
  titleColor?: string;
  /** Точка сохраняет свой цвет вопреки цвету названия (`ns-label-own`). */
  labelOwn?: boolean;
  /** зафиксированные нарушения — рисуются бейджем в дереве */
  violations: Violation[];
  /** путь пространства (§16.2), к которому относится узел */
  spacePath: string;
  /** §16.7 — читается, не вычисляется */
  zone?: Zone;
  freshness?: Freshness;
}

/**
 * Папка-хранилище (§4.3): `_index.md` отсутствует ⇒ не узел.
 * Вглубь не индексируется: содержимое подгружается лениво при раскрытии в дереве.
 */
export interface StorageFolder {
  path: string;
  name: string;
  /** Иконка папки. Хранится в sidecar: у папки нет файла под frontmatter. */
  icon?: string;
  description?: string;
  label?: string;
  titleColor?: string;
  labelOwn?: boolean;
  /** uid узла-родителя; пустая строка — папка лежит прямо в корне пространства */
  parentUid: string;
  /** пространство, которому принадлежит папка */
  spacePath: string;
  depth: number;
  /**
   * Мягкая подсказка §4.3: внутри лежат .md с `ns-uid` — «похоже, это должен быть узел».
   * Только подсказка; автоматически ничего не делаем.
   */
  looksLikeNode: boolean;
}

/** Файл внутри контейнера узла, который узлом не является (png, pdf, ...). */
export interface AttachmentFile {
  path: string;
  name: string;
  parentUid: string;
  depth: number;
}

/** Вердикт операции. §16.4: `placeNode` возвращает вердикт, а не бросает. */
export type Verdict = { ok: true } | { ok: false; violation: Violation };

export function ok(): Verdict {
  return { ok: true };
}

export function violation(code: ViolationCode, message: string, path?: string): Verdict {
  return { ok: false, violation: { code, message, path } };
}

/** Ошибка операции, которую показываем пользователю как есть. */
export class NsError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'NsError';
  }
}
