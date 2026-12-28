import { useEffect, useRef, useState, type RefObject } from "react";

import { activeModalStack, escapeBelongsToPopup, isAvailable, focusedPopup } from "./modal-stack";

const TABBABLE_SELECTOR = [
  "a[href]:not([tabindex='-1'])",
  "details > summary:first-of-type:not([tabindex='-1'])",
  "button:not([disabled]):not([tabindex='-1'])",
  "input:not([disabled]):not([type='hidden']):not([tabindex='-1'])",
  "select:not([disabled]):not([tabindex='-1'])",
  "textarea:not([disabled]):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function tabbablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(isAvailable);
}

export function firstTabbable(root: HTMLElement | null): HTMLElement | null {
  return root ? (tabbablesIn(root)[0] ?? null) : null;
}

let activeTrapCount = 0;
let savedBodyOverflow: string | null = null;
let savedBodyPosition: string | null = null;
let savedBodyTop: string | null = null;
let savedBodyWidth: string | null = null;
let savedScrollY = 0;

function lockBodyScroll() {
  if (activeTrapCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedBodyPosition = document.body.style.position;
    savedBodyTop = document.body.style.top;
    savedBodyWidth = document.body.style.width;
    savedScrollY = window.scrollY;
    document.body.style.overflow = "hidden";
    document.body.style.position = "fixed";
    document.body.style.top = `-${savedScrollY}px`;
    document.body.style.width = "100%";
  }
  activeTrapCount += 1;
}

function unlockBodyScroll() {
  activeTrapCount -= 1;
  if (activeTrapCount > 0) {
    return;
  }
  activeTrapCount = 0;
  document.body.style.overflow = savedBodyOverflow ?? "";
  document.body.style.position = savedBodyPosition ?? "";
  document.body.style.top = savedBodyTop ?? "";
  document.body.style.width = savedBodyWidth ?? "";
  if (window.scrollY !== savedScrollY) {
    window.scrollTo(0, savedScrollY);
  }
  savedBodyOverflow = null;
  savedBodyPosition = null;
  savedBodyTop = null;
  savedBodyWidth = null;
  savedScrollY = 0;
}

export type FocusTrapOptions = {
  onEscape?: () => void;
  /** When false, Escape always invokes `onEscape` even if the dialog itself contains an expanded combobox. Defaults to `true`. */
  deferEscapeToPopups?: boolean;
  initialFocus?: () => HTMLElement | null | undefined;
  returnFocus?: () => Element | null | undefined;
};

export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  options: FocusTrapOptions = {},
) {
  const optionsRef = useRef(options);
  const [trapId] = useState(() => Symbol("focus-trap"));

  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    if (!active) {
      return;
    }
    const container = containerRef.current;
    if (!container) {
      return;
    }

    activeModalStack.push(trapId);
    if (!container.contains(document.activeElement)) {
      const initialFocusTarget = optionsRef.current.initialFocus?.() ?? container;
      initialFocusTarget.focus();
    }
    lockBodyScroll();

    const handleKeyDown = (event: KeyboardEvent) => {
      // Only the top modal of a stack answers the keyboard.
      if (activeModalStack[activeModalStack.length - 1] !== trapId) {
        return;
      }
      if (event.key === "Escape") {
        // A control inside the modal that closes its own popup on Escape
        // (a listbox, a date picker) marks the event handled. Let it win.
        if (event.defaultPrevented) return;
        // An open popup (a date field calendar, a portaled filter panel)
        // closes itself through its own Escape listener. Leave the event
        // alone so it gets there; a Sheet under the modal ignores it.
        if (
          optionsRef.current.deferEscapeToPopups !== false &&
          escapeBelongsToPopup(container, event.target)
        ) {
          return;
        }
        event.preventDefault();
        // The listener sits on <body>, below document-level Escape listeners
        // such as Sheet's. Stopping here keeps a Sheet under the modal open.
        event.stopImmediatePropagation();
        optionsRef.current.onEscape?.();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }

      const tabbables = tabbablesIn(container);
      if (tabbables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = tabbables[0]!;
      const last = tabbables[tabbables.length - 1]!;
      const focused = document.activeElement;
      if (!container.contains(focused)) {
        event.preventDefault();
        // Inside a portaled dialog, visit its controls before wrapping back
        // to the modal. Unrelated elements outside the modal stay excluded.
        const popup = focusedPopup(container, focused);
        if (popup) {
          const controls = tabbablesIn(popup);
          const index = controls.findIndex((control) => control === focused);
          const next = controls[index + (event.shiftKey ? -1 : 1)];
          if (next) {
            next.focus();
            return;
          }
        }
        if (event.shiftKey) {
          last.focus();
        } else {
          first.focus();
        }
        return;
      }
      if (event.shiftKey) {
        if (focused === first || focused === container) {
          event.preventDefault();
          last.focus();
        }
      } else if (focused === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const listenerTarget = document.body;
    listenerTarget.addEventListener("keydown", handleKeyDown);
    return () => {
      listenerTarget.removeEventListener("keydown", handleKeyDown);
      const trapIndex = activeModalStack.lastIndexOf(trapId);
      if (trapIndex !== -1) {
        activeModalStack.splice(trapIndex, 1);
      }
      unlockBodyScroll();
      const returnTarget = optionsRef.current.returnFocus?.();
      if (returnTarget instanceof HTMLElement && returnTarget.isConnected) {
        returnTarget.focus();
      }
    };
  }, [active, containerRef, trapId]);
}
