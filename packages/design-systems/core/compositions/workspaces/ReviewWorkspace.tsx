import { useId, useMemo, useState, type ReactNode } from "react";

import { Badge, type BadgeTone } from "../../components/Display";
import { Surface } from "../../components/Surface";
import { cx, focusRing } from "../../components/utils";
import { RecordDetailComposition, type RecordDetailSpec } from "../RecordDetailPanel";
import { RecordListDetailLayout } from "../RecordListDetailLayout";
import type { CompositionSpec } from "../spec";
import { AppWorkspace, type AppWorkspaceNavigationItem } from "./AppWorkspace";
import type { WorkspaceEmptyStateSpec } from "./ListWorkspace";

export type ReviewQueueBucket = "needs_you" | "in_progress" | "closed";
export type ReviewQueuePriority = "high" | "medium" | "low";

export type ReviewQueueItemSpec = {
  id: string;
  label: string;
  description?: string;
  status?: { label: string; tone?: BadgeTone };
  /** Optional decision-inbox bucket for ranked queue filtering. */
  bucket?: ReviewQueueBucket;
  /** Optional priority rank surfaced in the queue list. */
  priority?: ReviewQueuePriority;
  /** Optional author / agent name (e.g. "Codex", "Maya Lin"). */
  author?: string;
  /** Optional relative timestamp (e.g. "4m ago"). */
  updatedAt?: string;
  /** Optional short right-aligned triage cue (e.g. "+$72K/yr", "2 options", "4 titles"). */
  impact?: string;
};

export type ReviewWorkspaceSpec = {
  title: string;
  description?: string;
  queueLabel?: string;
  queue: ReviewQueueItemSpec[];
  selectedItemId?: string;
  detail: RecordDetailSpec;
  emptyState?: WorkspaceEmptyStateSpec;
};

export type ReviewWorkspaceProps = ReviewWorkspaceSpec & {
  actions?: ReactNode;
  navigation?: readonly AppWorkspaceNavigationItem[];
  navigationLabel?: string;
  detailSlot?: ReactNode;
  /** Optional floating decision bar anchored to the bottom of the detail pane. */
  decisionBar?: ReactNode;
  /** Optional controlled active inbox bucket when items specify `bucket`. */
  activeBucket?: ReviewQueueBucket;
  onActiveBucketChange?: (bucket: ReviewQueueBucket) => void;
  onSelectedItemChange?: (itemId: string) => void;
  className?: string;
};

const PRIORITY_DOT: Record<ReviewQueuePriority, { dot: string; label: string }> = {
  high: { dot: "bg-[var(--color-status-danger)]", label: "High" },
  medium: { dot: "bg-[var(--color-status-warning)]", label: "Medium" },
  low: { dot: "bg-[var(--color-text-muted)]", label: "Low" },
};

const PRIORITY_RANK: Record<ReviewQueuePriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function ReviewWorkspace(props: ReviewWorkspaceProps) {
  const detailRegionId = useId();
  const {
    queue,
    queueLabel,
    selectedItemId,
    detail,
    detailSlot,
    decisionBar,
    activeBucket: controlledBucket,
    onActiveBucketChange,
    emptyState,
    onSelectedItemChange,
    ...workspace
  } = props;
  const effectiveQueueLabel = queueLabel ?? "Review queue";
  const [constrainedDetailOpen, setConstrainedDetailOpen] = useState(true);
  const [previousSelectedItemId, setPreviousSelectedItemId] = useState(selectedItemId);
  const [uncontrolledBucket, setUncontrolledBucket] = useState<ReviewQueueBucket>(
    () => queue.find((item) => item.id === selectedItemId)?.bucket ?? "needs_you",
  );

  if (selectedItemId !== previousSelectedItemId) {
    setPreviousSelectedItemId(selectedItemId);
    if (selectedItemId) setConstrainedDetailOpen(true);
    if (controlledBucket === undefined) {
      const selectedItem = queue.find((item) => item.id === selectedItemId);
      if (selectedItem) {
        const selectedBucket = selectedItem.bucket ?? "needs_you";
        if (selectedBucket !== uncontrolledBucket) {
          setUncontrolledBucket(selectedBucket);
        }
      }
    }
  }

  const hasBuckets = useMemo(() => queue.some((item) => item.bucket !== undefined), [queue]);
  const activeBucket = controlledBucket ?? uncontrolledBucket;

  const bucketCounts = useMemo(() => {
    const counts: Record<ReviewQueueBucket, number> = {
      needs_you: 0,
      in_progress: 0,
      closed: 0,
    };
    for (const item of queue) {
      counts[item.bucket ?? "needs_you"] += 1;
    }
    return counts;
  }, [queue]);

  const visibleQueue = useMemo(() => {
    const filtered = hasBuckets
      ? queue.filter((item) => (item.bucket ?? "needs_you") === activeBucket)
      : queue;
    const hasPriority = filtered.some((item) => item.priority !== undefined);
    if (!hasPriority) return filtered;
    return [...filtered].sort((a, b) => {
      const rankA = a.priority ? PRIORITY_RANK[a.priority] : 3;
      const rankB = b.priority ? PRIORITY_RANK[b.priority] : 3;
      return rankA - rankB;
    });
  }, [queue, hasBuckets, activeBucket]);

  const handleBucketChange = (next: ReviewQueueBucket) => {
    if (controlledBucket === undefined) {
      setUncontrolledBucket(next);
    }
    onActiveBucketChange?.(next);
    if (onSelectedItemChange) {
      const nextItems = queue.filter((item) => (item.bucket ?? "needs_you") === next);
      if (nextItems.length > 0 && !nextItems.some((item) => item.id === selectedItemId)) {
        const sorted = [...nextItems].sort((a, b) => {
          const rankA = a.priority ? PRIORITY_RANK[a.priority] : 3;
          const rankB = b.priority ? PRIORITY_RANK[b.priority] : 3;
          return rankA - rankB;
        });
        if (sorted[0]) onSelectedItemChange(sorted[0].id);
      }
    }
  };

  const empty = queue.length === 0;
  const selectedLabel = queue.find((item) => item.id === selectedItemId)?.label;

  return (
    <AppWorkspace
      {...workspace}
      resourceState={
        empty
          ? {
              status: "empty",
              title: emptyState?.title ?? "The queue is clear",
              description:
                emptyState?.description ?? "New items will appear here when they need review.",
            }
          : { status: "ready" }
      }
    >
      <RecordListDetailLayout
        hasSelection={Boolean(selectedItemId && onSelectedItemChange)}
        selectedId={selectedItemId}
        showDetailOnConstrained={constrainedDetailOpen}
        stackOnConstrained={!onSelectedItemChange || !selectedItemId}
        onBack={() => setConstrainedDetailOpen(false)}
        backLabel={effectiveQueueLabel}
        list={
          <Surface
            as="nav"
            appearance="raised"
            aria-label={effectiveQueueLabel}
            className="flex h-full min-h-[420px] min-w-0 flex-col overflow-hidden rounded-[var(--radius-shell)] bg-[var(--color-bg-subtle)]"
          >
            <div
              className={cx(
                "border-b border-[var(--color-border-subtle)] px-[var(--space-4)] pt-[var(--space-3)]",
                hasBuckets ? "pb-0" : "pb-[var(--space-2)]",
              )}
            >
              {!hasBuckets || queueLabel ? (
                <h2 className="m-0 text-[length:var(--text-control-md)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                  {effectiveQueueLabel}
                </h2>
              ) : null}
              {hasBuckets ? (
                <div
                  role="tablist"
                  aria-label="Decision inbox filter"
                  className={cx(
                    "flex items-center gap-[var(--space-4)]",
                    queueLabel && "mt-[var(--space-2)]",
                  )}
                >
                  {(
                    [
                      { value: "needs_you", label: "Needs you", count: bucketCounts.needs_you },
                      {
                        value: "in_progress",
                        label: "In progress",
                        count: bucketCounts.in_progress,
                      },
                      { value: "closed", label: "Closed", count: bucketCounts.closed },
                    ] as const
                  ).map((tab) => {
                    const active = activeBucket === tab.value;
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => handleBucketChange(tab.value)}
                        className={cx(
                          "relative -mb-px inline-flex items-baseline gap-[var(--space-1-5)] border-0 border-b-2 bg-transparent pb-[var(--space-2-5)] text-[length:var(--text-control-sm)] transition-colors duration-[var(--duration-fast)]",
                          active
                            ? "border-b-[var(--color-action-primary)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]"
                            : "border-b-transparent font-[var(--font-weight-medium)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]",
                          focusRing,
                        )}
                      >
                        <span>{tab.label}</span>
                        {tab.count > 0 ? (
                          <span
                            className={cx(
                              "font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] font-[var(--font-weight-medium)] tabular-nums",
                              active && tab.value === "needs_you"
                                ? "text-[var(--color-status-danger-ink)]"
                                : "text-[var(--color-text-muted)]",
                            )}
                          >
                            {tab.count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            <p aria-live="polite" aria-atomic="true" className="sr-only">
              {selectedLabel ? `Selected ${selectedLabel}` : ""}
            </p>
            {visibleQueue.length === 0 ? (
              <div className="px-[var(--space-4)] py-[var(--space-8)] text-center text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
                Nothing in this view.
              </div>
            ) : (
              <ol className="m-0 grid max-h-[min(70vh,720px)] list-none divide-y divide-[var(--color-border-subtle)]/65 overflow-y-auto p-0">
                {visibleQueue.map((item) => {
                  const selected = item.id === selectedItemId;
                  const priorityInfo = item.priority ? PRIORITY_DOT[item.priority] : null;
                  const activeBars =
                    item.priority === "high" ? 3 : item.priority === "medium" ? 2 : 1;
                  const content = (
                    <>
                      <span className="flex min-w-0 items-center justify-between gap-[var(--space-2)]">
                        <span className="flex min-w-0 items-center gap-[var(--space-2-5)]">
                          {priorityInfo ? (
                            <span
                              title={`${priorityInfo.label} priority`}
                              aria-label={`${priorityInfo.label} priority`}
                              className="inline-flex h-[12px] shrink-0 items-end gap-[2px]"
                            >
                              {[5, 8, 11].map((h, barIdx) => (
                                <span
                                  key={h}
                                  style={{ height: `${h}px` }}
                                  className={cx(
                                    "w-[3px] rounded-[1px]",
                                    barIdx < activeBars
                                      ? item.priority === "high"
                                        ? "bg-[var(--color-signal)]"
                                        : "bg-[var(--color-text-secondary)]"
                                      : "bg-[var(--color-border-strong)]",
                                  )}
                                />
                              ))}
                            </span>
                          ) : null}
                          <span className="truncate text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                            {item.label}
                          </span>
                        </span>
                        {item.impact ? (
                          <span className="shrink-0 font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]">
                            {item.impact}
                          </span>
                        ) : item.updatedAt ? (
                          <span className="shrink-0 font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] text-[var(--color-text-muted)]">
                            {item.updatedAt}
                          </span>
                        ) : item.status ? (
                          <Badge tone={item.status.tone} size="xs" className="shrink-0">
                            {item.status.label}
                          </Badge>
                        ) : null}
                      </span>
                      {item.author || item.updatedAt || item.description ? (
                        <span
                          className={cx(
                            "truncate text-[length:var(--text-caption)] text-[var(--color-text-muted)]",
                            priorityInfo && "pl-[22px]",
                          )}
                        >
                          {item.impact
                            ? [item.author, item.updatedAt].filter(Boolean).join(" · ")
                            : [item.author, item.description].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                    </>
                  );
                  const itemClassName = cx(
                    "relative grid w-full min-w-0 gap-[var(--space-0-5)] border-0 px-[var(--space-4)] py-[var(--space-3)] text-left",
                    selected
                      ? "bg-[var(--color-bg-surface)] before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-[var(--color-action-primary)]"
                      : "bg-transparent hover:bg-[var(--color-bg-surface)]/65",
                  );
                  return (
                    <li key={item.id}>
                      {onSelectedItemChange ? (
                        <button
                          type="button"
                          data-record-list-item=""
                          data-record-list-id={item.id}
                          aria-current={selected ? "true" : undefined}
                          aria-pressed={selected}
                          aria-controls={detailRegionId}
                          onClick={() => {
                            setConstrainedDetailOpen(true);
                            onSelectedItemChange(item.id);
                          }}
                          className={cx(itemClassName, focusRing)}
                        >
                          {content}
                        </button>
                      ) : (
                        <div aria-current={selected ? "true" : undefined} className={itemClassName}>
                          {content}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </Surface>
        }
        detail={
          <div
            id={detailRegionId}
            role="region"
            aria-label={selectedLabel ? `${selectedLabel} details` : "Review details"}
            className="relative flex h-full min-w-0 flex-col"
          >
            {detailSlot ?? (
              <RecordDetailComposition spec={{ type: "record_detail", config: detail }} />
            )}
            {decisionBar}
          </div>
        }
      />
    </AppWorkspace>
  );
}

export function ReviewWorkspaceComposition(props: {
  spec: CompositionSpec<"review_workspace", ReviewWorkspaceSpec>;
}) {
  return <ReviewWorkspace {...props.spec.config} />;
}
