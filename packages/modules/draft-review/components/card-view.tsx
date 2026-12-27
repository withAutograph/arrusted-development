// CardView — header + table for one ApprovalCard. The kind switch governs
// the header (actions for one change set) and the row strip (actions for
// distinct single-row change sets grouped by type).
//
// The "primary" cell (leftmost column showing the record identity, e.g.
// HR's avatar + position title) is rendered via an injected
// `renderPrimaryCell(rowKey)` slot — module doesn't know what the primary
// model's display shape is.

import { useEffect, useId, useState, type ReactNode } from "react";

import { Button, ConfirmButton, Modal, TextArea } from "@autograph/components";
import { Check, Close } from "@autograph/icons";
import type { ChangeSetDecision, Field, FieldDiff } from "@contracts";

import {
  formatEffectiveDate,
  type ApprovalCard,
  type CardStatus,
  type CardRow,
  type ColumnSpec,
  type RelationLabelLookup,
  type ReviewReversal,
} from "../helpers/cards";
import {
  cellKey,
  columnKey,
  correctableCells,
  droppedRecords,
  proposedValue,
  recordKey,
  visibleProposal,
  type CorrectionSession,
} from "../helpers/corrections";
import type { ProposalCorrections } from "../hooks/useCorrections";
import type { DraftReviewController, ReviewDecision } from "../index";
import { CorrectionActions, CorrectionInput, CorrectionPanel } from "./correction-controls";
import { DiffCell } from "./diff-cell";

const CARD_STYLE: React.CSSProperties = {
  background: "var(--color-bg-surface)",
  border: "1px solid var(--color-border-subtle)",
  borderRadius: "var(--radius-panel)",
  overflow: "hidden",
};

const HEADER_STYLE: React.CSSProperties = {
  padding: "var(--space-3) var(--space-4)",
  background: "var(--color-bg-subtle)",
  borderBottom: "1px solid var(--color-border-subtle)",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-3)",
  flexWrap: "wrap",
};

const TITLE_BLOCK_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  gap: "var(--space-3)",
  flexWrap: "wrap",
};

const TITLE_STYLE: React.CSSProperties = {
  fontSize: "var(--text-title)",
  fontWeight: "var(--font-weight-semibold)" as React.CSSProperties["fontWeight"],
  color: "var(--color-text-primary)",
};

const META_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--space-2)",
  fontSize: "var(--text-caption)",
  color: "var(--color-text-muted)",
};

const IMPACT_META_STYLE: React.CSSProperties = { ...META_STYLE, flexWrap: "wrap" };

const META_PILL_STYLE: React.CSSProperties = {
  padding: "var(--space-0-5) var(--space-2)",
  background: "var(--color-bg-subtle)",
  border: "1px solid var(--color-border-subtle)",
  borderRadius: "var(--radius-badge)",
  color: "var(--color-text-secondary)",
  fontWeight: "var(--font-weight-medium)" as React.CSSProperties["fontWeight"],
};

const TABLE_STYLE: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "var(--text-body)",
  // Primary column has a min width but no fixed share — wider tables
  // need every column to flex rather than the actions getting clipped.
  tableLayout: "auto",
};

const TH_STYLE: React.CSSProperties = {
  background: "var(--color-bg-surface)",
  padding: "var(--space-2) var(--space-4)",
  textAlign: "left",
  fontSize: "var(--text-micro)",
  color: "var(--color-text-muted)",
  fontWeight: "var(--font-weight-semibold)" as React.CSSProperties["fontWeight"],
  textTransform: "uppercase",
  letterSpacing: "var(--tracking-label)",
  borderBottom: "1px solid var(--color-border-subtle)",
  whiteSpace: "nowrap",
};

const TH_RIGHT_STYLE: React.CSSProperties = { ...TH_STYLE, textAlign: "right" };

const TD_STYLE: React.CSSProperties = {
  padding: "var(--space-3) var(--space-4)",
  borderBottom: "1px solid var(--color-border-subtle)",
  verticalAlign: "middle",
};

const EFFECTIVE_DATE_STYLE: React.CSSProperties = {
  color: "var(--color-text-secondary)",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
};

export type RenderPrimaryCell = (row: CardRow) => ReactNode;

export type RenderDiffCell = (
  field: ColumnSpec,
  diff: FieldDiff | null,
  context?: { operation: "delete" },
) => ReactNode;

// App content under a card's table (e.g. the draft's comment threads).
export type RenderCardFooter = (card: ApprovalCard) => ReactNode;

// A draft author's display name from their actor id, or null when unknown.
export type AuthorLabel = (actorId: string) => string | null | undefined;

const NOTE_STYLE: React.CSSProperties = {
  padding: "var(--space-2) var(--space-4)",
  borderBottom: "1px solid var(--color-border-subtle)",
  fontSize: "var(--text-body)",
  color: "var(--color-text-secondary)",
  lineHeight: "var(--leading-prose)",
};

const decisionOutcome = {
  approved: "Approved",
  discarded: "Rejected",
  replaced: "Replaced",
} as const;
const agentInvolvementLabel = {
  submitted: "Submitted via agent",
  contributed: "Includes agent contributions",
  prior: "Agent involved in an earlier version",
  published: "Published via agent",
} as const;
const DECISION_STYLE: React.CSSProperties = { ...META_STYLE, flexBasis: "100%", flexWrap: "wrap" };
const historyTimeFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

function RecordedDecision({
  decision,
  authorLabel,
}: {
  decision: ChangeSetDecision;
  authorLabel?: AuthorLabel;
}) {
  const actorId = decision.actor_id;
  const name = actorId ? authorLabel?.(actorId)?.trim() : null;
  const displayName = name && name !== actorId ? name : null;
  const time = Date.parse(decision.decided_at);
  const outcome = decisionOutcome[decision.outcome];
  if (!outcome || !Number.isFinite(time)) return null;
  return (
    <div data-recorded-decision style={DECISION_STYLE}>
      <span>
        {displayName ? `${outcome} by ${displayName}` : outcome}
        {actorId && decision.agent_run_id ? " via agent" : null}
      </span>
      <span aria-hidden="true">·</span>
      <time dateTime={decision.decided_at}>{historyTimeFormat.format(time)}</time>
    </div>
  );
}

type DecisionControls = Pick<DraftReviewController, "onDiscard" | "onPublish" | "onRevert"> & {
  pendingDecisions: ReadonlyMap<number, ReviewDecision>;
};

export function CardView(
  props: DecisionControls & {
    card: ApprovalCard;
    renderPrimaryCell: RenderPrimaryCell;
    renderDiffCell?: RenderDiffCell;
    // Header copy for the leftmost column. Module default is "Record"; apps
    // pass their primary-model's display word (e.g. "Position", "Discount").
    primaryColumnHeader?: string;
    relationLabel: RelationLabelLookup;
    renderFooter?: RenderCardFooter;
    authorLabel?: AuthorLabel;
    // Discard opens a dialog with an optional note instead of a second click.
    discardNote?: boolean;
    // Compact ✓/✕ icon buttons with inline confirm and inline one-line reason.
    compactActions?: boolean;
    // No Publish, Discard or Revert: the viewer reads but does not act.
    readOnly?: boolean;
    // Present when the host accepts corrections to pending proposals.
    corrections?: ProposalCorrections;
  },
): ReactNode {
  const { card, corrections } = props;
  // A custom cell renderer may mask a value that an input would reveal.
  const proposal =
    corrections &&
    card.kind === "named" &&
    card.status === "draft" &&
    !props.readOnly &&
    !props.renderDiffCell
      ? card
      : null;
  const session = proposal ? corrections?.sessions.get(proposal.change_set_id) : undefined;
  const cells = proposal && corrections ? correctableCells(proposal, corrections.fieldFor) : null;
  const editing =
    proposal && corrections && session && cells
      ? { id: proposal.change_set_id, session, corrections, cells }
      : undefined;
  // Never fill missing values from the old comparison after a permission change.
  const visible = editing && proposal ? visibleProposal(proposal) : null;
  const incomplete =
    editing &&
    visible &&
    (visible.size !== editing.session.visible.size ||
      [...editing.session.visible].some((key) => !visible.has(key)));
  const isPublished = card.status === "published";
  const reversal = card.kind === "named" ? card.reversal : undefined;
  const ctLabelOnHeader =
    card.kind === "named" && card.change_type_label ? card.change_type_label : null;
  const [discarding, setDiscarding] = useState(false);
  const [approveConfirm, setApproveConfirm] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectFailed, setRejectFailed] = useState(false);
  const pending =
    card.kind === "named" ? props.pendingDecisions.get(card.change_set_id) : undefined;
  const approving = pending === "publish";
  const rejecting = pending === "discard";

  useEffect(() => {
    if (!approveConfirm || approving) return;
    const timer = setTimeout(() => setApproveConfirm(false), 5000);
    return () => clearTimeout(timer);
  }, [approveConfirm, approving]);

  const closeInlineReject = () => {
    setRejectFailed(false);
    setDiscarding(false);
  };
  const author =
    card.kind === "named" && card.author_id ? (props.authorLabel?.(card.author_id) ?? null) : null;
  const decision = card.kind === "named" && card.status !== "draft" ? card.decision : undefined;
  const savedAt =
    card.kind === "named" && card.created_at !== undefined
      ? historyTimeFormat.format(new Date(card.created_at))
      : null;
  const note = card.kind === "named" ? (card.note ?? null) : null;
  // A per-draft card names its author in the title and its models in the meta
  // line; a published one is a change, no longer a draft.
  const title = author ? `${isPublished ? "Change" : "Draft"} by ${author}` : card.title;
  const subject = author ? card.title : null;
  const footer = props.renderFooter?.(card) ?? null;
  const lifecycle = pendingLifecycleLabel(card);

  return (
    <div data-card={card.kind} data-card-status={card.status} style={CARD_STYLE}>
      <div style={HEADER_STYLE}>
        <div style={TITLE_BLOCK_STYLE}>
          <span style={TITLE_STYLE}>{title}</span>
          <div style={lifecycle ? IMPACT_META_STYLE : META_STYLE}>
            {subject ? (
              <>
                <span>{subject}</span>
                <span>·</span>
              </>
            ) : null}
            {ctLabelOnHeader ? (
              <>
                <span style={META_PILL_STYLE}>{ctLabelOnHeader}</span>
                <span>·</span>
              </>
            ) : null}
            <span>{recordsCountLabel(card)}</span>
            {card.kind === "named" && card.agent_involvement ? (
              <>
                <span>·</span>
                <span>{agentInvolvementLabel[card.agent_involvement]}</span>
              </>
            ) : null}
            {lifecycle ? (
              <>
                <span>·</span>
                <span>{lifecycle}</span>
              </>
            ) : null}
            {savedAt ? (
              <>
                <span>·</span>
                <span>{savedAt}</span>
              </>
            ) : null}
            {card.kind === "named" && decision?.outcome !== "replaced" ? (
              <>
                <span>·</span>
                <StatusPillToken status={reversal ?? (card.replaced ? "replaced" : card.status)} />
              </>
            ) : null}
          </div>
          {decision ? (
            <RecordedDecision decision={decision} authorLabel={props.authorLabel} />
          ) : null}
        </div>
        {editing && corrections?.replacement?.previousId === editing.id ? (
          <span>Replaced by draft #{corrections.replacement.id}</span>
        ) : editing && incomplete && !editing.session.retryKey ? (
          <Button
            intent="ghost"
            size="sm"
            disabled={editing.session.submitting}
            onClick={() => editing.corrections.cancel(editing.id)}
          >
            Cancel edits
          </Button>
        ) : editing ? (
          <CorrectionActions
            id={editing.id}
            session={editing.session}
            corrections={editing.corrections}
            size={props.compactActions ? "xs" : "sm"}
          />
        ) : card.kind === "named" ? (
          // Destructive header actions go through ConfirmButton so a
          // stray click can't fire Discard / Publish / Revert without
          // a deliberate second confirm — `cross.popover-dismissal`
          // applies to destructive affordances per the parity rubric.
          // Auto-reverts after 5s of no follow-up click.
          card.status === "rejected" || props.readOnly || reversal ? null : (
            <div className="flex gap-[var(--space-2)]">
              {proposal && cells && cells.size > 0 && !approveConfirm ? (
                <Button
                  intent="secondary"
                  size={props.compactActions ? "xs" : "sm"}
                  disabled={pending !== undefined}
                  onClick={() => {
                    closeInlineReject();
                    corrections?.start(proposal);
                  }}
                >
                  Edit proposal
                </Button>
              ) : null}
              {isPublished ? (
                <ConfirmButton
                  intent="secondary"
                  size="sm"
                  idleLabel="Revert"
                  confirmLabel="Confirm revert?"
                  disabled={pending !== undefined}
                  loading={pending === "revert"}
                  onConfirm={() => props.onRevert(card.change_set_id)}
                />
              ) : props.compactActions ? (
                approveConfirm ? (
                  <div className="flex items-center gap-[var(--space-1-5)]">
                    <span className="text-[length:var(--text-caption)] text-[var(--color-text-secondary)]">
                      Approve?
                    </span>
                    <Button
                      intent="primary"
                      size="xs"
                      autoFocus
                      loading={approving}
                      disabled={pending !== undefined}
                      aria-label="Confirm approve"
                      onClick={async () => {
                        try {
                          const done = await props.onPublish(card.change_set_id);
                          if (done !== false) setApproveConfirm(false);
                        } catch {
                          // Controller reports the failure; keep confirm row open for retry.
                        }
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      intent="ghost"
                      size="xs"
                      disabled={approving}
                      aria-label="Cancel approve"
                      onClick={() => setApproveConfirm(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <>
                    <Button
                      intent="ghost"
                      size="xs"
                      disabled={pending !== undefined}
                      aria-label="Reject draft"
                      title="Reject draft"
                      onClick={() => {
                        setApproveConfirm(false);
                        setRejectFailed(false);
                        setDiscarding((prev) => !prev);
                      }}
                    >
                      <Close className="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      intent="primary"
                      size="xs"
                      disabled={pending !== undefined}
                      aria-label="Approve draft"
                      title="Approve draft"
                      onClick={() => {
                        setDiscarding(false);
                        setApproveConfirm(true);
                      }}
                    >
                      <Check className="size-4" aria-hidden="true" />
                    </Button>
                  </>
                )
              ) : (
                <>
                  {props.discardNote ? (
                    <Button
                      intent="danger"
                      size="sm"
                      disabled={pending !== undefined}
                      onClick={() => setDiscarding(true)}
                    >
                      Discard
                    </Button>
                  ) : (
                    <ConfirmButton
                      intent="danger"
                      size="sm"
                      idleLabel="Discard"
                      confirmLabel="Confirm discard?"
                      disabled={pending !== undefined}
                      loading={pending === "discard"}
                      onConfirm={() => props.onDiscard(card.change_set_id)}
                    />
                  )}
                  <ConfirmButton
                    intent="primary"
                    size="sm"
                    idleLabel="Publish"
                    confirmLabel="Confirm publish?"
                    disabled={pending !== undefined}
                    loading={pending === "publish"}
                    onConfirm={() => props.onPublish(card.change_set_id)}
                  />
                </>
              )}
            </div>
          )
        ) : null}
      </div>
      {card.kind === "named" &&
      props.compactActions &&
      discarding &&
      !isPublished &&
      card.status !== "rejected" &&
      !props.readOnly ? (
        <form
          data-inline-reject
          className="flex flex-wrap items-center gap-[var(--space-2)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-[var(--space-4)] py-[var(--space-2)]"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            setRejectFailed(false);
            let done = false;
            try {
              const result = await props.onDiscard(card.change_set_id, rejectReason);
              done = result !== false;
            } catch {
              done = false;
            }
            if (done) {
              setRejectReason("");
              setDiscarding(false);
            } else {
              setRejectFailed(true);
            }
          }}
        >
          <input
            type="text"
            autoFocus
            aria-label="Rejection reason (optional)"
            placeholder="Rejection reason (optional)"
            value={rejectReason}
            disabled={rejecting}
            onChange={(event) => setRejectReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !rejecting) {
                event.stopPropagation();
                closeInlineReject();
              }
            }}
            className="min-w-[12rem] flex-1 rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-2-5)] py-[var(--space-1)] text-[length:var(--text-body)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]"
          />
          <Button
            type="submit"
            intent="danger"
            size="xs"
            disabled={pending !== undefined}
            loading={rejecting}
          >
            Reject
          </Button>
          <Button
            type="button"
            intent="ghost"
            size="xs"
            disabled={rejecting}
            onClick={closeInlineReject}
          >
            Cancel
          </Button>
          {rejectFailed ? (
            <p
              role="alert"
              className="m-[var(--space-0)] w-full text-[length:var(--text-caption)] text-[var(--color-status-danger)]"
            >
              Rejection failed. Your reason is still here — try again.
            </p>
          ) : null}
        </form>
      ) : null}
      {note ? (
        <p data-card-note style={{ ...NOTE_STYLE, margin: 0 }}>
          <span style={{ color: "var(--color-text-muted)" }}>
            {card.status === "rejected" ? "Rejection note: " : "Note: "}
          </span>
          {note}
        </p>
      ) : null}
      {incomplete ? (
        <p role="alert">
          {editing?.session.retryKey
            ? "The visible fields changed. Submit again to check the original request with your current permissions."
            : "The visible fields changed. Cancel edits and reopen the proposal."}
        </p>
      ) : editing ? (
        <CorrectionPanel
          rows={card.rows}
          id={editing.id}
          session={editing.session}
          corrections={editing.corrections}
          renderPrimaryCell={props.renderPrimaryCell}
        />
      ) : null}
      <CardTable
        card={card}
        editing={incomplete ? undefined : editing}
        renderPrimaryCell={props.renderPrimaryCell}
        renderDiffCell={props.renderDiffCell}
        primaryColumnHeader={props.primaryColumnHeader}
        relationLabel={props.relationLabel}
        pendingDecisions={props.pendingDecisions}
        onDiscard={props.onDiscard}
        onPublish={props.onPublish}
        onRevert={props.onRevert}
        readOnly={props.readOnly}
      />
      {footer === null ? null : (
        // Hidden when the app's footer renders nothing.
        <div
          data-card-footer
          className="border-t border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)] empty:hidden"
        >
          {footer}
        </div>
      )}
      {card.kind === "named" && props.discardNote && !props.compactActions && !props.readOnly ? (
        <DiscardDialog
          open={discarding}
          busy={rejecting}
          disabled={pending !== undefined}
          onClose={() => setDiscarding(false)}
          onDiscard={async (text) => {
            // The controller resolves false when the note or the discard
            // failed (it has said why): the dialog stays open with the note.
            const done = await props.onDiscard(card.change_set_id, text);
            if (done === false) return false;
            setDiscarding(false);
            return true;
          }}
        />
      ) : null}
    </div>
  );
}

// Confirms a Discard and takes an optional note for the draft's author. The
// note clears only once the discard succeeds; a failure keeps the dialog,
// the note and an error in view so the approver can retry.
function DiscardDialog(props: {
  open: boolean;
  busy: boolean;
  disabled: boolean;
  onClose: () => void;
  /** Resolves true once discarded; false (or a throw) keeps the draft. */
  onDiscard: (note: string) => Promise<boolean>;
}): ReactNode {
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);
  const close = () => {
    setFailed(false);
    props.onClose();
  };
  return (
    <Modal
      open={props.open}
      size="sm"
      title="Discard this draft?"
      onClose={close}
      actions={
        <div className="flex justify-end gap-[var(--space-2)]">
          <Button intent="secondary" size="sm" onClick={close}>
            {props.busy ? "Hide dialog" : "Cancel"}
          </Button>
          <Button
            intent="danger"
            size="sm"
            loading={props.busy}
            disabled={props.disabled}
            onClick={async () => {
              setFailed(false);
              let done = false;
              try {
                done = await props.onDiscard(note);
              } catch {
                done = false;
              }
              if (done) setNote("");
              else setFailed(true);
            }}
          >
            Discard draft
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-[var(--space-2)]">
        <p className="m-[var(--space-0)] text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-secondary)]">
          Its changes are not published. It stays on the Rejected tab.
        </p>
        <label className="flex flex-col gap-[var(--space-1)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
          Note for the author (optional)
          <TextArea rows={3} value={note} disabled={props.busy} onValueChange={setNote} />
        </label>
        {failed ? (
          <p
            role="alert"
            className="m-[var(--space-0)] text-[length:var(--text-caption)] text-[var(--color-status-danger)]"
          >
            The draft was not discarded. Your note is kept; try again.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function pendingLifecycleLabel(card: ApprovalCard): string {
  if (card.kind !== "named" || card.status !== "draft") return "";
  let deletions = 0;
  let restorations = 0;
  for (const row of card.rows) {
    if (row.operation === "delete") deletions++;
    if (row.operation === "restore") restorations++;
  }
  const labels: string[] = [];
  if (deletions) labels.push(`${deletions} deletion${deletions === 1 ? "" : "s"}`);
  if (restorations) labels.push(`${restorations} restoration${restorations === 1 ? "" : "s"}`);
  return labels.join(" · ");
}

function recordsCountLabel(card: ApprovalCard): string {
  if (card.kind === "named") {
    const records = new Set(card.rows.map((row) => JSON.stringify([row.model_id, row.record_id])));
    if (records.size < card.rows.length) return `${card.rows.length} changes`;
    return `${card.rows.length} record${card.rows.length === 1 ? "" : "s"}`;
  }
  // Type-group: also disclose the count of distinct change_sets so the
  // user knows the card is an aggregation. "1 record" doesn't need that
  // disclosure.
  if (card.changeSetCount === 1) {
    return `${card.rows.length} record${card.rows.length === 1 ? "" : "s"}`;
  }
  return `${card.rows.length} records · ${card.changeSetCount} separate drafts`;
}

// Status pill — token-only.
type StatusPillStatus = CardStatus | ReviewReversal | "replaced";
const STATUS_TOKENS: Record<StatusPillStatus, { label: string; bg: string; ink: string }> = {
  draft: {
    label: "Draft",
    bg: "var(--color-status-warning-bg)",
    ink: "var(--color-status-warning-ink)",
  },
  published: {
    label: "Published",
    bg: "var(--color-status-success-bg)",
    ink: "var(--color-status-success-ink)",
  },
  rejected: {
    label: "Rejected",
    bg: "var(--color-status-danger-bg)",
    ink: "var(--color-status-danger-ink)",
  },
  replaced: {
    label: "Replaced",
    bg: "var(--color-bg-subtle)",
    ink: "var(--color-text-secondary)",
  },
  reverted: {
    label: "Reverted",
    bg: "var(--color-bg-subtle)",
    ink: "var(--color-text-secondary)",
  },
  reversal: {
    label: "Reversal",
    bg: "var(--color-bg-subtle)",
    ink: "var(--color-text-secondary)",
  },
};

function StatusPillToken(props: { status: StatusPillStatus }): ReactNode {
  const tokens = STATUS_TOKENS[props.status];
  const style: React.CSSProperties = {
    padding: "var(--space-0-5) var(--space-2)",
    borderRadius: "var(--radius-badge)",
    background: tokens.bg,
    color: tokens.ink,
    fontWeight: "var(--font-weight-medium)" as React.CSSProperties["fontWeight"],
    fontSize: "var(--text-caption)",
  };
  return <span style={style}>{tokens.label}</span>;
}

// ---------------------------------------------------------------------------
// Card table — Primary | Effective | Changed fields | Actions?
// ---------------------------------------------------------------------------
function CardTable(
  props: DecisionControls & {
    card: ApprovalCard;
    renderPrimaryCell: RenderPrimaryCell;
    renderDiffCell?: RenderDiffCell;
    primaryColumnHeader?: string;
    relationLabel: RelationLabelLookup;
    readOnly?: boolean;
    editing?: {
      id: number;
      session: CorrectionSession;
      corrections: ProposalCorrections;
      cells: ReadonlyMap<string, Field>;
    };
  },
): ReactNode {
  const { card, editing } = props;
  const tableId = useId();
  const dropped = editing ? droppedRecords(editing.session) : null;
  // Per-row actions ride on type-group cards; named-bulk cards have no row
  // actions (the per-row "drop" mock action has no kernel API).
  const showRowActions =
    card.kind === "unnamed-by-type" &&
    card.status !== "rejected" &&
    !props.readOnly &&
    (card.status !== "published" || card.rows.some((row) => !row.reversal));

  return (
    // Wrap so wide tables scroll horizontally inside the card chrome
    // rather than overflowing the shell viewport and clipping Actions.
    <div style={{ overflowX: "auto" }}>
      <table style={TABLE_STYLE}>
        <thead>
          <tr>
            <th style={{ ...TH_STYLE, minWidth: 220 }}>{props.primaryColumnHeader ?? "Record"}</th>
            <th style={TH_STYLE}>Effective</th>
            {card.columns.map((col) => (
              <th key={columnKey(col)} style={TH_STYLE}>
                {col.model_label ? `${col.label} (${col.model_label})` : col.label}
              </th>
            ))}
            {showRowActions ? <th style={{ ...TH_RIGHT_STYLE, width: 160 }}>Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {card.rows.map((row, idx) => {
            const pending = props.pendingDecisions.get(row.change_set_id);
            const isLast = idx === card.rows.length - 1;
            const effectLabel =
              row.operation === "delete"
                ? "Delete record"
                : row.operation === "restore"
                  ? "Restore record"
                  : row.recordEffectLabel;
            const cellStyle: React.CSSProperties = isLast
              ? { ...TD_STYLE, borderBottom: "none" }
              : TD_STYLE;
            return (
              <tr
                key={
                  row.version_id
                    ? `${row.change_set_id}:${row.model_id}:${row.version_id}`
                    : `${row.change_set_id}:${row.model_id}:${row.record_id}:${row.effective_start}`
                }
              >
                <td id={editing ? `${tableId}-record-${idx}` : undefined} style={cellStyle}>
                  {props.renderPrimaryCell(row)}
                  {row.reversal ? (
                    <div>
                      <StatusPillToken status={row.reversal} />
                    </div>
                  ) : null}
                  {effectLabel ? (
                    <div className="text-[length:var(--text-caption)] text-[var(--color-text-secondary)]">
                      {effectLabel}
                    </div>
                  ) : null}
                  {row.operation === undefined && row.diffByField.size === 0 ? (
                    <div className="text-[length:var(--text-caption)] text-[var(--color-text-secondary)]">
                      No visible field differences
                    </div>
                  ) : null}
                </td>
                <td id={editing ? `${tableId}-date-${idx}` : undefined} style={cellStyle}>
                  <span style={EFFECTIVE_DATE_STYLE}>
                    {row.timeless ? "All dates" : formatEffectiveDate(row.effective_start)}
                  </span>
                  {!row.timeless && row.effective_end != null && (
                    <div style={EFFECTIVE_DATE_STYLE}>
                      Through {formatEffectiveDate(row.effective_end)}
                    </div>
                  )}
                </td>
                {card.columns.map((col) => {
                  const applies = col.model_id === undefined || col.model_id === row.model_id;
                  const key = cellKey(row, col.field_id);
                  const field =
                    applies && row.operation !== "delete" ? editing?.cells.get(key) : undefined;
                  return (
                    <td key={columnKey(col)} style={cellStyle}>
                      {applies ? renderCell(col, row, props) : null}
                      {applies && row.operation !== "delete" && row.ruleNotes?.has(col.field_id) ? (
                        <div
                          data-rule-note
                          className="mt-[var(--space-1)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]"
                        >
                          By rule: {row.ruleNotes.get(col.field_id)}
                        </div>
                      ) : null}
                      {editing && field ? (
                        <CorrectionInput
                          field={field}
                          proposed={proposedValue(row.diffByField.get(col.field_id))}
                          edit={editing.session.edits.get(key)}
                          disabled={
                            editing.session.submitting ||
                            !!editing.session.retryKey ||
                            dropped?.has(recordKey(row.model_id, row.record_id)) === true
                          }
                          labelledBy={`${tableId}-record-${idx} ${tableId}-date-${idx}`}
                          onChange={(value) =>
                            editing.corrections.edit(editing.id, row, field, value)
                          }
                        />
                      ) : null}
                    </td>
                  );
                })}
                {showRowActions ? (
                  <td style={cellStyle}>
                    <div className="flex justify-end gap-[var(--space-1)]">
                      {row.reversal ? null : card.status === "published" ? (
                        <ConfirmButton
                          intent="secondary"
                          size="xs"
                          idleLabel="Revert"
                          confirmLabel="Confirm revert?"
                          disabled={pending !== undefined}
                          loading={pending === "revert"}
                          onConfirm={() => props.onRevert(row.change_set_id)}
                        />
                      ) : (
                        <>
                          <ConfirmButton
                            intent="ghost"
                            size="xs"
                            idleLabel="Discard"
                            confirmLabel="Confirm discard?"
                            disabled={pending !== undefined}
                            loading={pending === "discard"}
                            onConfirm={() => props.onDiscard(row.change_set_id)}
                          />
                          <ConfirmButton
                            intent="primary"
                            size="xs"
                            idleLabel="Publish"
                            confirmLabel="Confirm publish?"
                            disabled={pending !== undefined}
                            loading={pending === "publish"}
                            onConfirm={() => props.onPublish(row.change_set_id)}
                          />
                        </>
                      )}
                    </div>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function renderCell(
  column: ColumnSpec,
  row: CardRow,
  props: {
    renderDiffCell?: RenderDiffCell;
    relationLabel: RelationLabelLookup;
  },
): ReactNode {
  const diff = row.diffByField.get(column.field_id) ?? null;
  const previousOnly = row.operation === "delete";
  if (props.renderDiffCell) {
    return row.operation === "delete"
      ? props.renderDiffCell(column, diff, { operation: row.operation })
      : props.renderDiffCell(column, diff);
  }
  return (
    <DiffCell
      diff={diff}
      column={column}
      relationLabel={(fieldId, key) => props.relationLabel(fieldId, key, row.model_id)}
      previousOnly={previousOnly}
    />
  );
}
