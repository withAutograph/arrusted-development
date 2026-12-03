import { useId, useState, type ReactNode } from "react";

import { Badge, type BadgeTone } from "../../components/Display";
import { Surface } from "../../components/Surface";
import { cx, focusRing } from "../../components/utils";
import { RecordDetailComposition, type RecordDetailSpec } from "../RecordDetailPanel";
import { RecordListDetailLayout } from "../RecordListDetailLayout";
import type { CompositionSpec } from "../spec";
import { AppWorkspace, type AppWorkspaceNavigationItem } from "./AppWorkspace";
import type { WorkspaceEmptyStateSpec } from "./ListWorkspace";

export type ReviewQueueItemSpec = {
  id: string;
  label: string;
  description?: string;
  status?: { label: string; tone?: BadgeTone };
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
  onSelectedItemChange?: (itemId: string) => void;
  className?: string;
};

export function ReviewWorkspace(props: ReviewWorkspaceProps) {
  const detailRegionId = useId();
  const {
    queue,
    queueLabel = "Review queue",
    selectedItemId,
    detail,
    detailSlot,
    emptyState,
    onSelectedItemChange,
    ...workspace
  } = props;
  const [constrainedDetailOpen, setConstrainedDetailOpen] = useState(true);
  const [previousSelectedItemId, setPreviousSelectedItemId] = useState(selectedItemId);
  if (selectedItemId !== previousSelectedItemId) {
    setPreviousSelectedItemId(selectedItemId);
    if (selectedItemId) setConstrainedDetailOpen(true);
  }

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
        backLabel={queueLabel}
        list={
          <Surface
            as="nav"
            appearance="raised"
            aria-label={queueLabel}
            className="min-w-0 overflow-hidden"
          >
            <h2 className="m-0 border-b border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-control-lg)] font-[var(--font-weight-semibold)]">
              {queueLabel}
            </h2>
            <p aria-live="polite" aria-atomic="true" className="sr-only">
              {selectedLabel ? `Selected ${selectedLabel}` : ""}
            </p>
            <ol className="m-0 grid max-h-[min(70vh,720px)] list-none overflow-y-auto p-0">
              {queue.map((item) => {
                const selected = item.id === selectedItemId;
                const content = (
                  <>
                    <span className="flex min-w-0 items-start justify-between gap-[var(--space-2)]">
                      <span className="min-w-0 break-words text-[length:var(--text-body)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                        {item.label}
                      </span>
                      {item.status ? (
                        <Badge tone={item.status.tone} size="xs" className="shrink-0">
                          {item.status.label}
                        </Badge>
                      ) : null}
                    </span>
                    {item.description ? (
                      <span className="break-words text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                        {item.description}
                      </span>
                    ) : null}
                  </>
                );
                const itemClassName = cx(
                  "grid w-full min-w-0 gap-[var(--space-1)] border-0 border-l-2 px-[var(--space-4)] py-[var(--space-3)] text-left",
                  selected
                    ? "border-l-[var(--color-action-primary)] bg-[var(--color-bg-accent-soft)]"
                    : "border-l-transparent bg-transparent",
                );
                return (
                  <li
                    key={item.id}
                    className="border-b border-[var(--color-border-subtle)] last:border-0"
                  >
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
                        className={cx(itemClassName, focusRing, "hover:bg-[var(--color-bg-hover)]")}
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
          </Surface>
        }
        detail={
          <div
            id={detailRegionId}
            role="region"
            aria-label={selectedLabel ? `${selectedLabel} details` : "Review details"}
            className="min-w-0"
          >
            {detailSlot ?? (
              <RecordDetailComposition spec={{ type: "record_detail", config: detail }} />
            )}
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
