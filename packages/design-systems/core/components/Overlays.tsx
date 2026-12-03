import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { Close } from "../icons";
import { activeModalStack, escapeBelongsToPopup } from "./modal-stack";
import { cx, focusRing } from "./utils";

export type ModalSize = "sm" | "md" | "lg" | "xl" | "full";

export type ModalProps = {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  /** The fixed footer. It stays in view while the body scrolls. */
  actions?: ReactNode;
  /**
   * `full` fills the phone screen edge to edge and becomes a large inset
   * sheet on wider screens. The other sizes cap the width and center.
   */
  size?: ModalSize;
  dismissOnBackdropClick?: boolean;
  dismissOnEscape?: boolean;
  /** Receives focus on open. Without it, the first control in the body does. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * Receives focus on close. Without it, focus returns to the element that
   * had focus when the modal opened, usually the trigger.
   */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /**
   * The modal is working, such as saving. The close button, Escape and the
   * backdrop do nothing, and focus stays inside the modal.
   */
  busy?: boolean;
  /** `alertdialog` for a confirmation that interrupts the task. */
  role?: "dialog" | "alertdialog";
  closeLabel?: string;
  /**
   * The id of an element in the body that describes the dialog. Use it when
   * the main message is body text rather than the header `description`.
   */
  describedBy?: string;
  /** Extra classes for the scrolling body, such as a tighter padding. */
  bodyClassName?: string;
};

const modalSizeClass: Record<ModalSize, string> = {
  sm: "max-w-[var(--size-modal-sm)]",
  md: "max-w-[var(--size-modal-md)]",
  lg: "max-w-[var(--size-modal-lg)]",
  xl: "max-w-[var(--size-modal-xl)]",
  full: "",
};

export function Modal(props: ModalProps) {
  const {
    open,
    title,
    description,
    children,
    onClose,
    actions,
    size = "md",
    dismissOnBackdropClick = true,
    dismissOnEscape = true,
    initialFocusRef,
    returnFocusRef,
    busy = false,
    role = "dialog",
    closeLabel = "Close",
    describedBy,
    bodyClassName,
  } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const mounted = useExitPresence(open, rootRef);
  const edges = useScrollEdges(bodyRef, mounted);
  const requestClose = busy ? undefined : onClose;

  // The element that had focus just before the modal opened. Read during
  // render, because a child with `autoFocus` moves focus during commit,
  // before any effect could look.
  const [trigger, setTrigger] = useState<Element | null>(() =>
    open && typeof document !== "undefined" ? document.activeElement : null,
  );
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && typeof document !== "undefined") setTrigger(document.activeElement);
  }

  useFocusTrap(containerRef, open, {
    onEscape: dismissOnEscape ? requestClose : undefined,
    initialFocus: () => initialFocusRef?.current ?? firstTabbable(bodyRef.current),
    returnFocus: () => returnFocusRef?.current ?? trigger,
  });

  // A control that turns disabled while it has focus drops focus to <body>.
  // Keep focus on the dialog while it works so assistive technology stays in it.
  useEffect(() => {
    if (!open || !busy) return;
    const container = containerRef.current;
    if (container && !container.contains(document.activeElement)) container.focus();
  }, [open, busy]);

  if (!mounted) return null;
  if (typeof document === "undefined") return null;
  const state = open ? "open" : "closing";
  // A confirm with only a header and footer skips the body and its padding.
  const hasBody = children !== null && children !== undefined && children !== false;
  const full = size === "full";
  // Portal to <body> so the modal escapes any parent stacking context. Without
  // this, a portaled-sibling overlay (e.g., the Sheet primitive, which portals
  // to body) at the same z-index paints on top because DOM order breaks ties
  // for siblings sharing a stacking context.
  return createPortal(
    <div
      ref={rootRef}
      data-modal-root
      data-state={state}
      aria-hidden={open ? undefined : true}
      inert={open ? undefined : true}
      className={cx(
        "fixed inset-0 z-[var(--z-overlay)] flex items-center justify-center",
        full
          ? "p-0 sm:p-[var(--size-modal-full-inset)]"
          : "p-[var(--space-4)] sm:p-[var(--space-6)]",
        !open && "pointer-events-none",
      )}
    >
      <div
        aria-hidden="true"
        data-state={state}
        className="ds-modal-backdrop absolute inset-0 bg-[var(--color-bg-overlay)]"
      />
      {dismissOnBackdropClick ? (
        <button
          type="button"
          aria-label="Close modal"
          tabIndex={-1}
          className="absolute inset-0 cursor-default border-0 bg-transparent p-0"
          onClick={() => requestClose?.()}
        />
      ) : null}
      <section
        ref={containerRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy ?? (description ? descriptionId : undefined)}
        aria-busy={busy || undefined}
        data-size={size}
        data-state={state}
        tabIndex={-1}
        // The panel takes focus only as a landing spot when the body has no
        // control. It is not a control, so it shows no ring. An inline style,
        // because the global `:focus-visible` rule outranks utility classes.
        style={{ outline: "none" }}
        className={cx(
          "ds-modal-panel relative flex w-full flex-col overflow-hidden bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-raised)]",
          full
            ? "h-full sm:rounded-[var(--radius-shell)] sm:border sm:border-[var(--color-border-subtle)]"
            : "max-h-[var(--size-modal-max-height)] rounded-[var(--radius-shell)] border border-[var(--color-border-subtle)]",
          modalSizeClass[size],
        )}
      >
        <header
          data-modal-header
          data-divider={edges.scrolled || undefined}
          className={cx(
            "flex shrink-0 items-start justify-between gap-[var(--space-4)] border-b px-[var(--space-5)] py-[var(--space-4)] transition-[border-color] duration-[var(--duration-fast)]",
            edges.scrolled ? "border-[var(--color-border-subtle)]" : "border-transparent",
          )}
        >
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-[length:var(--text-section-title)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]"
            >
              {title}
            </h2>
            {description ? (
              <p
                id={descriptionId}
                className="mt-[var(--space-1)] text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]"
              >
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label={closeLabel}
            onClick={() => requestClose?.()}
            disabled={busy}
            className={cx(
              "-mr-[var(--space-2)] inline-flex h-[var(--size-control-sm)] w-[var(--size-control-sm)] shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-50",
              focusRing,
            )}
          >
            <Close aria-hidden="true" className="h-[var(--size-icon-md)] w-[var(--size-icon-md)]" />
          </button>
        </header>
        {hasBody ? (
          <div
            ref={bodyRef}
            data-modal-body
            className={cx(
              "min-h-[var(--space-0)] flex-1 overflow-auto overscroll-contain px-[var(--space-5)] pb-[var(--space-5)]",
              bodyClassName,
            )}
          >
            {children}
          </div>
        ) : null}
        {actions ? (
          <footer
            data-modal-footer
            data-divider={edges.more || undefined}
            className={cx(
              "shrink-0 border-t px-[var(--space-5)] py-[var(--space-4)] transition-[border-color] duration-[var(--duration-fast)]",
              edges.more ? "border-[var(--color-border-subtle)]" : "border-transparent",
            )}
          >
            {actions}
          </footer>
        ) : null}
      </section>
    </div>,
    document.body,
  );
}

/*
 * Keeps the modal in the DOM after `open` turns false until its exit
 * animation ends. With reduced motion, or where the browser has no Web
 * Animations API (jsdom), there is nothing to wait for and the modal leaves
 * in the same commit, so a test sees it gone at once.
 */
function useExitPresence(open: boolean, rootRef: RefObject<HTMLElement | null>): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const closing = mounted && !open;

  useLayoutEffect(() => {
    if (!closing) return;
    const root = rootRef.current;
    const animations =
      root && typeof root.getAnimations === "function" ? root.getAnimations({ subtree: true }) : [];
    if (animations.length === 0) {
      setMounted(false);
      return;
    }
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!cancelled) setMounted(false);
    });
    return () => {
      cancelled = true;
    };
  }, [closing, rootRef]);

  return mounted;
}

/*
 * Shows the header divider once the body scrolls away from its top, and the
 * footer divider while more content sits below the fold. A short body that
 * never scrolls shows neither, so a simple confirm reads as one surface.
 */
function useScrollEdges(
  bodyRef: RefObject<HTMLElement | null>,
  active: boolean,
): { scrolled: boolean; more: boolean } {
  const [edges, setEdges] = useState({ scrolled: false, more: false });

  useLayoutEffect(() => {
    if (!active) return;
    const body = bodyRef.current;
    if (!body) return;
    const update = () => {
      const scrolled = body.scrollTop > 0;
      const more = body.scrollTop + body.clientHeight < body.scrollHeight - 1;
      setEdges((current) =>
        current.scrolled === scrolled && current.more === more ? current : { scrolled, more },
      );
    };
    update();
    body.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(body);
    for (const child of Array.from(body.children)) observer?.observe(child);
    return () => {
      body.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [active, bodyRef]);

  return edges;
}

const TABBABLE_SELECTOR = [
  "a[href]:not([tabindex='-1'])",
  "button:not([disabled]):not([tabindex='-1'])",
  "input:not([disabled]):not([type='hidden']):not([tabindex='-1'])",
  "select:not([disabled]):not([tabindex='-1'])",
  "textarea:not([disabled]):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function firstTabbable(root: HTMLElement | null): HTMLElement | null {
  return root?.querySelector<HTMLElement>(TABBABLE_SELECTOR) ?? null;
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

type FocusTrapOptions = {
  onEscape?: () => void;
  initialFocus?: () => HTMLElement | null | undefined;
  returnFocus?: () => Element | null | undefined;
};

function useFocusTrap(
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
        if (escapeBelongsToPopup(container, event.target)) return;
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

      const tabbables = Array.from(container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR));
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

export type PopoverProps = {
  trigger: ReactNode;
  children: ReactNode;
  open?: boolean;
  className?: string;
};

export function Popover(props: PopoverProps) {
  const { trigger, children, open, className } = props;
  return (
    <span className="relative inline-flex">
      {trigger}
      {open ? (
        <span
          className={cx(
            "absolute left-0 top-full z-[var(--z-popover)] mt-[var(--space-2)] min-w-[var(--size-popover-min-width)] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-2)] shadow-[var(--shadow-raised)]",
            className,
          )}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}

export type TooltipProps = {
  content: ReactNode;
  children: ReactNode;
};

export function Tooltip(props: TooltipProps) {
  const { content, children } = props;
  return (
    <span className="group relative inline-flex">
      {children}
      <span className="pointer-events-none absolute bottom-full left-1/2 z-[var(--z-overlay)] mb-[var(--space-2)] hidden -translate-x-1/2 whitespace-nowrap rounded-[var(--radius-control)] bg-[var(--color-text-primary)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-caption)] text-[var(--color-text-inverse)] group-hover:block">
        {content}
      </span>
    </span>
  );
}

export type MenuItem = {
  id: string;
  label: ReactNode;
  disabled?: boolean;
  onSelect?: () => void;
};

// Body-portal popover anchored to an external trigger ref. Use when a
// popover must escape its parent overflow context (e.g., a scrollable
// table viewport, a Sheet's stacking context) — the panel paints as a
// fixed-position child of `<body>` and re-anchors against the trigger's
// bounding rect on scroll/resize. Click-outside (capture-phase
// pointerdown) and Escape dismiss; the trigger keeps focus management.
//
// Right-edge alignment is intentional: both production call sites
// (toolbar-style triggers in the right cluster of an indicator bar)
// would run off-screen with left-edge alignment. The panel slides left
// from the trigger's right edge once its width is known; a brief first
// frame may flash at top:0/left:0 with `visibility: hidden` until the
// next layout effect anchors it.
//
// Use the lighter inline `Popover` above when the popover's parent
// doesn't clip and a simple `position: absolute` is enough.
export type BodyPortalPopoverProps = {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  align?: "start" | "end";
  children: ReactNode;
};

export function BodyPortalPopover(props: BodyPortalPopoverProps) {
  const { anchorRef, open, onClose, ariaLabel, align = "end", children } = props;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    function updatePosition() {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      // Right-edge alignment: anchor the panel's right edge to the
      // trigger's right edge so triggers near the page margin don't
      // push the panel off-screen. Falls back to left edge for the
      // first paint, before the panel has measured its own width.
      const panelWidth = panelRef.current?.offsetWidth ?? 0;
      const panelHeight = panelRef.current?.offsetHeight ?? 0;
      const viewportPadding = 8;
      const preferredLeft = align === "end" && panelWidth > 0 ? rect.right - panelWidth : rect.left;
      const maxLeft =
        panelWidth > 0
          ? window.innerWidth - panelWidth - viewportPadding
          : window.innerWidth - viewportPadding;
      const maxTop =
        panelHeight > 0
          ? window.innerHeight - panelHeight - viewportPadding
          : window.innerHeight - viewportPadding;
      const top = Math.max(viewportPadding, Math.min(rect.bottom + 4, maxTop));
      const left = Math.max(viewportPadding, Math.min(preferredLeft, maxLeft));
      setPosition((current) =>
        current?.top === top && current.left === left ? current : { top, left },
      );
    }
    updatePosition();
    // Editors can change size after a property or validation message appears.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePosition);
    if (panelRef.current) observer?.observe(panelRef.current);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open, anchorRef, align]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target)) return;
      const controlledPopupContainsTarget = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>("[aria-controls]") ?? [],
      ).some((control) => {
        const controlledId = control.getAttribute("aria-controls");
        return controlledId ? document.getElementById(controlledId)?.contains(target) : false;
      });
      if (controlledPopupContainsTarget) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    }
    function handleKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      onClose();
    }
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, anchorRef, onClose]);

  if (!open) return null;
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={ariaLabel}
      style={{
        position: "fixed",
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        zIndex: "var(--z-popover)",
        visibility: position ? "visible" : "hidden",
      }}
      className={cx(
        "rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)]",
        "bg-[var(--color-bg-surface)] shadow-[var(--shadow-raised)]",
      )}
    >
      {children}
    </div>,
    document.body,
  );
}

export function DropdownMenu(props: { trigger: ReactNode; items: MenuItem[]; open?: boolean }) {
  const { trigger, items, open } = props;
  return (
    <Popover trigger={trigger} open={open}>
      <div className="flex flex-col gap-[var(--space-1)]">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            onClick={item.onSelect}
            className={cx(
              "rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-1-5)] text-left text-[length:var(--text-body)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-selected)]",
              focusRing,
              item.disabled && "cursor-not-allowed opacity-50",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
    </Popover>
  );
}
