import { useEffect, useRef, type ReactNode } from "react";

import { Button, type ButtonIntent } from "./Button";
import { cx } from "./utils";

export type FloatingDecisionTone = "info" | "success" | "warning" | "danger" | "neutral";

export type FloatingDecisionAction = {
  id: string;
  label: string;
  intent?: ButtonIntent;
  icon?: ReactNode;
  /** Optional visual keyboard hint (e.g. "⌘↵", "E"). */
  shortcut?: string;
  /** When true and `enablePrimaryShortcut` is set, Cmd/Ctrl+Enter triggers this action. */
  isPrimaryShortcut?: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

export type FloatingDecisionBarProps = {
  /** Optional short status phrase (keep concise, e.g. "3 changes"). */
  summary?: ReactNode;
  /** Accent dot tone beside the summary. Defaults to "info". */
  tone?: FloatingDecisionTone;
  /** Ordered list of decision actions rendered in a single compact row. */
  actions: readonly FloatingDecisionAction[];
  /**
   * "sticky" (default) pins the bar cleanly to the bottom of its scrolling
   * container. "fixed" pins it to the viewport bottom. "static" renders inline.
   */
  position?: "sticky" | "fixed" | "static";
  /** Accessible label for the bar region. Defaults to "Decision actions". */
  ariaLabel?: string;
  /**
   * Enable Cmd/Ctrl+Enter to invoke the action marked `isPrimaryShortcut`
   * (or the first `intent="primary"` action). Defaults to false.
   */
  enablePrimaryShortcut?: boolean;
  className?: string;
};

const TONE_DOT: Record<FloatingDecisionTone, string> = {
  info: "bg-[var(--color-action-primary)]",
  success: "bg-[var(--color-status-success)]",
  warning: "bg-[var(--color-status-warning)]",
  danger: "bg-[var(--color-status-danger)]",
  neutral: "bg-[var(--color-text-muted)]",
};

const POSITION_WRAPPER: Record<"sticky" | "fixed" | "static", string> = {
  sticky:
    "sticky bottom-[var(--space-5)] z-[var(--z-popover)] pointer-events-none flex justify-center pt-[var(--space-6)]",
  fixed:
    "fixed inset-x-0 bottom-[var(--space-5)] z-[var(--z-popover)] pointer-events-none flex justify-center px-[var(--space-4)]",
  static: "flex justify-center",
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function isElementVisible(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected) return false;
  let current: HTMLElement | null = element;
  while (current) {
    if (current.hidden || current.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden") return false;
    current = current.parentElement;
  }
  return true;
}

export function FloatingDecisionBar(props: FloatingDecisionBarProps) {
  const {
    summary,
    tone = "info",
    actions,
    position = "sticky",
    ariaLabel = "Decision actions",
    enablePrimaryShortcut = false,
    className,
  } = props;

  const barRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  }, [actions]);

  useEffect(() => {
    if (!enablePrimaryShortcut) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key !== "Enter") return;
      if (isEditableTarget(event.target)) return;
      if (!isElementVisible(barRef.current)) return;
      // When a modal dialog or alertdialog (e.g. ConfirmDialog) is open, suppress
      // background bars while still permitting a bar inside the topmost modal.
      const openModals = document.querySelectorAll<HTMLElement>(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
      );
      if (openModals.length > 0) {
        const topModal = openModals[openModals.length - 1]!;
        if (!barRef.current || !topModal.contains(barRef.current)) return;
      }
      // When focus is inside another decision bar, yield to that focused bar.
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const focusedBar = activeEl?.closest("[data-floating-decision-bar]") ?? null;
      if (focusedBar && focusedBar !== barRef.current) return;
      const primary =
        actionsRef.current.find((a) => a.isPrimaryShortcut) ??
        actionsRef.current.find((a) => a.intent === "primary");
      if (!primary) return;
      event.preventDefault();
      if (primary.disabled || primary.loading) return;
      primary.onClick();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enablePrimaryShortcut]);

  return (
    <div
      data-floating-decision-bar-wrapper
      data-position={position}
      className={POSITION_WRAPPER[position]}
    >
      <div
        ref={barRef}
        role="region"
        aria-label={ariaLabel}
        data-floating-decision-bar
        className={cx(
          "pointer-events-auto inline-flex max-w-full items-center gap-[var(--space-2)] rounded-[var(--radius-pill)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] p-[var(--space-1-5)] text-[var(--color-text-primary)] shadow-[var(--shadow-card)]",
          Boolean(summary) && "pl-[var(--space-3)]",
          className,
        )}
      >
        {summary ? (
          <div className="flex min-w-0 items-center gap-[var(--space-2)] pr-[var(--space-1)]">
            <span
              aria-hidden="true"
              className={cx("size-[6px] shrink-0 rounded-full", TONE_DOT[tone])}
            />
            <span className="truncate whitespace-nowrap text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]">
              {summary}
            </span>
          </div>
        ) : null}

        {actions.length > 0 ? (
          <div className="flex shrink-0 items-center gap-[var(--space-1)]">
            {actions.map((action) => (
              <Button
                key={action.id}
                size="sm"
                intent={action.intent ?? "ghost"}
                leading={action.icon}
                loading={action.loading}
                disabled={action.disabled}
                onClick={action.onClick}
                className="rounded-[var(--radius-pill)]"
                trailing={
                  action.shortcut ? (
                    <kbd
                      className={cx(
                        "hidden rounded-[var(--radius-ui-xs)] px-[var(--space-1)] font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] leading-[var(--leading-micro)] sm:inline-flex",
                        action.intent === "primary" || action.intent === "primary-strong"
                          ? "bg-white/15 text-[var(--color-text-inverse)]"
                          : "text-[var(--color-text-muted)]",
                      )}
                    >
                      {action.shortcut}
                    </kbd>
                  ) : undefined
                }
              >
                {action.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
