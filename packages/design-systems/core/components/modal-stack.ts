// The open modal focus traps, newest last. Internal to the design system:
// the Modal pushes and pops entries, and other layers (Sheet) read it so
// they leave the keyboard to the modal on top of them.
export const activeModalStack: symbol[] = [];

export function isModalOpen(): boolean {
  return activeModalStack.length > 0;
}

// An open popup trigger: a date field, a menu button, a combobox. While one
// is open inside a modal, Escape belongs to that popup first.
const OPEN_POPUP_TRIGGER =
  '[aria-expanded="true"][aria-haspopup]:not([aria-haspopup="false"]), [role="combobox"][aria-expanded="true"]';

/**
 * True when an Escape keypress should close a popup and leave the modal open:
 * focus sits in a panel portaled outside the modal, the focused control is
 * expanded, or a popup trigger inside the modal is open.
 */
export function escapeBelongsToPopup(container: HTMLElement, target: EventTarget | null): boolean {
  if (
    target instanceof HTMLElement &&
    target !== document.body &&
    target.isConnected &&
    !container.contains(target)
  ) {
    return true;
  }
  if (target instanceof HTMLElement && target.getAttribute("aria-expanded") === "true") {
    return true;
  }
  return hasOpenPopup(container);
}

export function hasOpenPopup(container: HTMLElement): boolean {
  return Array.from(container.querySelectorAll(OPEN_POPUP_TRIGGER)).some(
    (trigger) => !trigger.closest("[hidden], [inert]"),
  );
}
