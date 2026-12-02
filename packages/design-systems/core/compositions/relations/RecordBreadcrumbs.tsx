// RecordBreadcrumbs: the chain of records the user followed, root first.
//
// Non-obvious behaviors:
//   - Crumbs are buttons, not links. The host owns the URL through the
//     navigator's `onPathChange`, so a crumb only asks for a shorter path.
//   - A path longer than `maxVisible` keeps the root and the last records and
//     moves the middle into a menu. The menu closes on Escape, on an outside
//     press and after a choice. Escape inside the menu stops there, so it does
//     not also close the top panel of a surrounding stack. The menu shifts left
//     when it would run past the viewport edge, which happens on a phone.
//   - The last crumb is the open record. It is plain text with
//     `aria-current="location"`.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { Popover } from "../../components/Overlays";
import { cx, focusRing } from "../../components/utils";
import { ChevronRight, EllipsisHorizontal } from "../../icons";

export type RecordCrumb = {
  id: string;
  title: string;
  /** The kind of record. Shown in the collapsed menu, where context is thin. */
  type?: string;
};

export type RecordBreadcrumbsProps = {
  entries: RecordCrumb[];
  /** Called with the index of the chosen crumb. The host truncates the path. */
  onSelect: (index: number) => void;
  /** The most crumbs to show before the middle collapses. At least 3. */
  maxVisible?: number;
  ariaLabel?: string;
  className?: string;
};

const crumbText =
  "max-w-[var(--size-record-crumb-max)] truncate text-[length:var(--text-control-sm)] leading-[var(--leading-body)]";

export function RecordBreadcrumbs(props: RecordBreadcrumbsProps) {
  const { entries, onSelect, maxVisible = 4, ariaLabel = "Record path", className } = props;
  if (entries.length === 0) return null;

  const limit = Math.max(3, maxVisible);
  const collapse = entries.length > limit;
  // Keep the root, then the last `limit - 2` records after the menu.
  const tailStart = collapse ? entries.length - (limit - 2) : 1;
  const hidden = collapse ? entries.slice(1, tailStart) : [];

  const items: Array<{ kind: "crumb"; index: number } | { kind: "menu" }> = [
    { kind: "crumb", index: 0 },
  ];
  if (collapse) items.push({ kind: "menu" });
  for (let index = tailStart; index < entries.length; index += 1) {
    items.push({ kind: "crumb", index });
  }

  return (
    <nav aria-label={ariaLabel} data-record-breadcrumbs className={cx("min-w-0", className)}>
      <ol className="m-0 flex min-w-0 list-none flex-wrap items-center gap-[var(--space-1)] p-0">
        {items.map((item, position) => (
          <li
            key={item.kind === "menu" ? "menu" : entries[item.index]?.id}
            className="flex min-w-0 items-center gap-[var(--space-1)]"
          >
            {position > 0 ? (
              <ChevronRight
                aria-hidden="true"
                className="size-[var(--size-icon-xs)] shrink-0 text-[var(--color-text-muted)]"
              />
            ) : null}
            {item.kind === "menu" ? (
              <HiddenCrumbsMenu entries={hidden} onSelect={(offset) => onSelect(offset + 1)} />
            ) : (
              <Crumb
                entry={entries[item.index] as RecordCrumb}
                current={item.index === entries.length - 1}
                onSelect={() => onSelect(item.index)}
              />
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Crumb(props: { entry: RecordCrumb; current: boolean; onSelect: () => void }) {
  const { entry, current, onSelect } = props;
  if (current) {
    return (
      <span
        aria-current="location"
        title={entry.title}
        className={cx(
          crumbText,
          "px-[var(--space-1)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]",
        )}
      >
        {entry.title}
      </span>
    );
  }
  return (
    <button
      type="button"
      title={entry.title}
      onClick={onSelect}
      className={cx(
        crumbText,
        "rounded-[var(--radius-control)] px-[var(--space-1)] text-[var(--color-text-muted)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]",
        focusRing,
      )}
    >
      {entry.title}
    </button>
  );
}

function HiddenCrumbsMenu(props: { entries: RecordCrumb[]; onSelect: (offset: number) => void }) {
  const { entries, onSelect } = props;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>("button")?.focus();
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

  const label = `Show ${entries.length} hidden ${entries.length === 1 ? "record" : "records"}`;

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
          {entries.map((entry, offset) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                setOpen(false);
                onSelect(offset);
              }}
              className={cx(
                "grid min-w-0 gap-[var(--space-px)] rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-1-5)] text-left text-[length:var(--text-body)] hover:bg-[var(--color-bg-selected)]",
                focusRing,
              )}
            >
              <span className="truncate text-[var(--color-text-primary)]">{entry.title}</span>
              {entry.type ? (
                <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  {entry.type}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </Popover>
    </span>
  );
}
