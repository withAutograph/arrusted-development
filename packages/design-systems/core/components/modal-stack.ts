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

export function isAvailable(element: Element): boolean {
  if (element.closest("[hidden], [inert]")) return false;
  for (
    let closed = element.closest("details:not([open])");
    closed;
    closed = closed.parentElement?.closest("details:not([open])") ?? null
  ) {
    if (!closed.querySelector(":scope > summary")?.contains(element)) return false;
  }
  return true;
}

function controlledDialog(trigger: Element) {
  if (trigger.getAttribute("aria-haspopup") !== "dialog") return null;
  const id = trigger.getAttribute("aria-controls");
  const panel = id ? trigger.ownerDocument.getElementById(id) : null;
  return panel && isAvailable(panel) ? panel : null;
}

export function focusedPopup(container: HTMLElement, focused: Element | null) {
  for (const trigger of container.querySelectorAll(OPEN_POPUP_TRIGGER)) {
    const panel = controlledDialog(trigger);
    if (panel?.contains(focused)) return panel;
  }
  return null;
}

export function hasOpenPopup(container: HTMLElement): boolean {
  return Array.from(container.querySelectorAll(OPEN_POPUP_TRIGGER)).some(
    (trigger) => isAvailable(trigger) || controlledDialog(trigger) !== null,
  );
}
