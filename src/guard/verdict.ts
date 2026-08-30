/**
 * Типы нарушений, автофиксы и человеческие тексты (§8.3).
 */
import type { Violation, ViolationCode } from '../model/types';

export const VIOLATION_LABELS: Record<ViolationCode, string> = {
  SELF_PARENT: 'Узел внутри самого себя',
  MOVE_INTO_DESCENDANT: 'Перемещение внутрь собственного потомка',
  DEPTH_EXCEEDED: 'Глубина за пределами схемы',
  KIND_NOT_ALLOWED: 'Недопустимый тип файла на этом уровне',
  PARENT_IS_LEAF_TYPE: 'Родитель не может иметь детей',
  ORPHAN_INDEX: 'Осиротевший _index.md',
  CONTAINER_WITHOUT_INDEX: 'Папка похожа на узел, но без _index.md',
  PARENT_MISMATCH: 'ns-parent не совпадает с положением файла',
  CANVAS_SELF_REF: 'Канвас ссылается сам на себя',
  CANVAS_ANCESTOR_REF: 'Канвас содержит своего предка',
};

/**
 * Что предлагаем сделать в модалке строгого режима (§8.3).
 * Откат на прежнее место здесь не вариант: он идёт отдельной веткой через
 * `oldPath` события rename, а не через автофикс.
 */
export type FixKind =
  | { type: 'create-index' } // превратить папку в узел
  | { type: 'sync-frontmatter' } // починить зеркало ns-parent/ns-type
  | { type: 'move-to-attic' } // унести в .neuro/attic/conflicts/
  | { type: 'none' };

export interface GuardVerdict {
  violation: Violation;
  /** Предлагаемое исправление. Guard никогда не удаляет пользовательский контент (§8.3). */
  fix: FixKind;
  /** Путь, к которому относится вердикт. */
  path: string;
}

export function describe(v: Violation): string {
  return `${VIOLATION_LABELS[v.code] ?? v.code}: ${v.message}`;
}

/** Строка для журнала `.neuro/journal/` (§16.3). */
export function journalLine(action: string, verdict: GuardVerdict, result: string): string {
  const stamp = new Date().toISOString();
  return `${stamp}\tneuro-structure\t${action}\t${verdict.violation.code}\t${verdict.path}\t${result}`;
}
