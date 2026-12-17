"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useFocusTrap } from "./focus-trap";
import { cx } from "./utils";
import {
  normalizeSearchText,
  rankJumpPaletteResults,
  type SearchMatchGrade,
} from "./jump-palette-search";

export type JumpPaletteModel = {
  /** Model identifier passed to `search` and returned on results. */
  id: string;
  /** Human-readable model label shown as a badge on each result. */
  label: string;
  /** Stored text/text_list/known_aliases field IDs passed to `kernel_data_query`'s `search.fields`. */
  searchFields: readonly string[];
  /** Optional per-model result cap (overrides `limitPerModel`). */
  limit?: number;
};

export type JumpPaletteResult = {
  modelId: string;
  recordId: string;
  label: string;
  subtitle?: string;
  /** Optional model label override; defaults to the matching `JumpPaletteModel.label`. */
  modelLabel?: string;
  /** Additional searchable field values used for cross-model kernel ranking. */
  searchTexts?: readonly string[];
  /** Optional explicit kernel search grade (`0` exact .. `4` fuzzy). */
  matchGrade?: SearchMatchGrade | null;
};

/**
 * Request payload passed to `JumpPaletteProps.search` for each configured model.
 * `search` matches the `{ query, fields }` shape accepted by `kernel_data_query`
 * and `ops.<model>.list({ search })`.
 */
export type JumpPaletteSearchRequest = {
  query: string;
  model: JumpPaletteModel;
  search: {
    query: string;
    fields: readonly string[];
  };
  limit: number;
  signal: AbortSignal;
};

export type JumpPaletteProps = {
  /** Models searched when the user types a query. */
  models: readonly JumpPaletteModel[];
  /**
   * Executes one model search (typically backed by `kernel_data_query`'s `search`
   * clause via `/api/records` or an app data client).
   */
  search: (request: JumpPaletteSearchRequest) => Promise<readonly JumpPaletteResult[]>;
  /** Called when the user selects a result via Enter or click. */
  onNavigate: (result: JumpPaletteResult) => void;
  /** Optional controlled open state. */
  open?: boolean;
  /** Called when open state changes (keyboard shortcut, Escape, backdrop, or selection). */
  onOpenChange?: (open: boolean) => void;
  /** Bind global ⌘K / Ctrl+K shortcut to toggle the palette. Defaults to `true`. */
  shortcut?: boolean;
  /** Disables opening via keyboard shortcut and search execution. */
  disabled?: boolean;
  /** Placeholder shown in the search input. */
  placeholder?: string;
  /** Message shown when a search returns no records. */
  emptyMessage?: string;
  /** Helper prompt shown before the user enters a query. */
  promptMessage?: string;
  /** Debounce delay in milliseconds before firing searches. Defaults to `150`. */
  debounceMs?: number;
  /** Default per-model limit passed to `search`. Defaults to `8`. */
  limitPerModel?: number;
  /** Maximum ranked results displayed across all models. Defaults to `20`. */
  maxResults?: number;
  /** Optional trigger renderer (e.g. a top-nav "Search ⌘K" button). */
  renderTrigger?: (controls: { open: () => void; isOpen: boolean }) => ReactNode;
  className?: string;
};

const MAX_KERNEL_SEARCH_QUERY_LENGTH = 200;

export function JumpPalette({
  models,
  search,
  onNavigate,
  open: controlledOpen,
  onOpenChange,
  shortcut = true,
  disabled = false,
  placeholder = "Jump to a record…",
  emptyMessage = "No matching records.",
  promptMessage = "Type to search across records.",
  debounceMs = 150,
  limitPerModel = 8,
  maxResults = 20,
  renderTrigger,
  className,
}: JumpPaletteProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  // Capture the focused element right before opening so useFocusTrap restores focus on close.
  const [trigger, setTrigger] = useState<Element | null>(() =>
    isOpen && typeof document !== "undefined" ? document.activeElement : null,
  );
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen && typeof document !== "undefined") {
      setTrigger(document.activeElement);
    }
  }

  const [query, setQuery] = useState("");
  const [resultsState, setResultsState] = useState<{
    query: string | null;
    items: JumpPaletteResult[];
    error: string | null;
  }>({ query: null, items: [], error: null });
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef(search);
  const modelsRef = useRef(models);
  const listboxId = useId();

  useEffect(() => {
    searchRef.current = search;
  }, [search]);

  useEffect(() => {
    modelsRef.current = models;
  }, [models]);

  // Stable signature so inline `models={[...]}` literals don't abort in-flight searches on re-render.
  const modelsKey = useMemo(
    () => models.map((m) => `${m.id}:${m.limit ?? ""}:${m.searchFields.join(",")}`).join("|"),
    [models],
  );

  const modelMap = useMemo(() => {
    const byId = new Map<string, JumpPaletteModel>();
    const order = new Map<string, number>();
    models.forEach((model, index) => {
      byId.set(model.id, model);
      order.set(model.id, index);
    });
    return { byId, order };
  }, [models]);

  useFocusTrap(dialogRef, isOpen, {
    onEscape: () => setOpen(false),
    deferEscapeToPopups: false,
    initialFocus: () => inputRef.current,
    returnFocus: () => trigger,
  });

  // Global ⌘K / Ctrl+K shortcut.
  useEffect(() => {
    if (!shortcut || disabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(!isOpen);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [disabled, isOpen, setOpen, shortcut]);

  // Reset transient query state when closed.
  useEffect(() => {
    if (isOpen) return;
    setQuery("");
    setResultsState({ query: null, items: [], error: null });
    setLoading(false);
    setActiveIndex(0);
  }, [isOpen]);

  const trimmedQuery = query.trim().slice(0, MAX_KERNEL_SEARCH_QUERY_LENGTH);
  const hasQuery = normalizeSearchText(trimmedQuery) !== null;

  // Debounced cross-model search backed by `kernel_data_query`'s `search` shape.
  useEffect(() => {
    if (!isOpen || disabled) return;

    if (!hasQuery) {
      setResultsState({ query: null, items: [], error: null });
      setLoading(false);
      setActiveIndex(0);
      return;
    }

    const currentModels = modelsRef.current;
    const searchableModels = currentModels.filter((model) => model.searchFields.length > 0);
    if (searchableModels.length === 0) {
      setResultsState({ query: trimmedQuery, items: [], error: null });
      setLoading(false);
      setActiveIndex(0);
      return;
    }

    const controller = new AbortController();
    // Clear stale results immediately so Enter during debounce never navigates to a prior query.
    setResultsState({ query: null, items: [], error: null });
    setLoading(true);
    setActiveIndex(0);

    const modelOrder = new Map<string, number>();
    currentModels.forEach((model, index) => modelOrder.set(model.id, index));

    const timer = window.setTimeout(
      () => {
        void Promise.allSettled(
          searchableModels.map((model) =>
            searchRef.current({
              query: trimmedQuery,
              model,
              search: {
                query: trimmedQuery,
                fields: model.searchFields.slice(0, 10),
              },
              limit: model.limit ?? limitPerModel,
              signal: controller.signal,
            }),
          ),
        ).then((settled) => {
          if (controller.signal.aborted) return;

          const collected: JumpPaletteResult[] = [];
          let firstError: string | null = null;
          let successCount = 0;

          for (const outcome of settled) {
            if (outcome.status === "fulfilled") {
              successCount += 1;
              collected.push(...outcome.value);
            } else if (firstError === null) {
              firstError =
                outcome.reason instanceof Error
                  ? outcome.reason.message
                  : "Search could not be completed.";
            }
          }

          if (successCount === 0 && firstError !== null) {
            setResultsState({ query: trimmedQuery, items: [], error: firstError });
            setLoading(false);
            setActiveIndex(0);
            return;
          }

          const deduped: JumpPaletteResult[] = [];
          const seen = new Set<string>();
          for (const item of collected) {
            const key = `${item.modelId}:${item.recordId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            deduped.push(item);
          }

          const ranked = rankJumpPaletteResults(deduped, trimmedQuery, modelOrder).slice(
            0,
            Math.max(1, maxResults),
          );
          setResultsState({ query: trimmedQuery, items: ranked, error: null });
          setLoading(false);
          setActiveIndex(0);
        });
      },
      Math.max(0, debounceMs),
    );

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [debounceMs, disabled, hasQuery, isOpen, limitPerModel, maxResults, modelsKey, trimmedQuery]);

  // Only expose results and errors whose query matches the current input.
  const isCurrentResults = resultsState.query === trimmedQuery;
  const results = isCurrentResults ? resultsState.items : [];
  const error = isCurrentResults ? resultsState.error : null;
  const isPending = loading || (hasQuery && !isCurrentResults);

  const selectResult = useCallback(
    (result: JumpPaletteResult) => {
      setOpen(false);
      onNavigate(result);
    },
    [onNavigate, setOpen],
  );

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((current) => (current + 1) % results.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((current) => (current - 1 + results.length) % results.length);
      }
      return;
    }
    if (event.key === "Enter") {
      const selected = results[activeIndex];
      if (selected) {
        event.preventDefault();
        selectResult(selected);
      }
    }
  };

  const activeOptionId =
    results[activeIndex] !== undefined ? `${listboxId}-option-${activeIndex}` : undefined;

  const triggerNode = renderTrigger?.({
    open: () => {
      if (!disabled) setOpen(true);
    },
    isOpen,
  });

  if (!isOpen || typeof document === "undefined") {
    return <>{triggerNode}</>;
  }

  return (
    <>
      {triggerNode}
      {createPortal(
        <div
          className="fixed inset-0 flex items-start justify-center bg-black/35 px-[var(--space-4)] pt-[12vh] font-[family-name:var(--font-ui)]"
          style={{ zIndex: "var(--z-overlay)" }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setOpen(false);
            }
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Jump to record"
            tabIndex={-1}
            style={{ outline: "none" }}
            className={cx(
              "flex w-full max-w-[560px] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-raised)]",
              className,
            )}
          >
            <div className="flex items-center gap-[var(--space-2)] border-b border-[var(--color-border)] px-[var(--space-3)] py-[var(--space-2-5)]">
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-expanded={results.length > 0}
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={activeOptionId}
                aria-label={placeholder}
                placeholder={placeholder}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleInputKeyDown}
                className="w-full bg-transparent text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-disabled)] focus:outline-none"
              />
              <kbd className="shrink-0 rounded-[var(--radius-ui-xs)] border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-[var(--space-1-5)] py-[var(--space-0-5)] font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] text-[var(--color-text-muted)]">
                ESC
              </kbd>
            </div>

            <div className="max-h-[360px] overflow-y-auto py-[var(--space-1)]">
              {!hasQuery ? (
                <div className="px-[var(--space-3)] py-[var(--space-6)] text-center text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  {promptMessage}
                </div>
              ) : error !== null ? (
                <div
                  role="alert"
                  className="px-[var(--space-3)] py-[var(--space-4)] text-center text-[length:var(--text-caption)] text-[var(--color-status-danger-ink)]"
                >
                  {error}
                </div>
              ) : isPending && results.length === 0 ? (
                <div className="px-[var(--space-3)] py-[var(--space-6)] text-center text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  Searching…
                </div>
              ) : results.length === 0 ? (
                <div className="px-[var(--space-3)] py-[var(--space-6)] text-center text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  {emptyMessage}
                </div>
              ) : (
                <ul
                  id={listboxId}
                  role="listbox"
                  aria-label="Search results"
                  className="m-0 list-none p-0"
                >
                  {results.map((result, index) => {
                    const isActive = index === activeIndex;
                    const modelLabel =
                      result.modelLabel ??
                      modelMap.byId.get(result.modelId)?.label ??
                      result.modelId;
                    return (
                      <li
                        key={`${result.modelId}:${result.recordId}`}
                        id={`${listboxId}-option-${index}`}
                        role="option"
                        aria-selected={isActive}
                        onMouseEnter={() => setActiveIndex(index)}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          selectResult(result);
                        }}
                        className={cx(
                          "flex cursor-pointer items-center justify-between gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-2)] text-left transition-colors",
                          isActive
                            ? "bg-[var(--color-bg-selected)] text-[var(--color-text-primary)]"
                            : "hover:bg-[var(--color-bg-hover)]",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[length:var(--text-body)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
                            {result.label}
                          </div>
                          {result.subtitle ? (
                            <div className="truncate text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                              {result.subtitle}
                            </div>
                          ) : null}
                        </div>
                        <span className="shrink-0 rounded-[var(--radius-ui-xs)] border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-[var(--space-1-5)] py-[var(--space-0-5)] text-[length:var(--text-micro)] font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]">
                          {modelLabel}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
