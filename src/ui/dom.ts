/**
 * Мелкие DOM-предикаты, общие для панели и её Scope.
 *
 * Проверка «фокус в поле ввода» жила в двух местах с разным набором условий —
 * Scope знал про contentEditable, обработчик клавиш панели нет.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
}
