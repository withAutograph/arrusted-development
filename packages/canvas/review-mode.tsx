import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { InlineBanner, SegmentedControl, ToastProvider, Typography } from "@autograph/components";
import {
  DraftReviewSurface,
  formatEffectiveDate,
  type ColumnSpec,
  useDraftReview,
  type CardRow,
  type DraftReviewController,
  type DraftWithDiff,
  type RelationLabelLookup,
} from "@modules/draft-review";
import { DiffCell } from "@modules/draft-review/components/diff-cell";
import type { ReviewRevisionFieldChange } from "@modules/draft-review/helpers/cards";
import { createLabelIndex, type LabelIndex } from "@autograph/work-session-tools/labels";
import type { FieldValue } from "@contracts";

import type { CanvasClient, CanvasDrafts } from "./client";
import { DraftCardThreads } from "./draft-threads";
import { useRecordNames, type RecordRef } from "./record-names";
import { gridSchema, relationKeys } from "./record-values";
import { recordLabel, type RecordName } from "./thread-popover";
import type { CanvasSession } from "./use-canvas-session";

/** Work on the session's plane, or Review the workspace's saved changes. */
export type CanvasMode = "work" | "review";

/**
 * The host's transport binds the tenant; the module still sends a scope in
 * its request bodies, which the canvas host ignores.
 */
const REVIEW_SCOPE = { appId: "canvas", customerId: "canvas" };
const PUBLISHED_LIMIT = 25;

/**
 * The review module's controller over the host's drafts transport, scoped to
 * the session's models: one card per draft (two drafts touching the same
 * cell never merge): pending drafts, the published changelog and a Rejected
 * tab. With no models on
 * the plane yet, every change is listed. Re-reads when the events stream
 * says published data changed, and on every (re)connect, which may follow a
 * gap in which changes went unheard.
 */
export function useReview(
  client: CanvasClient,
  drafts: CanvasDrafts,
  sessionId: string | undefined,
  modelIds: readonly string[],
  proposal?: { id: number; get: NonNullable<CanvasDrafts["get"]> },
): DraftReviewController {
  const schema = useMemo(
    // Every column a draft may change, retired ones too, labelled by header.
    () => gridSchema(client.definition, (model) => model.fields),
    [client.definition],
  );
  const labels = useMemo(() => createLabelIndex(client.definition), [client.definition]);
  const controller = useDraftReview({
    canCorrectField:
      drafts.supportsCorrection && drafts.canApprove
        ? (modelId, fieldId) => {
            const field = labels.fieldById(labels.modelById(modelId), fieldId);
            return (
              field !== undefined &&
              !field.readOnly &&
              field.lifecycle !== "retired" &&
              field.storage !== "custom"
            );
          }
        : undefined,
    client: drafts.kernel,
    proposal,
    scope: REVIEW_SCOPE,
    schema,
    primaryModel: modelIds[0] ?? client.definition.models[0]?.id ?? "",
    // No change types: no type filter and no type pill.
    defaultChangeTypeId: "",
    publishedLimit: PUBLISHED_LIMIT,
    models: modelIds.length === 0 ? undefined : modelIds,
    cardPerDraft: true,
    // Every Save is a draft: pending and rejected drafts always have their tabs.
    pending: true,
    rejected: true,
    deferHistory: true,
    historyDecisions: drafts.historyDecisions,
    compactActions: true,
  });
  const reload = useRef(controller.reload);
  useLayoutEffect(() => {
    reload.current = controller.reload;
  });
  useEffect(
    () =>
      sessionId === undefined
        ? undefined
        : client.subscribe(sessionId, {
            onRevision: () => {},
            onConnect: () => void reload.current(),
            onData: () => void reload.current(),
          }),
    [client, sessionId],
  );
  return controller;
}

/**
 * The Work/Review toggle, for every member. Review carries the count of
 * pending drafts in scope; without pending drafts to count (an app whose
 * Saves publish straight away) it has none and opens the changelog.
 */
export function ReviewSwitch({
  mode,
  pending,
  onModeChange,
}: {
  mode: CanvasMode;
  /** Pending drafts in scope; null when this app has no drafts. */
  pending: number | null;
  onModeChange: (mode: CanvasMode) => void;
}) {
  const waiting = pending ?? 0;
  return (
    <span className="flex items-center" data-review-switch>
      <SegmentedControl<CanvasMode>
        ariaLabel="Canvas mode"
        options={[
          { value: "work", label: "Work" },
          {
            value: "review",
            label: "Review",
            count: waiting,
            ariaLabel:
              waiting === 0
                ? "Review"
                : `Review, ${waiting} ${waiting === 1 ? "draft" : "drafts"} waiting`,
          },
        ]}
        size="sm"
        value={mode}
        onChange={onModeChange}
      />
    </span>
  );
}

/** The records draft rows change and the records their link values name. */
function reviewRefs(
  labels: LabelIndex,
  entries: readonly (readonly DraftWithDiff[])[],
  corrections: readonly RevisionRow[] | undefined,
): RecordRef[] {
  const refs: RecordRef[] = [];
  function addFieldRefs(
    modelId: string,
    field: Pick<ReviewRevisionFieldChange, "field_id" | "before" | "after">,
  ) {
    const target = labels.fieldById(labels.modelById(modelId), field.field_id)?.target_model;
    if (typeof target !== "string") return;
    for (const value of [field.before, field.after]) {
      if (value?.type === "relation" || value?.type === "relation_list") {
        for (const key of relationKeys(value.value)) refs.push([target, key]);
      }
    }
  }
  for (const list of entries)
    for (const entry of list)
      for (const record of entry.records) {
        refs.push([record.model_id, { type: "record_id", value: record.record_id }]);
        for (const field of record.fields) addFieldRefs(record.model_id, field);
      }
  for (const { edit } of corrections ?? []) {
    refs.push([edit.model_id, { type: "record_id", value: edit.record_id }]);
    addFieldRefs(edit.model_id, edit);
  }
  return refs;
}

type RevisionRow = { edit: ReviewRevisionFieldChange; column: ColumnSpec };

function revisionRows(
  labels: LabelIndex,
  changes: ReadonlyArray<ReviewRevisionFieldChange> | undefined,
): RevisionRow[] | undefined {
  if (changes === undefined) return undefined;
  const rows: RevisionRow[] = [];
  for (const edit of changes) {
    const field = labels.fieldById(labels.modelById(edit.model_id), edit.field_id);
    // A field absent from this definition has no safe standalone renderer.
    if (!field || field.aliasOf || field.type === "json") return undefined;
    for (const [value, audit] of [
      [edit.before, edit.before_enum],
      [edit.after, edit.after_enum],
    ] as const) {
      if (value?.type === "json" || value?.type === "schema_lifecycle") return undefined;
      if (value?.type === "relation" && value.value.type !== "record_id") return undefined;
      if (value?.type === "relation_list" && value.value.some((key) => key.type !== "record_id")) {
        return undefined;
      }
      if (value?.type === "enum" && !audit?.event_label?.trim()) return undefined;
    }
    rows.push({
      edit,
      column: {
        field_id: edit.field_id,
        label: labels.header(edit.model_id, edit.field_id),
        type: field.type as ColumnSpec["type"],
      },
    });
  }
  return rows;
}

/** A related record by name; while names load a placeholder; never its id. */
function relationLabels(labels: LabelIndex, recordName: RecordName): RelationLabelLookup {
  return (fieldId, key, sourceModelId) => {
    const model = sourceModelId === undefined ? undefined : labels.modelById(sourceModelId);
    const target = labels.fieldById(model, fieldId)?.target_model;
    return typeof target === "string"
      ? recordLabel(
          recordName,
          target,
          key.value,
          `a ${labels.modelLabel(target)} record`,
          key.type,
        )
      : "a related record";
  };
}

/**
 * Review mode's surface: the review module's cards, each row naming its
 * record by its title column, each card with the draft's threads and their
 * reply boxes. Every member reads it; only an approver gets Publish, Discard
 * (which asks first and takes an optional note) and Revert.
 */
export function ReviewSurface({
  client,
  drafts,
  session,
  controller,
}: {
  client: CanvasClient;
  drafts: CanvasDrafts;
  session: Pick<CanvasSession, "session" | "generation"> | undefined;
  controller: DraftReviewController;
}) {
  const labels = useMemo(() => createLabelIndex(client.definition), [client.definition]);
  const snapshot = session ? undefined : controller[controller.tab].data[0];
  const hasPrevious = controller.singleProposal && snapshot?.draft.replaces_change_set_id != null;
  const corrections = hasPrevious
    ? revisionRows(labels, snapshot.draft.revision_changes)
    : undefined;
  const recordName = useRecordNames(
    client,
    session,
    reviewRefs(
      labels,
      [controller.drafts.data, controller.published.data, controller.rejected.data],
      corrections,
    ),
    // Another person's draft is named as published, never by the reviewer's staged values.
    // A standalone link has no session generation. A refreshed proposal can
    // rename a record without changing any of its referenced IDs.
    {
      overlay: false,
      snapshot,
    },
  );
  const relationLabel = relationLabels(labels, recordName);
  const replacement = controller.corrections?.replacement;
  return (
    <div className="flex min-h-[var(--space-0)] flex-1 flex-col" data-review-surface>
      {/* A linked proposal shows its successor's link instead. */}
      {session && replacement && controller.tab === "drafts" ? (
        <ReplacementSummary
          key={replacement.id}
          client={client}
          drafts={drafts}
          session={session}
          labels={labels}
          replacement={replacement}
          onDismiss={controller.corrections?.dismissReplacement}
        />
      ) : null}
      {hasPrevious ? (
        <RevisionComparison
          rows={corrections}
          labels={labels}
          recordName={recordName}
          relationLabel={relationLabel}
        />
      ) : null}
      <DraftReviewSurface
        authorLabel={(actorId) => drafts.authorName?.(actorId)}
        controller={controller}
        filterBarTrailing={
          controller.tab === "published" && controller.published.data.length === PUBLISHED_LIMIT ? (
            <Typography variant="body" tone="secondary">
              Latest {PUBLISHED_LIMIT} changes
            </Typography>
          ) : undefined
        }
        emptyStateDrafts={{
          title: "No drafts to review",
          body: "Drafts saved from canvas sessions show here.",
        }}
        emptyStatePublished={{
          title: "No published changes",
          body: "Direct publications and approved proposals show here.",
        }}
        emptyStateRejected={{
          title: "No rejected drafts",
          body: "Rejected drafts show here, with their notes.",
        }}
        readOnly={!drafts.canApprove}
        primaryColumnHeader="Record"
        relationLabel={relationLabel}
        renderCardFooter={(card) =>
          card.kind === "named" ? (
            <DraftCardThreads
              changeSetId={card.change_set_id}
              client={client}
              drafts={drafts}
              session={session}
              snapshot={snapshot}
            />
          ) : null
        }
        renderPrimaryCell={(row) => (
          <RecordCell
            modelLabel={labels.modelLabel(row.model_id)}
            recordName={recordName}
            row={row}
          />
        )}
      />
    </div>
  );
}

/** What the viewer's corrections changed, above the queue that lists the new draft. */
function ReplacementSummary({
  client,
  drafts,
  session,
  labels,
  replacement,
  onDismiss,
}: {
  client: CanvasClient;
  drafts: CanvasDrafts;
  session: Pick<CanvasSession, "session" | "generation">;
  labels: LabelIndex;
  replacement: { id: number; previousId: number };
  onDismiss: (() => void) | undefined;
}) {
  const [changes, setChanges] = useState<ReadonlyArray<ReviewRevisionFieldChange>>();
  useEffect(() => {
    let live = true;
    // Without the comparison the banner still names the replacement.
    drafts.get?.(replacement.id).then(
      (draft) => {
        if (live) setChanges(draft.revision_changes);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [drafts, replacement.id]);
  const rows = revisionRows(labels, changes);
  const recordName = useRecordNames(client, session, reviewRefs(labels, [], rows), {
    overlay: false,
  });
  return (
    <div className="flex flex-col gap-[var(--space-3)] px-[var(--space-6)] pt-[var(--space-3)]">
      <InlineBanner
        tone="success"
        title={`Draft #${replacement.id} replaces draft #${replacement.previousId}`}
        onDismiss={onDismiss}
      />
      {rows ? (
        <RevisionComparison
          rows={rows}
          labels={labels}
          recordName={recordName}
          relationLabel={relationLabels(labels, recordName)}
        />
      ) : null}
    </div>
  );
}

function RevisionComparison({
  rows,
  labels,
  recordName,
  relationLabel,
}: {
  rows: readonly RevisionRow[] | undefined;
  labels: LabelIndex;
  recordName: RecordName;
  relationLabel: RelationLabelLookup;
}) {
  return (
    <section aria-label="Changes from previous version" className="mb-[var(--space-3)]">
      <Typography variant="section-title" className="mb-[var(--space-2)]">
        Changes from previous version
      </Typography>
      {rows === undefined ? (
        <Typography tone="secondary">
          Open the previous version to compare these proposals.
        </Typography>
      ) : rows.length === 0 ? (
        <Typography tone="secondary">The visible field edits are unchanged.</Typography>
      ) : (
        <div
          className="max-h-72 overflow-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)]"
          tabIndex={0}
          role="group"
          aria-label="Field corrections"
        >
          <table className="w-full border-collapse text-left text-[length:var(--text-body)]">
            <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-muted)]">
              <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-[var(--font-weight-medium)]">
                <th scope="col">Record</th>
                <th scope="col">Effective date</th>
                <th scope="col">Field</th>
                <th scope="col">Previous → revised edit</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ edit, column }) => {
                const label: RelationLabelLookup = (fieldId, key) =>
                  relationLabel(fieldId, key, edit.model_id);
                const diffProps = { column, relationLabel: label };
                return (
                  <tr
                    key={`${edit.model_id}:${edit.record_id}:${edit.effective_start}:${edit.field_id}`}
                    className="border-t border-[var(--color-border-subtle)] [&>td]:px-3 [&>td]:py-2 [&>th]:px-3 [&>th]:py-2"
                  >
                    <td>
                      <RecordCell
                        modelLabel={labels.modelLabel(edit.model_id)}
                        recordName={recordName}
                        row={edit}
                      />
                    </td>
                    <td className="whitespace-nowrap">
                      {labels.modelById(edit.model_id)?.temporal === "timeless" ? (
                        "All dates"
                      ) : (
                        <time dateTime={edit.effective_start}>
                          {formatEffectiveDate(edit.effective_start)}
                        </time>
                      )}
                    </td>
                    <th scope="row" className="font-[var(--font-weight-medium)]">
                      {column.label}
                    </th>
                    <td>
                      {edit.before != null && edit.after != null ? (
                        <DiffCell diff={edit} {...diffProps} />
                      ) : (
                        <>
                          <RevisionValue
                            value={edit.before}
                            audit={edit.before_enum}
                            missing="No previous edit"
                            {...diffProps}
                          />
                          {" → "}
                          <RevisionValue
                            value={edit.after}
                            audit={edit.after_enum}
                            missing="Withdrawn"
                            {...diffProps}
                          />
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function RevisionValue({
  audit,
  value,
  missing,
  column,
  relationLabel,
}: {
  audit: ReviewRevisionFieldChange["before_enum"];
  value: FieldValue | null | undefined;
  missing: string;
  column: ColumnSpec;
  relationLabel: RelationLabelLookup;
}) {
  if (value === undefined) return missing;
  if (value === null) return "Cleared";
  return (
    <DiffCell
      diff={{ field_id: column.field_id, before: value, before_enum: audit }}
      column={column}
      relationLabel={relationLabel}
      previousOnly
    />
  );
}

/** A row's record by its title column, with its model's name below. */
function RecordCell({
  row,
  modelLabel,
  recordName,
}: {
  row: Pick<CardRow, "model_id" | "record_id">;
  modelLabel: string;
  recordName: RecordName;
}) {
  const unknown = `A ${modelLabel} outside this view`;
  const name = recordLabel(recordName, row.model_id, row.record_id, unknown);
  return (
    <div className="flex min-w-[var(--space-0)] flex-col" data-record-cell={row.record_id}>
      <span className="truncate font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
        {name}
      </span>
      <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
        {modelLabel}
      </span>
    </div>
  );
}

/** Review a submitted change without opening or subscribing to a private Canvas. */
export function ProposalReview({
  client,
  id,
  href,
}: {
  client: CanvasClient;
  id: number;
  href: (id: number) => string;
}) {
  const drafts = client.drafts;
  if (!drafts?.get) return <p>Proposal links are unavailable in this app.</p>;
  return (
    <ToastProvider>
      <ProposalCard key={id} client={client} drafts={drafts} id={id} get={drafts.get} href={href} />
    </ToastProvider>
  );
}

function ProposalCard({
  client,
  drafts,
  id,
  get,
  href,
}: {
  client: CanvasClient;
  drafts: CanvasDrafts;
  id: number;
  get: NonNullable<CanvasDrafts["get"]>;
  href: (id: number) => string;
}) {
  const controller = useReview(client, drafts, undefined, [], { id, get });
  const proposal = controller[controller.tab].data[0]?.draft;
  const previous = proposal?.replaces_change_set_id;
  // The viewer's own replacement stays reachable when the refresh after it fails.
  const next = proposal?.replaced_by_change_set_id ?? controller.corrections?.replacement?.id;
  return (
    <>
      {previous != null && (
        <p>
          <a href={href(previous)}>View previous version</a>
        </p>
      )}
      {next != null && (
        <p>
          This proposal was replaced. <a href={href(next)}>View its revision</a>
        </p>
      )}
      <ReviewSurface client={client} drafts={drafts} session={undefined} controller={controller} />
    </>
  );
}
