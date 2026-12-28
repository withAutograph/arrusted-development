import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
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
    neutral:
      "border-[var(--color-border-subtle)] bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]",
    success:
      "border-[var(--color-status-success)]/20 bg-[var(--color-status-success-bg)] text-[var(--color-status-success-ink)]",
    warning:
      "border-[var(--color-status-warning)]/20 bg-[var(--color-status-warning-bg)] text-[var(--color-status-warning-ink)]",
    danger:
      "border-[var(--color-status-danger)]/20 bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-ink)]",
    info: "border-[var(--color-status-info)]/20 bg-[var(--color-status-info-bg)] text-[var(--color-status-info-ink)]",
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
        "inline-flex items-center whitespace-nowrap rounded-[var(--radius-badge)] border-[length:var(--border-width-default)] font-[var(--font-weight-medium)] [font-variant-numeric:tabular-nums]",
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
export type TabsVariant = "inline" | "full";

/**
 * Derives whitespace-free, collision-free tab and panel DOM IDs from a shared
 * prefix and arbitrary tab identifier.
 */
export function tabDomIds(idPrefix: string, tabId: string): { tabId: string; panelId: string } {
  const safeId = tabId.replace(/[^A-Za-z0-9_-]/g, (ch) => `~${ch.charCodeAt(0).toString(16)}_`);
  return {
    tabId: `${idPrefix}-tab-${safeId}`,
    panelId: `${idPrefix}-panel-${safeId}`,
  };
}

/** Keep each panel mounted so switching tabs preserves unfinished edits. */
export function TabPanel(props: {
  idPrefix: string;
  tabId: string;
  activeTabId: string;
  children: ReactNode;
  className?: string;
}) {
  const ids = tabDomIds(props.idPrefix, props.tabId);
  return (
    <div
      role="tabpanel"
      id={ids.panelId}
      aria-labelledby={ids.tabId}
      hidden={props.activeTabId !== props.tabId}
      style={props.activeTabId !== props.tabId ? { display: "none" } : undefined}
      tabIndex={0}
      className={props.className}
    >
      {props.children}
    </div>
  );
}

/**
 * In-page view switcher. Arrow keys move between tabs and select them, which
 * follows the WAI-ARIA tabs pattern with automatic activation once the
 * controlled `value` confirms. Pair each tab with a panel through `idPrefix`
 * when the switcher controls a region.
 */
export function Tabs(props: {
  items: TabItem[];
  value: string;
  onValueChange: (value: string) => void;
  ariaLabel?: string;
  idPrefix?: string;
  variant?: TabsVariant;
  className?: string;
}) {
  const { items, value, onValueChange, ariaLabel, idPrefix, variant = "inline", className } = props;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocusTabIdRef = useRef<string | null>(null);
  const enabled = items.filter((item) => !item.disabled);
  const activeIndex = items.findIndex((item) => item.id === value);

  useEffect(() => {
    if (pendingFocusTabIdRef.current !== value) return;
    pendingFocusTabIdRef.current = null;
    const confirmedIndex = items.findIndex((item) => item.id === value && !item.disabled);
    if (confirmedIndex >= 0) tabRefs.current[confirmedIndex]?.focus();
  }, [items, value]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key) || enabled.length === 0) return;
    event.preventDefault();
    const focusedTabIndex = tabRefs.current.findIndex(
      (node) => node !== null && node.contains(event.target as Node),
    );
    const focusedItem = focusedTabIndex >= 0 ? items[focusedTabIndex] : undefined;
    const focusedEnabledIndex = focusedItem ? enabled.indexOf(focusedItem) : -1;
    const index =
      focusedEnabledIndex >= 0
        ? focusedEnabledIndex
        : enabled.findIndex((item) => item.id === value);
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
    if (next.id === value) {
      pendingFocusTabIdRef.current = null;
      const destinationIndex = items.findIndex((item) => item.id === next.id && !item.disabled);
      if (destinationIndex >= 0) tabRefs.current[destinationIndex]?.focus();
      onValueChange(next.id);
      return;
    }
    pendingFocusTabIdRef.current = next.id;
    onValueChange(next.id);
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      onKeyDown={move}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          pendingFocusTabIdRef.current = null;
        }
      }}
      className={cx(
        "rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] p-[var(--space-0-5)]",
        variant === "full"
          ? "relative flex w-full min-w-max items-center"
          : "inline-flex max-w-full gap-[var(--space-0-5)] overflow-x-auto",
        className,
      )}
    >
      {variant === "full" && items.length > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-[var(--space-0-5)] left-[var(--space-0-5)] rounded-[var(--radius-control)] bg-[var(--color-bg-surface)] transition-transform duration-200 ease-out motion-reduce:transition-none"
          style={{
            width: `calc((100% - (2 * var(--space-0-5))) / ${items.length})`,
            transform: `translateX(${Math.max(0, activeIndex) * 100}%)`,
          }}
        />
      ) : null}
      {items.map((item, index) => {
        const active = item.id === value;
        const domIds = idPrefix ? tabDomIds(idPrefix, item.id) : undefined;
        return (
          <button
            key={item.id}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            id={domIds?.tabId}
            aria-controls={domIds?.panelId}
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            disabled={item.disabled}
            onClick={() => {
              pendingFocusTabIdRef.current = null;
              onValueChange(item.id);
            }}
            className={cx(
              variant === "full"
                ? "relative min-w-[var(--size-control-lg)] flex-1 rounded-[var(--radius-control)] bg-transparent px-[var(--space-3)] py-[var(--space-2)] text-center text-[length:var(--text-body)] font-[var(--font-weight-semibold)] leading-[var(--leading-body)] transition-colors"
                : "whitespace-nowrap rounded-[calc(var(--radius-control)-2px)] px-[var(--space-3)] py-[var(--space-1)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] leading-[var(--leading-body)] transition-colors duration-[var(--duration-fast)]",
              focusRing,
              variant === "full"
                ? active
                  ? "text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
                : active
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
