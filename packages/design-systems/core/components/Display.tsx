import type { KeyboardEvent, ReactNode } from "react";
import { Surface, type SurfaceAppearance } from "./Surface";
import { cx, focusRing } from "./utils";

export function Divider(props: { className?: string }) {
  return (
    <div
      className={cx(
        "h-[var(--size-divider)] w-full bg-[var(--color-border-subtle)]",
        props.className,
      )}
    />
  );
}

export function Card(props: {
  children: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  appearance?: SurfaceAppearance;
  className?: string;
  bodyClassName?: string;
}) {
  const {
    children,
    title,
    description,
    actions,
    appearance = "outlined",
    className,
    bodyClassName,
  } = props;
  return (
    <Surface as="section" appearance={appearance} className={cx("min-w-0", className)}>
      {title || actions ? (
        <header className="flex items-start justify-between gap-[var(--space-3)] border-b border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)]">
          <div className="grid min-w-0 gap-[var(--space-0-5)]">
            <h3 className="m-0 text-[length:var(--text-control-lg)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]">
              {title}
            </h3>
            {description ? (
              <p className="m-0 text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
                {description}
              </p>
            ) : null}
          </div>
          {actions ? (
            <div className="flex shrink-0 items-center gap-[var(--space-2)]">{actions}</div>
          ) : null}
        </header>
      ) : null}
      <div className={cx("p-[var(--space-4)]", bodyClassName)}>{children}</div>
    </Surface>
  );
}

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info";
export type BadgeVariant = "soft" | "outline";

/*
 * Soft is the default: a tinted fill with the tone's darker ink. The status
 * colors themselves are too light for 12px text on white, so a coloured border
 * with coloured text reads as decoration and fails contrast. Outline stays for
 * dense rows where a fill would compete with selection highlights.
 */
const badgeClass: Record<BadgeVariant, Record<BadgeTone, string>> = {
  soft: {
    neutral: "border-transparent bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]",
    success:
      "border-transparent bg-[var(--color-status-success-bg)] text-[var(--color-status-success-ink)]",
    warning:
      "border-transparent bg-[var(--color-status-warning-bg)] text-[var(--color-status-warning-ink)]",
    danger:
      "border-transparent bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-ink)]",
    info: "border-transparent bg-[var(--color-status-info-bg)] text-[var(--color-status-info-ink)]",
  },
  outline: {
    neutral:
      "border-[var(--color-border-strong)] bg-transparent text-[var(--color-text-secondary)]",
    success:
      "border-[var(--color-status-success)] bg-transparent text-[var(--color-status-success-ink)]",
    warning:
      "border-[var(--color-status-warning)] bg-transparent text-[var(--color-status-warning-ink)]",
    danger:
      "border-[var(--color-status-danger)] bg-transparent text-[var(--color-status-danger-ink)]",
    info: "border-[var(--color-status-info)] bg-transparent text-[var(--color-status-info-ink)]",
  },
};

export function Badge(props: {
  tone?: BadgeTone;
  variant?: BadgeVariant;
  size?: "xs" | "sm";
  children: ReactNode;
  className?: string;
}) {
  const { tone = "neutral", variant = "soft", size = "sm", children, className } = props;
  return (
    <span
      data-badge={variant}
      data-tone={tone}
      className={cx(
        "inline-flex items-center whitespace-nowrap rounded-[var(--radius-pill)] border font-[var(--font-weight-medium)] [font-variant-numeric:tabular-nums]",
        size === "xs"
          ? "px-[var(--space-1-5)] py-[var(--space-px)] text-[length:var(--text-micro)] leading-[var(--leading-badge-xs)]"
          : "px-[var(--space-2)] py-[var(--space-px)] text-[length:var(--text-caption)] leading-[var(--leading-caption)]",
        badgeClass[variant][tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export type TabItem = { id: string; label: ReactNode; disabled?: boolean };

/**
 * In-page view switcher. Arrow keys move between tabs and select them, which
 * follows the WAI-ARIA tabs pattern with automatic activation. Pair each tab
 * with a panel through `idPrefix` when the switcher controls a region.
 */
export function Tabs(props: {
  items: TabItem[];
  value: string;
  onValueChange: (value: string) => void;
  ariaLabel?: string;
  idPrefix?: string;
}) {
  const { items, value, onValueChange, ariaLabel, idPrefix } = props;
  const enabled = items.filter((item) => !item.disabled);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key) || enabled.length === 0) return;
    event.preventDefault();
    const index = enabled.findIndex((item) => item.id === value);
    const last = enabled.length - 1;
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : event.key === "ArrowRight"
            ? index >= last
              ? 0
              : index + 1
            : index <= 0
              ? last
              : index - 1;
    const next = enabled[nextIndex];
    if (!next) return;
    onValueChange(next.id);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[items.indexOf(next)]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={move}
      className="inline-flex max-w-full gap-[var(--space-0-5)] overflow-x-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] p-[var(--space-0-5)]"
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={idPrefix ? `${idPrefix}-tab-${item.id}` : undefined}
            aria-controls={idPrefix ? `${idPrefix}-panel-${item.id}` : undefined}
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onValueChange(item.id)}
            className={cx(
              "whitespace-nowrap rounded-[calc(var(--radius-control)-2px)] px-[var(--space-3)] py-[var(--space-1)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] leading-[var(--leading-body)] transition-colors duration-[var(--duration-fast)]",
              focusRing,
              active
                ? "bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-subtle)]"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]",
              item.disabled && "cursor-not-allowed opacity-50",
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
