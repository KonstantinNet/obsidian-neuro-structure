/**
 * Схема уровней (§4.5). Лежит в настройках/`spaces.yaml` как редактируемый JSON:
 * другой набор уровней = другая предметная модель без правки кода.
 */
import type { HNode, NodeKind, Verdict } from './types';
import { ok, violation } from './types';

export interface LevelDef {
  name: string; // 'chapter'
  label: string; // 'Глава'
  icon: string; // lucide id
  allowedChildren: string[]; // какие типы можно вложить
  allowedKinds: NodeKind[]; // note / canvas
  /** может ли узел этого типа быть контейнером */
  container: boolean;
}

/**
 * Схема, которая лежала в настройках до того, как канвас разрешили на верхнем
 * уровне. Нужна ровно для одного: понять, что человек схему не трогал, и тогда
 * обновить её. Тронутую схему не трогаем — она его, а не наша.
 */
export const LEGACY_DEFAULT_SCHEMA: LevelDef[] = [
  { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note'], container: true },
  { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: ['topic'], allowedKinds: ['note', 'canvas'], container: true },
  { name: 'topic', label: 'Тема', icon: 'file-text', allowedChildren: ['topic'], allowedKinds: ['note', 'canvas'], container: true },
];

export const DEFAULT_SCHEMA: LevelDef[] = [
  /*
   * Канвас разрешён и на верхнем уровне: раньше `book` принимал только заметку,
   * потому что корень пространства всегда делался контейнером, а канвас
   * контейнером быть не может (§7.1). Теперь документ верхнего уровня —
   * обычный лист, и запрет стал беспричинным: сделав папку пространством,
   * человек терял возможность положить в неё канвас.
   */
  { name: 'book', label: 'Книга', icon: 'book', allowedChildren: ['chapter'], allowedKinds: ['note', 'canvas'], container: true },
  { name: 'chapter', label: 'Глава', icon: 'book-open', allowedChildren: ['topic'], allowedKinds: ['note', 'canvas'], container: true },
  { name: 'topic', label: 'Тема', icon: 'file-text', allowedChildren: ['topic'], allowedKinds: ['note', 'canvas'], container: true },
];

/**
 * Схема как объект: список уровней + производные операции.
 * Тип узла определяется позицией в дереве (§4.5): depth → levels[depth].
 */
export class Schema {
  readonly levels: LevelDef[];

  constructor(levels: LevelDef[] = DEFAULT_SCHEMA) {
    this.levels = levels.length > 0 ? levels : DEFAULT_SCHEMA;
  }

  /** Уровень по имени. */
  level(name: string): LevelDef | null {
    return this.levels.find((l) => l.name === name) ?? null;
  }

  /** Уровень по глубине. null — глубина за пределами схемы (DEPTH_EXCEEDED). */
  levelAt(depth: number): LevelDef | null {
    return this.levels[depth] ?? null;
  }

  /**
   * Имя типа по глубине. За пределами списка берётся последний уровень:
   * если он рекурсивен (`topic.allowedChildren: ['topic']`), это корректный тип,
   * иначе — тип для диагностики, вместе с нарушением DEPTH_EXCEEDED.
   */
  typeNameAt(depth: number): string {
    const l = this.levelAt(depth);
    if (l) return l.name;
    return this.levels[this.levels.length - 1].name;
  }

  /**
   * Последний уровень разрешает сам себя ⇒ глубина не ограничена.
   * Это ровно случай DEFAULT_SCHEMA: темы вкладываются в темы сколько угодно,
   * и раскладка из §4.1 (книга → глава → тема → канвас) законна.
   */
  get recursiveTail(): boolean {
    const last = this.levels[this.levels.length - 1];
    return last.container && last.allowedChildren.includes(last.name);
  }

  /**
   * Какой тип разрешено вложить в узел данного типа.
   * null ⇒ узел этого типа детей иметь не может (PARENT_IS_LEAF_TYPE).
   */
  allowedChildType(parentTypeName: string): string | null {
    const parent = this.level(parentTypeName);
    if (!parent || !parent.container) return null;
    for (const childName of parent.allowedChildren) {
      if (this.level(childName)) return childName;
    }
    return null;
  }

  /** Разрешён ли такой kind на таком уровне. */
  kindAllowed(typeName: string, kind: NodeKind): boolean {
    const l = this.level(typeName);
    return l ? l.allowedKinds.includes(kind) : false;
  }

  /** Глубина ещё внутри схемы? */
  depthAllowed(depth: number): boolean {
    if (depth < 0) return false;
    if (depth < this.levels.length) return true;
    return this.recursiveTail;
  }
}

/** Интерфейс индекса, нужный проверке перемещения. Разрывает цикл импортов. */
export interface AncestryLookup {
  isAncestorOf(ancestorUid: string, descendantUid: string): boolean;
}

export interface MoveOptions {
  /** §7.1 — канвас всегда лист, пока пространство не разрешило обратное. */
  canvasContainer: boolean;
}

/**
 * §7.4 — единственное место, где вообще возможен разговор про цикл.
 * Проверка занимает несколько сравнений и не обходит граф: это выгода от ADR-1.
 */
export function canMove(
  index: AncestryLookup,
  schema: Schema,
  node: HNode,
  newParent: HNode,
  opts: MoveOptions = { canvasContainer: false },
): Verdict {
  if (node.uid === newParent.uid) {
    return violation('SELF_PARENT', 'Узел не может быть родителем самому себе', node.path);
  }
  if (index.isAncestorOf(node.uid, newParent.uid)) {
    return violation('MOVE_INTO_DESCENDANT', 'Нельзя переместить узел внутрь его собственного потомка', node.path);
  }
  if (newParent.kind === 'canvas' && !newParent.folderPath && !opts.canvasContainer) {
    // §7.1: канвас — визуализация, а не контейнер. Детей ему не подчиняем.
    return violation('PARENT_IS_LEAF_TYPE', 'Канвас всегда лист: сделайте родителем заметку', newParent.path);
  }
  const t = schema.allowedChildType(newParent.typeName);
  if (!t) {
    const label = schema.level(newParent.typeName)?.label ?? newParent.typeName;
    return violation('PARENT_IS_LEAF_TYPE', `«${label}» не может иметь детей по схеме`, newParent.path);
  }
  if (!schema.kindAllowed(t, node.kind)) {
    const label = schema.level(t)?.label ?? t;
    return violation('KIND_NOT_ALLOWED', `На уровне «${label}» нельзя разместить ${node.kind === 'canvas' ? 'канвас' : 'заметку'}`, node.path);
  }
  if (!schema.depthAllowed(newParent.depth + 1)) {
    return violation('DEPTH_EXCEEDED', `Глубина ${newParent.depth + 1} выходит за пределы схемы (${schema.levels.length} уровней)`, node.path);
  }
  return ok();
}

/** Совпадает ли схема с прежним умолчанием — то есть человек её не менял. */
export function isLegacyDefaultSchema(levels: LevelDef[]): boolean {
  return JSON.stringify(levels) === JSON.stringify(LEGACY_DEFAULT_SCHEMA);
}
