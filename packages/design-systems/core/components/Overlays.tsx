import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { Close } from "../icons";
import { firstTabbable, useFocusTrap } from "./focus-trap";
import { hasOpenPopup } from "./modal-stack";
import { SkeletonText } from "./Skeleton";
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

export type PopoverProps = {
  trigger: ReactNode;
  children: ReactNode;
  open?: boolean;
  /** Enables dismissal requests on Escape and pointerdown outside the popover. */
  onOpenChange?: (open: boolean) => void;
  /** The trigger edge the panel lines up with. Use "end" near the right edge. */
  align?: "start" | "end";
  className?: string;
};

function containsPopupTarget(panel: HTMLElement, target: Node): boolean {
  if (panel.contains(target)) return true;
  return Array.from(panel.querySelectorAll("[aria-controls]")).some((control) => {
    const id = control.getAttribute("aria-controls");
    return id ? panel.ownerDocument.getElementById(id)?.contains(target) : false;
  });
}

export function Popover(props: PopoverProps) {
  const { trigger, children, open, onOpenChange, align = "start", className } = props;
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const panel = panelRef.current;
    if (!open || !onOpenChange || !root || !panel) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || root.contains(target) || containsPopupTarget(panel, target))
        return;
      onOpenChange(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasOpenPopup(panel)) return;
      event.preventDefault();
      if (panel.contains(document.activeElement)) {
        const focusTarget = firstTabbable(root);
        if (focusTarget && !panel.contains(focusTarget)) focusTarget.focus({ preventScroll: true });
      }
      onOpenChange(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onOpenChange]);

  return (
    <span ref={rootRef} className="relative inline-flex">
      {trigger}
      {open ? (
        <span
          ref={panelRef}
          data-origin={align === "end" ? "top-right" : "top-left"}
          className={cx(
            align === "end" ? "right-0" : "left-0",
            "ds-popover-enter absolute top-full z-[var(--z-popover)] mt-[var(--space-2)] min-w-[var(--size-popover-min-width)] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-2)] shadow-[var(--shadow-raised)]",
            className,
          )}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}

const TOOLTIP_OPEN_DELAY_MS = 250;
const TOOLTIP_WARM_WINDOW_MS = 400;
let lastTooltipClosedAt = 0;

export type TooltipProps = {
  content: ReactNode;
  children: ReactNode;
};

function matchesFocusVisible(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  try {
    return target.matches(":focus-visible");
  } catch {
    return true;
  }
}

export function Tooltip(props: TooltipProps) {
  const { content, children } = props;
  const tooltipId = useId();
  const anchorRef = useRef<Element | null>(null);
  const panelRef = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<Element | null>(null);
  const open = host !== null;
  const [instant, setInstant] = useState(false);
  const pointerOverRef = useRef(false);
  const focusVisibleRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const show = (immediate?: boolean) => {
    if (open) return;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // A modal dialog occupies the browser top layer, above any body portal.
    const target = anchorRef.current?.closest("dialog") ?? document.body;
    const warm = immediate || Date.now() - lastTooltipClosedAt < TOOLTIP_WARM_WINDOW_MS;
    if (warm) {
      setInstant(true);
      setHost(target);
      return;
    }
    setInstant(false);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setHost(target);
    }, TOOLTIP_OPEN_DELAY_MS);
  };

  const hide = (force?: boolean) => {
    if (!force && (pointerOverRef.current || focusVisibleRef.current)) return;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (open) {
      lastTooltipClosedAt = Date.now();
    }
    setHost(null);
  };

  const position = usePortalPosition(open, anchorRef, panelRef, "center");
  // A hover trigger need not have focus when the user presses Escape.
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") {
        // Claim this press before the containing dialog or popover handles it.
        event.preventDefault();
        lastTooltipClosedAt = Date.now();
        setHost(null);
      }
    }
    // Scrolling can clip a focused trigger without blurring it.
    const visibility =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry && !entry.isIntersecting) setHost(null);
          });
    if (anchorRef.current) visibility?.observe(anchorRef.current);
    document.addEventListener("keydown", dismiss, true);
    return () => {
      visibility?.disconnect();
      document.removeEventListener("keydown", dismiss, true);
    };
  }, [open]);

  // Native elements can carry the handlers themselves, preserving grid/flex
  // sizing. Text and components that may not forward events need an anchor.
  const child = isValidElement<HTMLAttributes<Element>>(children) ? children : null;
  const description = cx(child?.props["aria-describedby"], open && tooltipId) || undefined;
  const trigger: ReactElement<HTMLAttributes<Element>> =
    child && typeof child.type === "string" ? (
      child
    ) : (
      <span className="inline-flex">
        {child ? cloneElement(child, { "aria-describedby": description }) : children}
      </span>
    );
  const original = trigger.props;
  return (
    <>
      {cloneElement<HTMLAttributes<Element>>(trigger, {
        "aria-describedby": description,
        onPointerEnter(event) {
          original.onPointerEnter?.(event);
          if (event.pointerType === "touch") return;
          anchorRef.current = event.currentTarget;
          pointerOverRef.current = true;
          show();
        },
        onPointerLeave(event) {
          original.onPointerLeave?.(event);
          if (event.pointerType === "touch") return;
          pointerOverRef.current = false;
          hide();
        },
        onFocus(event) {
          original.onFocus?.(event);
          if (!matchesFocusVisible(event.target)) return;
          anchorRef.current = event.currentTarget;
          focusVisibleRef.current = true;
          show(true);
        },
        onBlur(event) {
          original.onBlur?.(event);
          focusVisibleRef.current = false;
          hide();
        },
        onKeyDown(event) {
          original.onKeyDown?.(event);
          if (event.key === "Escape") hide(true);
        },
      })}
      {host &&
        createPortal(
          <span
            ref={panelRef}
            id={tooltipId}
            role="tooltip"
            data-open={position ? "true" : "false"}
            data-instant={instant ? "true" : "false"}
            style={{
              position: "fixed",
              top: position?.top ?? 0,
              left: position?.left ?? 0,
              zIndex: position?.inDialog ? "calc(var(--z-overlay) + 1)" : "var(--z-overlay)",
            }}
            className="ds-tooltip-surface pointer-events-none box-border w-max max-w-[calc(100vw-16px)] [overflow-wrap:anywhere] rounded-[var(--radius-control)] bg-[var(--color-text-primary)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-caption)] text-[var(--color-text-inverse)] shadow-[var(--shadow-subtle)]"
          >
            {content}
          </span>,
          host,
        )}
    </>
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
  id?: string;
  /** Moves focus to the panel when it opens. */
  focusOnOpen?: boolean;
  align?: "start" | "end";
  children: ReactNode;
};

function usePortalPosition(
  open: boolean,
  anchorRef: RefObject<Element | null>,
  panelRef: RefObject<HTMLElement | null>,
  align: "start" | "end" | "center",
) {
  const [position, setPosition] = useState<{ top: number; left: number; inDialog: boolean } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    function updatePosition() {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const panelWidth = panelRef.current?.offsetWidth ?? 0;
      const panelHeight = panelRef.current?.offsetHeight ?? 0;
      const viewportPadding = 8;
      const centered = align === "center";
      const preferredLeft = centered
        ? (rect.left + rect.right - panelWidth) / 2
        : align === "end" && panelWidth > 0
          ? rect.right - panelWidth
          : rect.left;
      const maxLeft =
        panelWidth > 0
          ? window.innerWidth - panelWidth - viewportPadding
          : window.innerWidth - viewportPadding;
      const maxTop =
        panelHeight > 0
          ? window.innerHeight - panelHeight - viewportPadding
          : window.innerHeight - viewportPadding;
      const above = rect.top - panelHeight - 6;
      const preferredTop = centered && above >= viewportPadding ? above : rect.bottom + 6;
      const top = Math.max(viewportPadding, Math.min(preferredTop, maxTop));
      // Tooltip motion translates by half its width around the center point.
      const left =
        Math.max(viewportPadding, Math.min(preferredLeft, maxLeft)) +
        (centered ? panelWidth / 2 : 0);
      const inDialog = Boolean(anchor.closest("dialog, [role='dialog'], [role='alertdialog']"));
      setPosition((current) =>
        current?.top === top && current.left === left && current.inDialog === inDialog
          ? current
          : { top, left, inDialog },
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
  }, [open, anchorRef, panelRef, align]);

  return position;
}

export function BodyPortalPopover(props: BodyPortalPopoverProps) {
  const { anchorRef, open, onClose, ariaLabel, id, focusOnOpen, align = "end", children } = props;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const position = usePortalPosition(open, anchorRef, panelRef, align);
  const positioned = position !== null;
  useLayoutEffect(() => {
    if (open && positioned && focusOnOpen) panelRef.current?.focus({ preventScroll: true });
  }, [open, positioned, focusOnOpen]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchorRef.current?.contains(target)) return;
      if (panelRef.current && containsPopupTarget(panelRef.current, target)) return;
      onClose();
    }
    function handleKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (panelRef.current && hasOpenPopup(panelRef.current)) return;
      if (focusOnOpen) event.preventDefault();
      onClose();
    }
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, anchorRef, focusOnOpen, onClose]);

  if (!open) return null;
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role="dialog"
      aria-label={ariaLabel}
      tabIndex={focusOnOpen ? -1 : undefined}
      data-origin={align === "end" ? "top-right" : "top-left"}
      style={{
        position: "fixed",
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        zIndex: position?.inDialog ? "calc(var(--z-overlay) + 1)" : "var(--z-popover)",
        visibility: position ? "visible" : "hidden",
      }}
      className={cx(
        position && "ds-popover-enter",
        "rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)]",
        "bg-[var(--color-bg-surface)] shadow-[var(--shadow-raised)]",
      )}
    >
      {children}
    </div>,
    document.body,
  );
}

export type ExplainedValueProps = {
  /** Names the explanation and describes what activating the value does. */
  label: string;
  children: ReactNode;
  /** An async loader runs when the explanation opens. */
  content: ReactNode | (() => Promise<ReactNode>);
};

export function ExplainedValue({ label, children, content }: ExplainedValueProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    anchorRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-describedby={`${panelId}-description`}
        className={cx(
          "inline cursor-pointer border-0 bg-transparent p-0 text-inherit underline decoration-dotted underline-offset-4",
          focusRing,
        )}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {children}
      </button>
      <span id={`${panelId}-description`} hidden>
        {label}
      </span>
      <BodyPortalPopover
        id={panelId}
        anchorRef={anchorRef}
        open={open}
        onClose={close}
        ariaLabel={label}
        align="start"
        focusOnOpen
      >
        <div className="max-h-[calc(100dvh-18px)] max-w-[min(var(--size-modal-sm),calc(100dvw-18px))] overflow-auto p-[var(--space-3)] text-[length:var(--text-body)] [overflow-wrap:anywhere]">
          {typeof content === "function" ? <LazyExplanation load={content} /> : content}
        </div>
      </BodyPortalPopover>
    </>
  );
}

type ExplanationResult = { state: "ready"; content: ReactNode } | { state: "error" };

function LazyExplanation({ load }: { load: () => Promise<ReactNode> }) {
  // This panel remounts on open. Inline loaders can change on every parent render.
  const [loadOnOpen] = useState(() => load);
  const [value, setValue] = useState<ExplanationResult>();

  useEffect(() => {
    let active = true;
    async function resolve() {
      try {
        const content = await loadOnOpen();
        if (active) setValue({ state: "ready", content });
      } catch {
        if (active) setValue({ state: "error" });
      }
    }
    // Let a discarded effect (including Strict Mode's setup check) clean up
    // before starting a request.
    queueMicrotask(() => {
      if (active) void resolve();
    });
    return () => {
      active = false;
    };
  }, [loadOnOpen]);

  if (value?.state === "ready") return value.content;
  if (value?.state === "error") return <p role="alert">Could not load the explanation.</p>;
  return (
    <div role="status" className="w-[var(--size-popover-min-width)] max-w-full">
      <span className="sr-only">Loading explanation…</span>
      <SkeletonText />
    </div>
  );
}

export function DropdownMenu(props: {
  trigger: ReactNode;
  items: MenuItem[];
  open?: boolean;
  align?: PopoverProps["align"];
}) {
  const { trigger, items, open, align } = props;
  return (
    <Popover trigger={trigger} open={open} align={align}>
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
