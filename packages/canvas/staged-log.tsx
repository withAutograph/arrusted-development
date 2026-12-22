import { useEffect, useMemo, useRef, useState } from "react";
import type {
  WorkChange,
  WorkCreation,
  WorkDeletion,
  WorkTarget,
} from "@autograph/generated-app-runtime/data";
import { Button, Modal, Tag, cx, focusRing, useToast } from "@autograph/components";
import { Undo } from "@autograph/icons";
import type { CanvasClient } from "./client";
import { threadAnchor } from "./comment-mode";
import { relationKeys } from "./record-values";
import { ImpactStrip } from "./impact-strip";
import { Provenance, replacedYours, ruleNote } from "./provenance";
import { useRecordNames as usePublishedRecordNames } from "./record-names";
import {
  entryLabel,
  formatTime,
  formatValue,
  useRecordNames,
  type RecordNames,
} from "./review-labels";
import type { CanvasOutcome, CanvasSession, StagedGroup } from "./use-canvas-session";

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** A failed revert as the user reads it; the session was re-read either way. */
export function revertFailure(outcome: Extract<CanvasOutcome, { ok: false }>): string {
  if (outcome.code === "revision_conflict" && outcome.message.startsWith("Remove staged links"))
    return outcome.message;
  if (outcome.code === "revision_conflict")
    return "The session changed while reverting. The log shows it as it is now; try again.";
  if (outcome.code === "outcome_unknown")
    return "We couldn't confirm the revert. The log shows the session as it is now.";
  return outcome.message;
}

/** Why a stale or gone entry needs a look, or null. */
export function entryProblem(entry: WorkChange): string | null {
  if (entry.gone === "record_gone") return "Record removed";
  if (entry.gone === "field_archived") return "Column archived";
  if (entry.stale) return "Changed since the edit";
  return null;
}

/** What the confirmation shows. */
type Confirming =
  | { kind: "turn"; group: StagedGroup; number: number }
  | { kind: "agent" }
  | {
      kind: "unavailable-creations";
      visibleCreations: Pick<WorkCreation, "model_id" | "record_id">[];
      sessionId: string;
      revision: number;
    }
  | {
      kind: "creation";
      creation: WorkCreation;
      record: string;
      sessionId: string;
      revision: number;
    };

/** An entry's cell, as a key. */
export const entryKey = (entry: WorkTarget) =>
  JSON.stringify([entry.model_id, entry.record_id, entry.field_id]);

function EntryName({ record, header }: { record: string; header: string }) {
  return (
    <span className="flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-0-5)] text-[length:var(--text-control-sm)] leading-[var(--leading-body)]">
      <span className="font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
        {record}
      </span>
      <span className="text-[var(--color-text-muted)]">{header}</span>
    </span>
  );
}

/**
 * One staged entry: record name and column header, old → new with
 * provenance on hover, stale and gone marked, and a per-change revert.
 */
export function StagedEntry(props: {
  entry: WorkChange;
  showRecordId?: boolean;
  names: RecordNames;
  session: CanvasSession;
  busy: boolean;
  onRevert?: () => void;
  /** Stages the user's replaced value again (shown when the agent replaced it). */
  onRestore?: () => void;
  /** Shows the entry's cell on the canvas. */
  onShow?: () => void;
  /** Marked, e.g. when a toast's View or Review opened the log at it. */
  focused?: boolean;
}) {
  const { entry, names, session, busy, onRevert, onRestore, onShow, focused = false } = props;
  const { record, header } = entryLabel(names, entry);
  const field = names.labels.fieldById(names.labels.modelById(entry.model_id), entry.field_id);
  const from = formatValue(names, field, entry.baseline);
  const to = formatValue(names, field, entry.value);
  const problem = entryProblem(entry);
  const now = formatValue(names, field, entry.current_value);
  const note = ruleNote(entry);
  const replaced = replacedYours(entry);
  return (
    <li
      className={cx(
        "-mx-[var(--space-2)] flex items-start gap-[var(--space-2)] rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-2)]",
        focused && "bg-[var(--color-bg-selected)]",
      )}
      data-focused={focused ? "" : undefined}
      data-staged-entry
      data-stale={entry.stale ? "" : undefined}
      data-gone={entry.gone ?? undefined}
    >
      <div className="flex min-w-[var(--space-0)] flex-1 flex-col gap-[var(--space-0-5)]">
        {onShow === undefined ? (
          <EntryName header={header} record={record} />
        ) : (
          <button
            className={cx(
              "-mx-[var(--space-1)] self-start rounded-[var(--radius-ui-xs)] px-[var(--space-1)] text-left hover:bg-[var(--color-bg-hover)]",
              focusRing,
            )}
            title="Show on the canvas"
            type="button"
            onClick={onShow}
          >
            <EntryName header={header} record={record} />
          </button>
        )}
        {props.showRecordId && <span className="break-all">{entry.record_id}</span>}
        <div className="flex min-w-[var(--space-0)] flex-wrap items-baseline gap-x-[var(--space-1-5)] text-[length:var(--text-caption)] leading-[var(--leading-caption)]">
          <span
            className={cx(
              "tabular-nums text-[var(--color-text-muted)]",
              from !== null && "line-through decoration-[var(--color-text-disabled)]",
            )}
          >
            {from ?? "empty"}
          </span>
          <span aria-label="to" className="text-[var(--color-text-muted)]">
            →
          </span>
          <Provenance entry={entry} source={session}>
            <span className="tabular-nums font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
              {to ?? "empty"}
            </span>
          </Provenance>
        </div>
        {note === null ? null : (
          <span
            className="text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-secondary)]"
            data-rule-note
          >
            {note}
          </span>
        )}
        {replaced ? (
          <div
            className="flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-0-5)] text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-secondary)]"
            data-replaced-yours
          >
            <span>
              Agent replaced your edit (
              {formatValue(names, field, entry.replaced?.value) ?? "empty"})
            </span>
            {onRestore === undefined ? null : (
              <Button disabled={busy} intent="ghost" size="xs" onClick={onRestore}>
                Restore yours
              </Button>
            )}
          </div>
        ) : null}
        {problem === null ? null : (
          <div className="flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-0-5)] pt-[var(--space-0-5)] text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-secondary)]">
            <Tag label={problem} tone={entry.gone ? "red" : "amber"} />
            {entry.gone ? null : <span>Now {now ?? "empty"}</span>}
          </div>
        )}
      </div>
      {onRevert && (
        <Button
          aria-label={`Revert ${header} for ${record}`}
          disabled={busy}
          intent="ghost"
          leading={<Undo aria-hidden className="size-[var(--size-icon-sm)]" />}
          size="xs"
          onClick={onRevert}
        >
          Revert
        </Button>
      )}
    </li>
  );
}

function StagedRecord({
  change,
  model,
  record,
  showId,
  linkedFrom,
  settled,
  focused,
  busy,
  onUndo,
}: {
  change: WorkCreation | WorkDeletion;
  model: string;
  record: string | undefined;
  showId: boolean;
  linkedFrom?: string | undefined;
  settled: boolean;
  focused: boolean;
  busy: boolean;
  onUndo?: () => void;
}) {
  const deletion = "base_version" in change ? change : undefined;
  const time = deletion?.updated_at ?? change.created_at;
  const problem = deletion?.gone
    ? "Record removed"
    : deletion?.stale
      ? "Changed since staging"
      : null;
  return (
    <li
      className={cx(
        "-mx-[var(--space-2)] flex items-start gap-[var(--space-2)] rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-2)]",
        focused && "bg-[var(--color-bg-selected)]",
      )}
      data-focused={focused ? "" : undefined}
      data-gone={deletion?.gone}
      data-staged-deletion={deletion ? "" : undefined}
      data-staged-creation={deletion ? undefined : ""}
      data-stale={deletion?.stale ? "" : undefined}
    >
      <div className="flex min-w-[var(--space-0)] flex-1 flex-col gap-[var(--space-0-5)]">
        <EntryName header={model} record={record ?? (settled ? "Record name unavailable" : "…")} />
        <div className="flex flex-wrap items-baseline gap-x-[var(--space-2)] text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
          {showId && <span className="break-all">{change.record_id}</span>}
          <span>{change.author_kind === "agent" ? "By the agent" : "By you"}</span>
          <time dateTime={time}>{formatTime(time)}</time>
          <span>
            As of <time dateTime={change.as_of}>{change.as_of}</time>
          </span>
        </div>
        {linkedFrom && (
          <span>Remove the unsaved link from {linkedFrom} before undoing this record.</span>
        )}
        {deletion?.note ? (
          <span className="text-[length:var(--text-caption)] text-[var(--color-text-secondary)]">
            {deletion?.note}
          </span>
        ) : null}
        {problem === null ? null : (
          <div>
            <Tag label={problem} tone={deletion?.gone ? "red" : "amber"} />
          </div>
        )}
      </div>
      {onUndo === undefined ? null : (
        <Button
          aria-label={`Undo ${deletion ? "deletion" : "creation"} for ${record ?? model} (${change.record_id})`}
          disabled={busy || linkedFrom !== undefined}
          intent="ghost"
          leading={<Undo aria-hidden className="size-[var(--size-icon-sm)]" />}
          size="xs"
          onClick={onUndo}
        >
          Undo
        </Button>
      )}
    </li>
  );
}

/**
 * The staged-change log, as the top bar's Staged changes pane: every staged
 * entry, agent turns by time then "Your edits". Choosing an entry shows its
 * cell on the canvas. Revert one change, a whole agent turn (after a
 * confirmation) or all of the agent's changes (also confirmed).
 */
export function StagedLog(props: {
  client: CanvasClient;
  session: CanvasSession;
  /** Shows an entry's cell on the canvas; entries are plain text without it. */
  onShow?: (entry: WorkChange) => void;
  /** Entries to mark and scroll to, e.g. the ones a toast's View named. */
  focus?: readonly WorkTarget[] | null;
  /** Set when Save opened the log: this many staged changes are not on the canvas. */
  hidden?: number;
  /** Shows the staged changes' impact under the summary, named with the log's own names. */
  impact?: boolean;
}) {
  const { client, session, onShow, focus, hidden = 0, impact = false } = props;
  const canDraft = client.drafts?.canDraft !== false;
  const { deletions, creations, revision } = session;
  const sessionId = session.session?.id;
  const hasUnavailableCreations = session.session?.has_unavailable_creations === true;
  const count = session.entries.length + deletions.length + creations.length;
  const hasBlockedDeletion = deletions.some((deletion) => deletion.stale || deletion.gone);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const names = useRecordNames(client, {
    sessionId: session.session?.id ?? "",
    asOf: session.session?.as_of ?? null,
    generation: session.generation,
    entries: session.entries,
  });
  const deletionNames = usePublishedRecordNames(
    client,
    session,
    deletions.map(({ model_id, record_id }) => [model_id, { type: "record_id", value: record_id }]),
    { overlay: false },
  );
  const nameCounts = new Map<string, number>();
  for (const { model_id, record_id } of deletions) {
    const name = deletionNames(model_id, record_id);
    if (name !== undefined) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const focused = useMemo(() => new Set((focus ?? []).map(entryKey)), [focus]);
  const list = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focused.size === 0 && hidden === 0) return;
    list.current
      ?.querySelector<HTMLElement>("[data-focused]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [focused, hidden]);
  /** What discarding the agent's changes removes: everything it staged, pulled proposals included. */
  const agentCount = session.entries.filter((entry) => entry.source === "agent").length;
  // A restored edit can bring back a link too. Only explain visible links.
  const linkedFrom = new Map<string, string>();
  if (canDraft && creations.length > 0) {
    for (const entry of session.entries) {
      for (const value of [entry.value, entry.replaced?.value]) {
        if (value?.type !== "relation" && value?.type !== "relation_list") continue;
        const target = names.labels.fieldById(
          names.labels.modelById(entry.model_id),
          entry.field_id,
        )?.target_model;
        if (!target) continue;
        for (const key of relationKeys(value.value)) {
          if (
            target === entry.model_id &&
            key.value === entry.record_id &&
            entry.base_version === null
          )
            continue;
          const label = entryLabel(names, entry);
          linkedFrom.set(
            JSON.stringify([target, key.value]),
            [label.record, label.header].join(" · "),
          );
        }
      }
    }
  }
  const identifiedCreations = new Set(
    creations
      .filter(
        (row) =>
          creations.length > 1 || names.recordName(row) === names.labels.modelLabel(row.model_id),
      )
      .map((row) => JSON.stringify([row.model_id, row.record_id])),
  );
  const records = [...deletions, ...creations];
  const agentRecords = records.filter((record) => record.source === "agent").length;
  const agentTotal = agentCount + agentRecords;
  // Bulk discard cannot remove a new row or its private field edits.
  const protectedEdits = [
    ...records,
    ...session.entries.filter((entry) => entry.base_version === null),
  ];
  const protectedTurns = new Set(protectedEdits.map((entry) => entry.turn_id));
  const canDiscardAgent = !protectedEdits.some((entry) => entry.source === "agent");
  const pulledCount = session.entries.filter(
    (entry) => entry.source === "agent" && entry.turn_id === undefined,
  ).length;
  /** The user's own staged values; pulled proposals count as the agent's, as Discard treats them. */
  const yours = count - agentTotal;
  const canConfirm =
    canDraft &&
    confirming !== null &&
    (confirming.kind === "turn"
      ? !protectedTurns.has(confirming.group.turn_id ?? undefined)
      : confirming.kind === "agent"
        ? canDiscardAgent
        : confirming.sessionId === sessionId &&
          confirming.revision === revision &&
          (confirming.kind === "unavailable-creations"
            ? hasUnavailableCreations
            : creations.some(
                (creation) =>
                  creation.model_id === confirming.creation.model_id &&
                  creation.record_id === confirming.creation.record_id,
              )));
  if (confirming !== null && !canConfirm) setConfirming(null);
  const groups = useMemo(() => {
    let turns = 0;
    return session.groups.map((group) => ({
      ...group,
      number: group.turn_id === null ? 0 : (turns += 1),
      entries: group.entries.toSorted((a, b) => {
        const left = entryLabel(names, a);
        const right = entryLabel(names, b);
        return left.record.localeCompare(right.record) || left.header.localeCompare(right.header);
      }),
    }));
  }, [session.groups, names]);

  const run = async (
    action: () => Promise<CanvasOutcome>,
    success?: string,
    describeFailure = revertFailure,
  ) => {
    setBusy(true);
    try {
      const outcome = await action();
      if (!outcome.ok) toast.warning(describeFailure(outcome));
      else if (success !== undefined) toast.success(success);
      return outcome;
    } finally {
      setBusy(false);
    }
  };
  const undoCreation = (creation: WorkCreation, record: string) => {
    if (sessionId === undefined || revision === null) return;
    const hasComments = session.threads.some((thread) => {
      const anchor = threadAnchor(thread);
      return (
        (thread.messages.length > 0 || thread.proposal !== undefined) &&
        anchor.model_id === creation.model_id &&
        anchor.record_id === creation.record_id
      );
    });
    if (hasComments) setConfirming({ kind: "creation", creation, record, sessionId, revision });
    else void run(() => session.undoCreation(creation), "Undid the new record");
  };
  const confirm = async () => {
    if (confirming === null || !canConfirm) return;
    if (confirming.kind === "unavailable-creations") {
      setConfirming(null);
      await run(
        () => session.discardUnavailableCreations(confirming.visibleCreations, confirming.revision),
        "Discarded unavailable new records",
        (outcome) => outcome.message,
      );
      return;
    }
    if (confirming.kind === "creation") {
      setConfirming(null);
      await run(
        () =>
          session.undoCreation(confirming.creation, {
            discardCommentsAtRevision: confirming.revision,
          }),
        "Undid the new record",
      );
      return;
    }
    const outcome =
      confirming.kind === "turn"
        ? await run(
            () => session.discardTurn(confirming.group.turn_id!),
            `Reverted agent turn ${confirming.number}`,
          )
        : await run(() => session.discardAgent(), "Discarded the agent's changes");
    if (outcome.ok || outcome.code !== "outcome_unknown") setConfirming(null);
  };

  return (
    <section
      aria-label="Unsaved changes"
      className="flex min-h-[var(--space-0)] flex-col"
      data-staged-log
    >
      <header
        className="flex items-center gap-[var(--space-2)] border-b border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)]"
        data-staged-summary
      >
        <h2 className="m-[var(--space-0)] shrink-0 whitespace-nowrap text-[length:var(--text-control-md)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
          Unsaved changes
        </h2>
        <Tag label={count} tone={count > 0 ? "blue" : "gray"} />
        {count > 0 ? (
          <span className="ml-auto min-w-[var(--space-0)] truncate text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            {[
              agentTotal > 0 ? `${agentTotal} by the agent` : null,
              yours > 0 ? `${yours} yours` : null,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </span>
        ) : null}
      </header>
      {impact && session.entries.length > 0 ? (
        <div className="border-b border-[var(--color-border-subtle)]">
          <ImpactStrip client={client} names={names} session={session} />
        </div>
      ) : null}
      {hidden > 0 || hasBlockedDeletion ? (
        <div
          className="border-b border-[var(--color-border-subtle)] bg-[var(--color-status-warning-bg)] px-[var(--space-4)] py-[var(--space-2-5)] text-[length:var(--text-control-sm)] leading-[var(--leading-body)] text-[var(--color-status-warning-ink)]"
          data-hidden-warning={hidden > 0 ? hidden : undefined}
          role="status"
        >
          <span className="font-[var(--font-weight-semibold)]">
            {hidden > 0
              ? `${plural(hidden, "unsaved change")} not shown on canvas — review`
              : "Pending deletions need attention"}
          </span>
          <span className="block text-[length:var(--text-caption)]">
            {hasBlockedDeletion
              ? "Save is blocked until deletions for changed or removed records are undone."
              : "They are marked below. Save again to save every unsaved change."}
          </span>
        </div>
      ) : null}
      {hasUnavailableCreations ? (
        <div className="flex flex-wrap items-center gap-[var(--space-2)] px-[var(--space-4)] py-[var(--space-2)]">
          <p
            role="status"
            className="m-[var(--space-0)] text-[length:var(--text-control-sm)] text-[var(--color-status-warning-ink)]"
          >
            Some new records are unavailable. Ask an administrator to restore access if you need to
            keep them.
          </p>
          {canDraft && sessionId !== undefined && revision !== null ? (
            <Button
              disabled={busy}
              intent="secondary"
              size="xs"
              onClick={() =>
                setConfirming({
                  kind: "unavailable-creations",
                  visibleCreations: creations.map(({ model_id, record_id }) => ({
                    model_id,
                    record_id,
                  })),
                  sessionId,
                  revision,
                })
              }
            >
              Discard unavailable new records
            </Button>
          ) : null}
        </div>
      ) : null}
      {count === 0 ? (
        hasUnavailableCreations ? null : (
          <p className="m-[var(--space-0)] px-[var(--space-4)] py-[var(--space-4)] text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
            No unsaved changes. Edits you or the agent make show here until you Save.
          </p>
        )
      ) : (
        <div
          className="max-h-[min(32rem,60vh)] overflow-y-auto px-[var(--space-4)] pb-[var(--space-2)]"
          ref={list}
        >
          {groups.map((group) => {
            const agent = group.turn_id !== null;
            const { number } = group;
            return (
              <div data-staged-group={agent ? "agent" : "yours"} key={group.turn_id ?? "yours"}>
                <div className="sticky top-[var(--space-0)] z-[1] flex items-center gap-[var(--space-2)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] pb-[var(--space-1-5)] pt-[var(--space-3)]">
                  <span className="shrink-0 whitespace-nowrap text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] text-[var(--color-text-secondary)]">
                    {agent ? `Agent turn ${number}` : "Your edits"}
                  </span>
                  <span className="min-w-[var(--space-0)] truncate text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                    {agent ? `${formatTime(group.at)} · ` : ""}
                    {plural(group.entries.length, "change")}
                  </span>
                  {agent && canDraft && !protectedTurns.has(group.turn_id ?? undefined) ? (
                    <Button
                      className="ml-auto shrink-0 whitespace-nowrap"
                      disabled={busy}
                      intent="ghost"
                      size="xs"
                      onClick={() => setConfirming({ kind: "turn", group, number })}
                    >
                      Revert turn
                    </Button>
                  ) : null}
                </div>
                <ul className="m-[var(--space-0)] list-none divide-y divide-[var(--color-border-subtle)] p-[var(--space-0)]">
                  {group.entries.map((entry) => (
                    <StagedEntry
                      busy={busy}
                      entry={entry}
                      focused={focused.has(entryKey(entry))}
                      showRecordId={identifiedCreations.has(
                        JSON.stringify([entry.model_id, entry.record_id]),
                      )}
                      key={entryKey(entry)}
                      names={names}
                      session={session}
                      onRestore={
                        !canDraft
                          ? undefined
                          : () => void run(() => session.restore(entry), "Restored your value")
                      }
                      onRevert={
                        !canDraft ? undefined : () => void run(() => session.unstage(entry, entry))
                      }
                      onShow={onShow === undefined ? undefined : () => onShow(entry)}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
          {creations.length > 0 ? (
            <div>
              <h3 className="m-[var(--space-0)] py-[var(--space-2)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] text-[var(--color-text-secondary)]">
                Create record
              </h3>
              {canDraft ? (
                <p className="m-[var(--space-0)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  Undo removes the new record and its unsaved edits.
                </p>
              ) : null}
              <ul
                aria-label="Pending creations"
                className="m-[var(--space-0)] list-none divide-y divide-[var(--color-border-subtle)] p-[var(--space-0)]"
              >
                {creations.map((creation) => {
                  const { model_id, record_id } = creation;
                  const model = names.labels.modelLabel(model_id);
                  const name = names.recordName(creation);
                  const record = name === model ? "New " + model : name;
                  return (
                    <StagedRecord
                      key={JSON.stringify([model_id, record_id])}
                      change={creation}
                      linkedFrom={linkedFrom.get(JSON.stringify([model_id, record_id]))}
                      model={model}
                      record={record}
                      showId={identifiedCreations.has(JSON.stringify([model_id, record_id]))}
                      settled
                      busy={busy}
                      focused={hidden > 0}
                      onUndo={canDraft ? () => undoCreation(creation, record) : undefined}
                    />
                  );
                })}
              </ul>
            </div>
          ) : null}
          {deletions.length > 0 ? (
            <div>
              <div className="sticky top-[var(--space-0)] z-[1] flex flex-wrap items-center gap-x-[var(--space-2)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] pb-[var(--space-1-5)] pt-[var(--space-3)]">
                <span className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] text-[var(--color-text-secondary)]">
                  Delete record
                </span>
                {canDraft ? (
                  <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                    Undo removes the pending deletion.
                  </span>
                ) : null}
              </div>
              <ul
                aria-label="Pending deletions"
                className="m-[var(--space-0)] list-none divide-y divide-[var(--color-border-subtle)] p-[var(--space-0)]"
              >
                {deletions.map((deletion) => {
                  const { model_id, record_id } = deletion;
                  const record = deletionNames(model_id, record_id);
                  return (
                    <StagedRecord
                      busy={busy}
                      change={deletion}
                      focused={hidden > 0}
                      key={JSON.stringify([model_id, record_id])}
                      model={names.labels.modelLabel(model_id)}
                      record={record}
                      showId={
                        record === undefined ||
                        record === `Untitled ${names.labels.modelLabel(model_id)}` ||
                        nameCounts.get(record) !== 1
                      }
                      settled={deletionNames.settled(model_id, record_id)}
                      onUndo={
                        canDraft
                          ? () =>
                              void run(
                                () => session.undoDeletion(deletion),
                                "Undid the pending deletion",
                              )
                          : undefined
                      }
                    />
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      )}
      {canDraft && agentCount > 0 && canDiscardAgent ? (
        <div className="flex justify-end border-t border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-2)]">
          <Button
            disabled={busy}
            intent="ghost"
            size="xs"
            onClick={() => setConfirming({ kind: "agent" })}
          >
            Discard all of the agent's changes
          </Button>
        </div>
      ) : null}
      <Modal
        actions={
          <div className="flex justify-end gap-[var(--space-2)]">
            <Button intent="secondary" size="sm" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button intent="danger" loading={busy} size="sm" onClick={() => void confirm()}>
              {confirming?.kind === "turn"
                ? "Revert turn"
                : confirming?.kind === "creation"
                  ? "Undo creation"
                  : confirming?.kind === "unavailable-creations"
                    ? "Discard unavailable new records"
                    : "Discard the agent's changes"}
            </Button>
          </div>
        }
        open={canConfirm}
        size="sm"
        title={
          confirming?.kind === "turn"
            ? `Revert agent turn ${confirming.number}?`
            : confirming?.kind === "creation"
              ? `Undo creation of ${confirming.record}?`
              : confirming?.kind === "unavailable-creations"
                ? "Discard unavailable new records?"
                : "Discard all of the agent's changes?"
        }
        onClose={() => setConfirming(null)}
      >
        <p className="m-[var(--space-0)] text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-secondary)]">
          {confirming?.kind === "turn"
            ? `This removes the ${plural(confirming.group.entries.length, "unsaved value")} this turn set. It does not bring back values that an earlier turn or you had set in the same cells before it.`
            : confirming?.kind === "creation"
              ? "This removes the new record, its unsaved edits, and all comments and suggestions on the record and its fields."
              : confirming?.kind === "unavailable-creations"
                ? "This permanently removes the unavailable new records and their unsaved edits. It keeps visible changes and published records."
                : `This removes all ${plural(agentCount, "unsaved value")} the agent has set in this session${pulledCount > 0 ? `, including ${pulledCount} you pulled from a thread` : ""}. Your own edits stay. It does not bring back values the agent replaced.`}
        </p>
      </Modal>
    </section>
  );
}
