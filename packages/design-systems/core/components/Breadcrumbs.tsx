"use client";

// Breadcrumbs — the trail back up from a page or record that is not a top-level
// destination. Pairs with `PageTabs` and `RecordStack`: the strip carries the
// places you can go, the trail carries the place you came from.
//
// Non-obvious behaviors:
//   - The last entry is the current destination. It is rendered as plain text
//     with `aria-current="page"` (or `"location"` for in-page record paths),
//     never as a link or button.
//   - Separators are `aria-hidden`; a screen reader hears the list structure
//     instead of a run of slashes or chevrons.
//   - Link rendering is delegated via `renderLink` so this leaf never learns
//     what router it is inside. Button-based trails pass `onSelect`.
//   - When `maxVisible` is set and the trail exceeds it, the middle entries
//     collapse into an overflow menu that closes on Escape (without bubbling),
//     on an outside press, and after a choice, shifting left if it would run
//     past the viewport edge.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { ChevronRight, EllipsisHorizontal } from "../icons";
import { Popover } from "./Overlays";
import { cx, focusRing } from "./utils";

export type BreadcrumbEntry = {
  /** Optional stable identity when labels can repeat. */
  id?: string;
  /** The label a reader sees. Name the destination, not the action. */
  label: string;
  /** Optional context shown in the collapsed overflow menu. */
  secondaryLabel?: string;
  /** Where it goes. Omitted on the current page or button-driven trails. */
  href?: string;
};

export type BreadcrumbsProps = {
  entries: ReadonlyArray<BreadcrumbEntry>;
  /**
   * Renders one linked crumb. The consumer owns this so the trail can use the
   * app's router (and keep prefetch, middle-click, and copy-link working)
   * without this component importing one.
   */
  renderLink?: (entry: BreadcrumbEntry & { href: string }) => ReactNode;
  /** Called with the entry index when using button-driven crumbs instead of links. */
  onSelect?: (index: number, entry: BreadcrumbEntry) => void;
  /** Collapse middle crumbs into a menu when `entries.length` exceeds this limit (min 3). */
  maxVisible?: number;
  /** Accessible label for the collapsed overflow trigger. */
  hiddenLabel?: (count: number) => string;
  /** Separator between crumbs. Defaults to `"/"` (use `"chevron"` for record trails). */
  separator?: "slash" | "chevron";
  /** Value for `aria-current` on the trailing crumb. Defaults to `"page"`. */
  currentAria?: "page" | "location";
  /** Render even when only one entry is present. Defaults to `false`. */
  showSingle?: boolean;
  /** Truncate long crumb labels to `--size-record-crumb-max`. */
  truncate?: boolean;
  ariaLabel?: string;
  className?: string;
};

const truncatedCrumbText =
  "max-w-[var(--size-record-crumb-max)] truncate text-[length:var(--text-control-sm)] leading-[var(--leading-body)]";

export function Breadcrumbs(props: BreadcrumbsProps) {
  const {
    entries,
    renderLink,
    onSelect,
    maxVisible,
    hiddenLabel = (count) => `Show ${count} hidden ${count === 1 ? "item" : "items"}`,
    separator = "slash",
    currentAria = "page",
    showSingle = false,
    truncate = false,
    ariaLabel = "Breadcrumb",
    className,
  } = props;

  if (entries.length === 0) return null;
  if (!showSingle && entries.length <= 1) return null;

  const limit =
    maxVisible !== undefined && Number.isFinite(maxVisible)
      ? Math.max(3, Math.trunc(maxVisible))
      : undefined;
  const collapse = limit !== undefined && entries.length > limit;
  // Keep the root, then the last `limit - 2` entries after the overflow menu.
  const tailStart = collapse ? entries.length - (limit - 2) : 1;
  const hidden = collapse ? entries.slice(1, tailStart) : [];

  const items: Array<{ kind: "crumb"; index: number } | { kind: "menu" }> = [
    { kind: "crumb", index: 0 },
  ];
  if (collapse) items.push({ kind: "menu" });
  for (let index = tailStart; index < entries.length; index += 1) {
    items.push({ kind: "crumb", index });
  }

  const gapClass = separator === "chevron" ? "gap-[var(--space-1)]" : "gap-[var(--space-1-5)]";

  return (
    <nav aria-label={ariaLabel} data-breadcrumbs className={cx("min-w-0", className)}>
      <ol
        className={cx(
          "m-0 flex min-w-0 list-none flex-wrap items-center p-0",
          "text-[length:var(--text-control-sm)] leading-[var(--leading-body)]",
          gapClass,
        )}
      >
        {items.map((item, position) => {
          const entry = item.kind === "crumb" ? entries[item.index]! : undefined;
          const isCurrent = item.kind === "crumb" && item.index === entries.length - 1;
          const key =
            item.kind === "menu"
              ? "overflow-menu"
              : `crumb:${entry!.id ?? `${entry!.label}:${entry!.href ?? item.index}`}`;
          return (
            <li key={key} className={cx("flex min-w-0 items-center", gapClass)}>
              {position > 0 ? (
                separator === "chevron" ? (
                  <ChevronRight
                    aria-hidden="true"
                    className="size-[var(--size-icon-xs)] shrink-0 text-[var(--color-text-muted)]"
                  />
                ) : (
                  <span aria-hidden="true" className="text-[var(--color-text-muted)]">
                    /
                  </span>
                )
              ) : null}
              {item.kind === "menu" ? (
                <HiddenCrumbsMenu
                  entries={hidden}
                  label={hiddenLabel(hidden.length)}
                  renderLink={renderLink}
                  onSelect={onSelect ? (offset, chosen) => onSelect(offset + 1, chosen) : undefined}
                />
              ) : isCurrent ? (
                <span
                  aria-current={currentAria}
                  title={truncate ? entry!.label : undefined}
                  className={cx(
                    truncate && truncatedCrumbText,
                    truncate
                      ? "px-[var(--space-1)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]"
                      : "text-[var(--color-text-secondary)]",
                  )}
                >
                  {entry!.label}
                </span>
              ) : entry!.href != null && renderLink ? (
                renderLink({ ...entry!, href: entry!.href })
              ) : onSelect ? (
                <button
                  type="button"
                  title={truncate ? entry!.label : undefined}
                  onClick={() => onSelect(item.index, entry!)}
                  className={cx(
                    truncate && truncatedCrumbText,
                    "rounded-[var(--radius-control)] px-[var(--space-1)] text-[var(--color-text-muted)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]",
                    focusRing,
                  )}
                >
                  {entry!.label}
                </button>
              ) : (
                <span className="text-[var(--color-text-secondary)]">{entry!.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function HiddenCrumbsMenu(props: {
  entries: ReadonlyArray<BreadcrumbEntry>;
  label: string;
  renderLink?: (entry: BreadcrumbEntry & { href: string }) => ReactNode;
  onSelect?: (offset: number, entry: BreadcrumbEntry) => void;
}) {
  const { entries, label, renderLink, onSelect } = props;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>("button, a")?.focus();
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  // Keep the menu inside the viewport. The popover box is the menu's parent.
  useLayoutEffect(() => {
    const box = menuRef.current?.parentElement;
    if (!open || !box) return;
    box.style.transform = "";
    const margin = 8;
    const overflow = box.getBoundingClientRect().right - (window.innerWidth - margin);
    if (overflow > 0) box.style.transform = `translateX(-${overflow}px)`;
  }, [open]);

  function onKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <span ref={rootRef} onKeyDown={onKeyDown} className="inline-flex">
      <Popover
        open={open}
        className="max-w-[calc(100vw-2*var(--space-4))]"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            aria-label={label}
            title={label}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className={cx(
              "inline-flex h-[var(--size-control-xs)] items-center rounded-[var(--radius-control)] px-[var(--space-1)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]",
              focusRing,
            )}
          >
            <EllipsisHorizontal aria-hidden="true" className="size-[var(--size-icon-md)]" />
          </button>
        }
      >
        <div ref={menuRef} data-crumb-menu className="flex flex-col gap-[var(--space-1)]">
          {entries.map((entry, offset) => {
            const key = entry.id ?? `${entry.label}:${entry.href ?? offset}`;
            if (entry.href != null && renderLink) {
              return (
                <div
                  key={key}
                  onClick={() => setOpen(false)}
                  className="grid min-w-0 gap-[var(--space-px)] rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-1-5)] text-left text-[length:var(--text-body)] hover:bg-[var(--color-bg-selected)]"
                >
                  {renderLink({ ...entry, href: entry.href })}
                  {entry.secondaryLabel ? (
                    <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                      {entry.secondaryLabel}
                    </span>
                  ) : null}
                </div>
              );
            }
            if (onSelect) {
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onSelect(offset, entry);
                  }}
                  className={cx(
                    "grid min-w-0 gap-[var(--space-px)] rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-1-5)] text-left text-[length:var(--text-body)] hover:bg-[var(--color-bg-selected)]",
                    focusRing,
                  )}
                >
                  <span className="truncate text-[var(--color-text-primary)]">{entry.label}</span>
                  {entry.secondaryLabel ? (
                    <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                      {entry.secondaryLabel}
                    </span>
                  ) : null}
                </button>
              );
            }
            return (
              <span
                key={key}
                className="truncate px-[var(--space-2)] py-[var(--space-1-5)] text-[length:var(--text-body)] text-[var(--color-text-secondary)]"
              >
                {entry.label}
              </span>
            );
          })}
        </div>
      </Popover>
    </span>
  );
}

/*
 * The class list for a linked crumb, so the consumer's anchor looks right
 * without this component owning the anchor. Same reasoning as `buttonClassName`.
 */
export const breadcrumbLinkClassName = cx(
  "rounded-[var(--radius-control)] text-[var(--color-text-muted)] no-underline",
  "transition-colors hover:text-[var(--color-text-primary)]",
);
