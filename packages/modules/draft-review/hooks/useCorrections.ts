import { useLayoutEffect, useRef, useState } from "react";

import { useToast } from "@autograph/components";
import type { CardRow } from "../helpers/cards";
import type { Field, KernelClient, ModelId, RecordId, Schema } from "@contracts";

import {
  cellKey,
  correctionChanges,
  mergeConflicts,
  proposedValue,
  recordKey,
  visibleProposal,
  type ConflictChoice,
  type CorrectionSession,
  type CorrectionValue,
  type FieldLookup,
  type ProposalCard,
  type RecordConflict,
} from "../helpers/corrections";
import { describeError, isUnknownOutcome } from "../helpers/errors";

type CorrectionResult =
  | { ok: true; change_set: { id: number; discarded_change_set_id: number } }
  | { ok: false; conflicts: RecordConflict[] };

/** Edits to pending proposals. They live here so a reload or a hidden Review keeps them. */
export type ProposalCorrections = {
  /** The field when this host accepts corrections to it, else null. */
  fieldFor: FieldLookup;
  /** Proposals being edited, by change set. */
  sessions: ReadonlyMap<number, CorrectionSession>;
  /** The last proposal this viewer replaced. */
  replacement: { id: number; previousId: number } | null;
  dismissReplacement: () => void;
  start: (card: ProposalCard) => void;
  cancel: (changeSetId: number) => void;
  /** Sets a corrected value. The proposed value removes the correction. */
  edit: (changeSetId: number, row: CardRow, field: Field, value: CorrectionValue) => void;
  choose: (
    changeSetId: number,
    modelId: ModelId,
    recordId: RecordId,
    choice: ConflictChoice,
  ) => void;
  /** Resolves true once the replacement is submitted. It is never approved here. */
  submit: (changeSetId: number) => Promise<boolean>;
};

type State = {
  scope: object;
  sessions: ReadonlyMap<number, CorrectionSession>;
  replacement: ProposalCorrections["replacement"];
};
const emptyState = (scope: object): State => ({ scope, sessions: new Map(), replacement: null });

export function useCorrections({
  client,
  scope,
  schema,
  canCorrectField,
  refetch,
}: {
  client: KernelClient;
  /** Changes identity with the workspace. Edits never cross it. */
  scope: object;
  schema: Schema | null;
  canCorrectField: ((modelId: ModelId, fieldId: string) => boolean) | undefined;
  refetch: () => Promise<void>;
}): ProposalCorrections | undefined {
  const toast = useToast();
  const [state, setState] = useState<State>(() => emptyState(scope));
  // Handlers read the ref, which also excludes a second submit before a render.
  const latest = useRef(state);
  useLayoutEffect(() => {
    if (latest.current.scope !== scope) latest.current = emptyState(scope);
  }, [scope]);

  if (!canCorrectField) return undefined;

  const write = (next: Partial<State>) => {
    // A response for an earlier workspace has nothing to update.
    if (latest.current.scope !== scope) return;
    latest.current = { ...latest.current, ...next };
    setState(latest.current);
  };
  const setSession = (id: number, session: CorrectionSession | null) => {
    const sessions = new Map(latest.current.sessions);
    if (session) sessions.set(id, session);
    else sessions.delete(id);
    write({ sessions });
  };
  const update = (id: number, next: Partial<CorrectionSession>) => {
    const session = latest.current.sessions.get(id);
    if (session) setSession(id, { ...session, ...next });
  };
  /** The session, unless its request is out and must not change. */
  const editable = (id: number) => {
    const session = latest.current.sessions.get(id);
    return session && !session.submitting && !session.retryKey ? session : null;
  };

  const refreshConflicts = async (id: number, conflicts: CorrectionSession["conflicts"]) => {
    update(id, { submitting: true, conflicts, refreshRequired: true, retryKey: undefined });
    try {
      await refetch();
      update(id, { submitting: false, refreshRequired: false, error: null });
    } catch {
      update(id, {
        submitting: false,
        error: "Could not load the latest values. Your edits are kept.",
      });
    }
    return false;
  };

  const submit = async (id: number): Promise<boolean> => {
    if (latest.current.scope !== scope) return false;
    const session = latest.current.sessions.get(id);
    if (!session || session.submitting) return false;
    if (session.refreshRequired) return refreshConflicts(id, session.conflicts);
    const ready = correctionChanges(session);
    if (ready.blocked !== null) return false;
    const idempotencyKey = session.retryKey ?? globalThis.crypto.randomUUID();
    update(id, { submitting: true, error: null });

    let result: CorrectionResult;
    try {
      result = await client.postJson<CorrectionResult>("/api/draft/correct", {
        change_set_id: id,
        idempotencyKey,
        ...ready.changes,
      });
    } catch (error) {
      if (latest.current.scope !== scope) return false;
      const unknown = isUnknownOutcome(error);
      const message = unknown
        ? "Could not confirm the result. Your edits are kept. Submit again to check."
        : `Corrections were not submitted: ${describeError(error)}`;
      update(id, {
        submitting: false,
        error: message,
        retryKey: unknown ? idempotencyKey : undefined,
      });
      // The refresh can remove this card, and its message, if the proposal was decided.
      if (unknown) toast.warning("Could not confirm the result. Check Review for a replacement.");
      else toast.error(message);
      await refetch().catch(() => {});
      return false;
    }

    if (!result.ok)
      return refreshConflicts(id, mergeConflicts(session.conflicts, result.conflicts));

    const replacement = { id: result.change_set.id, previousId: id };
    // Keep this card locked while it still represents the superseded draft.
    write({ replacement });
    if (latest.current.scope !== scope) return true;
    try {
      await refetch();
      setSession(id, null);
      toast.success(`Submitted draft #${replacement.id} for review.`);
    } catch {
      toast.warning(
        `Submitted draft #${replacement.id} for review, but failed to refresh. Try reloading.`,
      );
    }
    return true;
  };

  const current = state.scope === scope ? state : null;
  return {
    fieldFor: (modelId, fieldId) => {
      const field = schema?.models
        .find((model) => model.id === modelId)
        ?.fields.find((item) => item.id === fieldId);
      return field &&
        field.mutable !== false &&
        field.lifecycle !== "retired" &&
        canCorrectField(modelId, fieldId)
        ? field
        : null;
    },
    sessions: current?.sessions ?? new Map(),
    replacement: current?.replacement ?? null,
    dismissReplacement: () => write({ replacement: null }),
    start: (card) =>
      setSession(card.change_set_id, {
        records: new Set(card.rows.map((row) => recordKey(row.model_id, row.record_id))),
        visible: visibleProposal(card),
        edits: new Map(),
        conflicts: [],
        submitting: false,
        error: null,
      }),
    cancel: (id) => {
      if (editable(id)) setSession(id, null);
    },
    edit: (id, row, field, value) => {
      const session = editable(id);
      if (!session) return;
      const key = cellKey(row, field.id);
      const edits = new Map(session.edits);
      if (value === proposedValue(row.diffByField.get(field.id))) edits.delete(key);
      else
        edits.set(key, {
          modelId: row.model_id,
          recordId: row.record_id,
          effectiveStart: row.effective_start,
          field,
          value,
        });
      update(id, { edits });
    },
    choose: (id, modelId, recordId, choice) => {
      const session = editable(id);
      if (!session) return;
      update(id, {
        conflicts: session.conflicts.map((conflict) =>
          conflict.modelId === modelId && conflict.recordId === recordId
            ? { ...conflict, choice }
            : conflict,
        ),
      });
    },
    submit,
  };
}
