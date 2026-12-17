import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { ArrowRight, ChevronLeft, Search, Sparkles, Spinner } from "../icons";
import { cx, focusRing } from "./utils";

export type CommandSurfaceItem = {
  id: string;
  label: string;
  /** Optional secondary line (role, email, model type, path). */
  subtitle?: string;
  /** Section heading used to group items (e.g. "People", "Views", "Actions"). */
  group?: string;
  /** Extra searchable terms not shown in label/subtitle. */
  keywords?: readonly string[];
  /** Optional leading icon or avatar. */
  icon?: ReactNode;
  /** Optional keyboard shortcut hint displayed on the right (e.g. "G P"). */
  shortcut?: string;
  /** Optional inline preview rendered when this item is highlighted. */
  preview?: ReactNode | (() => ReactNode);
  /** Invoked on Enter or click. */
  onSelect: () => void;
  disabled?: boolean;
};

export type CommandSurfaceQueryResult = {
  title?: ReactNode;
  subtitle?: ReactNode;
  content: ReactNode;
  /** Optional primary action triggered by Enter while viewing the query result. */
  primaryAction?: {
    label: string;
    onSelect: () => void;
  };
};

export type CommandSurfaceFooterHint = {
  keys: string;
  label: string;
};

export type CommandSurfaceProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly CommandSurfaceItem[];
  placeholder?: string;
  /** Accessible label for the command dialog. Defaults to "Command menu". */
  ariaLabel?: string;
  /** Optional controlled query string. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** Optional custom item filter. Defaults to case-insensitive substring matching. */
  filter?: (item: CommandSurfaceItem, query: string) => boolean;
  /**
   * Optional dynamic query handler (e.g. local query engine or optional agent/LLM).
   * Not required: CommandSurface works 100% locally over `items` without any API key.
   */
  onSubmitQuery?: (
    query: string,
  ) => Promise<CommandSurfaceQueryResult | null> | CommandSurfaceQueryResult | null;
  /** Label shown for the dynamic query action row. Defaults to "Ask workspace". */
  submitQueryLabel?: string;
  /** Shown when no items match and `onSubmitQuery` is not configured. */
  emptyMessage?: string;
  /** Bind global Cmd+K / Ctrl+K shortcut to toggle open state. Defaults to true. */
  enableShortcut?: boolean;
  /** Optional override for the bottom keyboard hint strip. */
  footerHints?: readonly CommandSurfaceFooterHint[];
  /** Extra classes on the dialog panel. */
  className?: string;
};

function defaultFilter(item: CommandSurfaceItem, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  const haystack = [item.label, item.subtitle, item.group, ...(item.keywords ?? [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return query.split(/\s+/).every((token) => haystack.includes(token));
}

function isEditableRichText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true'], .ProseMirror, [data-rich-text-editor]"));
}

const TABBABLE_SELECTOR = [
  "a[href]:not([tabindex='-1'])",
  "button:not([disabled]):not([tabindex='-1'])",
  "input:not([disabled]):not([type='hidden']):not([tabindex='-1'])",
  "select:not([disabled]):not([tabindex='-1'])",
  "textarea:not([disabled]):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/**
 * Registers the global Cmd+K / Ctrl+K shortcut without hijacking rich-text
 * editors (e.g. RichTextEditor link insertion).
 */
export function useCommandSurfaceShortcut(onToggle: () => void, enabled = true): void {
  const onToggleRef = useRef(onToggle);
  useEffect(() => {
    onToggleRef.current = onToggle;
  }, [onToggle]);

  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "k") return;
      if (isEditableRichText(event.target)) return;
      event.preventDefault();
      onToggleRef.current();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled]);
}

const QUERY_ACTION_ID = "__command-surface-submit-query__";

type GroupedItems = {
  group: string;
  items: CommandSurfaceItem[];
};

export function CommandSurface(props: CommandSurfaceProps) {
  const {
    open,
    onOpenChange,
    items,
    placeholder = "Search records, views, or actions...",
    ariaLabel = "Command menu",
    query: controlledQuery,
    onQueryChange,
    filter = defaultFilter,
    onSubmitQuery,
    submitQueryLabel = "Ask workspace",
    emptyMessage = "No matching records or commands.",
    enableShortcut = true,
    footerHints,
    className,
  } = props;

  const [uncontrolledQuery, setUncontrolledQuery] = useState("");
  const query = controlledQuery ?? uncontrolledQuery;
  const setQuery = useCallback(
    (next: string) => {
      if (controlledQuery === undefined) {
        setUncontrolledQuery(next);
      }
      onQueryChange?.(next);
    },
    [controlledQuery, onQueryChange],
  );

  const [activeId, setActiveId] = useState<string | null>(null);
  const [dynamicResult, setDynamicResult] = useState<CommandSurfaceQueryResult | null>(null);
  const [dynamicLoading, setDynamicLoading] = useState(false);
  const [dynamicError, setDynamicError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const panelRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<Element | null>(null);
  const listboxId = useId();

  useCommandSurfaceShortcut(
    useCallback(() => onOpenChange(!open), [onOpenChange, open]),
    enableShortcut,
  );

  // Capture focus before opening, invalidate any stale async query, and restore focus on close.
  useEffect(() => {
    requestSeqRef.current += 1;
    if (!open) {
      setDynamicLoading(false);
      return;
    }
    previousFocusRef.current = document.activeElement;
    // Reset transient query result state when opening fresh.
    setDynamicResult(null);
    setDynamicError(null);
    setDynamicLoading(false);
    inputRef.current?.focus();
    return () => {
      requestSeqRef.current += 1;
      const prev = previousFocusRef.current;
      if (prev instanceof HTMLElement && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  // Invalidate in-flight dynamic queries and clear stale results if the query
  // changes (including controlled updates).
  useEffect(() => {
    requestSeqRef.current += 1;
    setDynamicLoading(false);
    setDynamicResult(null);
    setDynamicError(null);
  }, [query]);

  const filteredItems = useMemo(
    () => items.filter((item) => filter(item, query)),
    [items, filter, query],
  );

  const grouped = useMemo<GroupedItems[]>(() => {
    const map = new Map<string, CommandSurfaceItem[]>();
    for (const item of filteredItems) {
      const key = item.group ?? "";
      const bucket = map.get(key);
      if (bucket) {
        bucket.push(item);
      } else {
        map.set(key, [item]);
      }
    }
    return Array.from(map.entries()).map(([group, groupItems]) => ({
      group,
      items: groupItems,
    }));
  }, [filteredItems]);

  const trimmedQuery = query.trim();
  const showSubmitQueryRow = Boolean(onSubmitQuery && trimmedQuery.length > 0);

  const navigableIds = useMemo(() => {
    const ids = grouped
      .flatMap((section) => section.items)
      .filter((item) => !item.disabled)
      .map((item) => item.id);
    if (showSubmitQueryRow) {
      ids.push(QUERY_ACTION_ID);
    }
    return ids;
  }, [grouped, showSubmitQueryRow]);

  const resolvedActiveId = useMemo(() => {
    if (activeId && navigableIds.includes(activeId)) {
      return activeId;
    }
    return navigableIds[0] ?? null;
  }, [activeId, navigableIds]);

  useEffect(() => {
    if (!open || dynamicResult || !resolvedActiveId) return;
    const el = document.getElementById(`${listboxId}-${resolvedActiveId}`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, dynamicResult, listboxId, resolvedActiveId]);

  const activeItem = useMemo(
    () => filteredItems.find((item) => item.id === resolvedActiveId) ?? null,
    [filteredItems, resolvedActiveId],
  );

  const hasAnyPreview = useMemo(() => items.some((item) => item.preview !== undefined), [items]);

  const activePreview = useMemo(() => {
    if (!activeItem?.preview) return null;
    return typeof activeItem.preview === "function" ? activeItem.preview() : activeItem.preview;
  }, [activeItem]);

  const runDynamicQuery = useCallback(async () => {
    if (!onSubmitQuery || !trimmedQuery) return;
    const seq = ++requestSeqRef.current;
    setDynamicLoading(true);
    setDynamicError(null);
    try {
      const result = await onSubmitQuery(trimmedQuery);
      if (requestSeqRef.current !== seq) return;
      if (result) {
        setDynamicResult(result);
      } else {
        setDynamicError(`No result for "${trimmedQuery}".`);
      }
    } catch (error) {
      if (requestSeqRef.current !== seq) return;
      setDynamicError(error instanceof Error ? error.message : "Query failed.");
    } finally {
      if (requestSeqRef.current === seq) {
        setDynamicLoading(false);
      }
    }
  }, [onSubmitQuery, trimmedQuery]);

  const selectItem = useCallback(
    (item: CommandSurfaceItem) => {
      if (item.disabled) return;
      requestSeqRef.current += 1;
      setDynamicLoading(false);
      onOpenChange(false);
      item.onSelect();
    },
    [onOpenChange],
  );

  const closeSurface = useCallback(() => {
    requestSeqRef.current += 1;
    setDynamicResult(null);
    setDynamicError(null);
    setDynamicLoading(false);
    onOpenChange(false);
  }, [onOpenChange]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      const panel = panelRef.current;
      if (!panel) return;
      const tabbables = Array.from(panel.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR));
      if (tabbables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = tabbables[0]!;
      const last = tabbables[tabbables.length - 1]!;
      const active = document.activeElement;
      if (!panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      if (dynamicResult) {
        setDynamicResult(null);
        setDynamicError(null);
        requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }
      closeSurface();
      return;
    }

    const fromInput = event.target === inputRef.current;

    if (dynamicResult) {
      if (fromInput && event.key === "Enter" && dynamicResult.primaryAction) {
        event.preventDefault();
        const action = dynamicResult.primaryAction;
        closeSurface();
        action.onSelect();
      }
      return;
    }

    if (!fromInput) {
      return;
    }

    if (event.key === "ArrowDown") {
      if (navigableIds.length === 0) return;
      event.preventDefault();
      const idx = resolvedActiveId ? navigableIds.indexOf(resolvedActiveId) : -1;
      const next = navigableIds[(idx + 1) % navigableIds.length] ?? null;
      setActiveId(next);
      return;
    }

    if (event.key === "ArrowUp") {
      if (navigableIds.length === 0) return;
      event.preventDefault();
      const idx = resolvedActiveId ? navigableIds.indexOf(resolvedActiveId) : 0;
      const next = navigableIds[(idx - 1 + navigableIds.length) % navigableIds.length] ?? null;
      setActiveId(next);
      return;
    }

    if (event.key === "Enter") {
      if (resolvedActiveId === QUERY_ACTION_ID) {
        event.preventDefault();
        void runDynamicQuery();
        return;
      }
      if (activeItem) {
        event.preventDefault();
        selectItem(activeItem);
      }
    }
  };

  if (!open || typeof document === "undefined") {
    return null;
  }

  const resolvedFooterHints: readonly CommandSurfaceFooterHint[] =
    footerHints ??
    (dynamicResult
      ? [
          ...(dynamicResult.primaryAction
            ? [{ keys: "↵", label: dynamicResult.primaryAction.label }]
            : []),
          { keys: "Esc", label: "Back to search" },
        ]
      : [
          { keys: "↑↓", label: "Navigate" },
          { keys: "↵", label: resolvedActiveId === QUERY_ACTION_ID ? submitQueryLabel : "Select" },
          { keys: "Esc", label: "Dismiss" },
        ]);

  const showPreviewPane = !dynamicResult && hasAnyPreview;
  const useWideLayout = hasAnyPreview || Boolean(onSubmitQuery);

  return createPortal(
    <div
      data-command-surface-root
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-[var(--z-overlay)] flex items-start justify-center px-[var(--space-4)] pt-[10vh]"
    >
      {/* Backdrop: dim + subtle blur behind the opaque surface */}
      <button
        type="button"
        aria-label="Close command menu"
        tabIndex={-1}
        onClick={closeSurface}
        className="fixed inset-0 cursor-default border-0 bg-[var(--color-bg-overlay)] backdrop-blur-[2px]"
      />

      {/* Opaque, high-contrast command surface panel (fixed width to prevent jank) */}
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-command-surface-panel
        className={cx(
          "relative z-[1] flex w-full flex-col overflow-hidden rounded-[var(--radius-shell)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-card)]",
          useWideLayout ? "max-w-[var(--size-modal-md)]" : "max-w-[var(--size-modal-sm)]",
          className,
        )}
      >
        {/* Top search bar */}
        <div className="flex items-center gap-[var(--space-3)] border-b border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)]">
          {dynamicResult ? (
            <button
              type="button"
              onClick={() => {
                setDynamicResult(null);
                setDynamicError(null);
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              aria-label="Back to search"
              className={cx(
                "inline-flex h-[var(--size-control-xs)] w-[var(--size-control-xs)] shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]",
                focusRing,
              )}
            >
              <ChevronLeft className="size-[var(--size-icon-md)]" />
            </button>
          ) : (
            <Search
              aria-hidden="true"
              className="size-[var(--size-icon-md)] shrink-0 text-[var(--color-text-muted)]"
            />
          )}

          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={ariaLabel}
            aria-expanded={!dynamicResult}
            aria-controls={listboxId}
            aria-activedescendant={
              !dynamicResult && resolvedActiveId ? `${listboxId}-${resolvedActiveId}` : undefined
            }
            aria-autocomplete="list"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (dynamicResult) setDynamicResult(null);
              if (dynamicError) setDynamicError(null);
            }}
            placeholder={placeholder}
            // The dialog itself is the active search surface; suppress the
            // global `:focus-visible` box outline inside the header bar.
            style={{ outline: "none" }}
            className="min-w-0 flex-1 border-0 bg-transparent text-[length:var(--text-body)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]"
          />

          {dynamicLoading ? (
            <Spinner
              aria-label="Loading query"
              className="size-[var(--size-icon-md)] shrink-0 text-[var(--color-action-primary)] motion-safe:animate-spin"
            />
          ) : (
            <kbd className="hidden rounded-[var(--radius-ui-xs)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-[var(--space-1-5)] py-[var(--space-0-5)] font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] text-[var(--color-text-muted)] sm:inline-flex">
              ⌘K
            </kbd>
          )}
        </div>

        {/* Body: either resolved dynamic query view or split/single command list */}
        {dynamicResult ? (
          <div
            data-command-surface-result
            className="h-[380px] max-h-[60vh] overflow-auto p-[var(--space-5)]"
          >
            {dynamicResult.title ? (
              <div className="mb-[var(--space-3)]">
                <h2 className="m-0 text-[length:var(--text-title)] font-[var(--font-weight-semibold)] tracking-[var(--tracking-ui-tight)] text-[var(--color-text-primary)]">
                  {dynamicResult.title}
                </h2>
                {dynamicResult.subtitle ? (
                  <p className="mt-[var(--space-0-5)] mb-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                    {dynamicResult.subtitle}
                  </p>
                ) : null}
              </div>
            ) : null}
            {dynamicResult.content}
          </div>
        ) : (
          <div
            className={cx(
              "grid min-h-0",
              showPreviewPane
                ? "h-[380px] max-h-[60vh] grid-cols-1 min-[560px]:grid-cols-[minmax(0,0.95fr)_minmax(0,1.2fr)]"
                : "max-h-[60vh] grid-cols-1",
            )}
          >
            {/* Results list */}
            <div
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              className={cx(
                "h-full overflow-y-auto p-[var(--space-2)]",
                showPreviewPane &&
                  "min-[560px]:border-r min-[560px]:border-[var(--color-border-subtle)]",
              )}
            >
              {dynamicError ? (
                <div
                  role="alert"
                  className="mb-[var(--space-2)] rounded-[var(--radius-control)] bg-[var(--color-status-danger-bg)] px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-caption)] text-[var(--color-status-danger-ink)]"
                >
                  {dynamicError}
                </div>
              ) : null}

              {filteredItems.length === 0 && !showSubmitQueryRow ? (
                <div className="px-[var(--space-3)] py-[var(--space-8)] text-center text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
                  {emptyMessage}
                </div>
              ) : (
                <div className="flex flex-col gap-[var(--space-2)]">
                  {grouped.map((section) => (
                    <div
                      key={section.group || "__ungrouped__"}
                      role="group"
                      aria-label={section.group || undefined}
                    >
                      {section.group ? (
                        <div className="px-[var(--space-2-5)] py-[var(--space-1)] text-[length:var(--text-micro)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
                          {section.group}
                        </div>
                      ) : null}
                      <div className="flex flex-col gap-[var(--space-0-5)]">
                        {section.items.map((item) => {
                          const isActive = item.id === resolvedActiveId;
                          return (
                            <button
                              key={item.id}
                              id={`${listboxId}-${item.id}`}
                              type="button"
                              role="option"
                              tabIndex={-1}
                              aria-selected={isActive}
                              disabled={item.disabled}
                              data-command-item={item.id}
                              data-active={isActive ? "true" : "false"}
                              onMouseEnter={() => {
                                if (!item.disabled) setActiveId(item.id);
                              }}
                              onClick={() => selectItem(item)}
                              className={cx(
                                "flex w-full items-center gap-[var(--space-2-5)] rounded-[var(--radius-control)] px-[var(--space-2-5)] py-[var(--space-2)] text-left transition-colors duration-[var(--duration-fast)]",
                                isActive
                                  ? "bg-[var(--color-bg-selected)] text-[var(--color-text-primary)]"
                                  : "bg-transparent text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)]",
                                item.disabled && "cursor-not-allowed opacity-50",
                              )}
                            >
                              {item.icon ? (
                                <span className="flex size-[var(--size-icon-lg)] shrink-0 items-center justify-center text-[var(--color-text-muted)]">
                                  {item.icon}
                                </span>
                              ) : null}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)]">
                                  {item.label}
                                </span>
                                {item.subtitle ? (
                                  <span className="block truncate text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                                    {item.subtitle}
                                  </span>
                                ) : null}
                              </span>
                              {item.shortcut ? (
                                <kbd className="shrink-0 rounded-[var(--radius-ui-xs)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-1-5)] py-[var(--space-0-5)] font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] text-[var(--color-text-muted)]">
                                  {item.shortcut}
                                </kbd>
                              ) : isActive && item.preview ? (
                                <ArrowRight
                                  aria-hidden="true"
                                  className="size-[var(--size-icon-sm)] shrink-0 text-[var(--color-action-primary)]"
                                />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {showSubmitQueryRow ? (
                    <div className="border-t border-[var(--color-border-subtle)] pt-[var(--space-2)]">
                      <button
                        id={`${listboxId}-${QUERY_ACTION_ID}`}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={resolvedActiveId === QUERY_ACTION_ID}
                        data-command-submit-query
                        onMouseEnter={() => setActiveId(QUERY_ACTION_ID)}
                        onClick={() => void runDynamicQuery()}
                        className={cx(
                          "flex w-full items-center gap-[var(--space-2-5)] rounded-[var(--radius-control)] px-[var(--space-2-5)] py-[var(--space-2)] text-left transition-colors duration-[var(--duration-fast)]",
                          resolvedActiveId === QUERY_ACTION_ID
                            ? "bg-[var(--color-bg-selected)] text-[var(--color-action-primary-ink)]"
                            : "text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]",
                        )}
                      >
                        <Sparkles
                          aria-hidden="true"
                          className="size-[var(--size-icon-md)] shrink-0 text-[var(--color-action-primary)]"
                        />
                        <span className="min-w-0 flex-1 truncate text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)]">
                          {submitQueryLabel}: &ldquo;{trimmedQuery}&rdquo;
                        </span>
                        <ArrowRight
                          aria-hidden="true"
                          className="size-[var(--size-icon-sm)] shrink-0 text-[var(--color-text-muted)]"
                        />
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {/* Inline live preview pane (Spotlight / dynamic UI) */}
            {showPreviewPane ? (
              <div
                data-command-surface-preview
                className="hidden h-full overflow-y-auto bg-[var(--color-bg-subtle)] p-[var(--space-4)] min-[560px]:block"
              >
                {activePreview ? (
                  activePreview
                ) : resolvedActiveId === QUERY_ACTION_ID ? (
                  <div className="flex h-full flex-col items-start justify-center gap-[var(--space-2)] text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)]">
                    <div className="inline-flex items-center gap-[var(--space-2)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                      <Sparkles className="size-[var(--size-icon-md)] text-[var(--color-action-primary)]" />
                      <span>{submitQueryLabel}</span>
                    </div>
                    <p className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                      Press <strong className="text-[var(--color-text-primary)]">↵</strong> to run
                      &ldquo;{trimmedQuery}&rdquo; and render the result inline.
                    </p>
                  </div>
                ) : activeItem ? (
                  <div className="flex h-full flex-col justify-between gap-[var(--space-4)]">
                    <div className="flex flex-col gap-[var(--space-2)]">
                      <div className="flex items-center gap-[var(--space-2-5)]">
                        {activeItem.icon ? (
                          <span className="flex size-[var(--size-control-sm)] shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] text-[var(--color-text-secondary)]">
                            {activeItem.icon}
                          </span>
                        ) : null}
                        <div className="min-w-0">
                          <div className="truncate text-[length:var(--text-title)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                            {activeItem.label}
                          </div>
                          {activeItem.group ? (
                            <div className="text-[length:var(--text-micro)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
                              {activeItem.group}
                            </div>
                          ) : null}
                        </div>
                      </div>
                      {activeItem.subtitle ? (
                        <p className="m-0 text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)]">
                          {activeItem.subtitle}
                        </p>
                      ) : null}
                    </div>
                    <div className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                      Press <strong className="text-[var(--color-text-primary)]">↵</strong> to open
                      {activeItem.shortcut ? ` (${activeItem.shortcut})` : ""}.
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                    Select an item to preview
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* Footer keyboard hints */}
        <footer className="flex flex-wrap items-center justify-between gap-[var(--space-3)] border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
          <div className="flex flex-wrap items-center gap-[var(--space-4)]">
            {resolvedFooterHints.map((hint) => (
              <span
                key={`${hint.keys}-${hint.label}`}
                className="inline-flex items-center gap-[var(--space-1-5)]"
              >
                <kbd className="rounded-[var(--radius-ui-xs)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-1-5)] py-[var(--space-0-5)] font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] text-[var(--color-text-secondary)]">
                  {hint.keys}
                </kbd>
                <span>{hint.label}</span>
              </span>
            ))}
          </div>
          {dynamicResult?.primaryAction ? (
            <button
              type="button"
              onClick={() => {
                const action = dynamicResult.primaryAction!;
                closeSurface();
                action.onSelect();
              }}
              className={cx(
                "rounded-[var(--radius-control)] bg-[var(--color-action-primary)] px-[var(--space-2-5)] py-[var(--space-1)] text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-text-inverse)] hover:bg-[var(--color-action-primary-hover)]",
                focusRing,
              )}
            >
              {dynamicResult.primaryAction.label}
            </button>
          ) : null}
        </footer>
      </section>
    </div>,
    document.body,
  );
}
