// Controls for correcting a pending proposal in place: one input per editable
// cell, and the keep/drop choice for each record that changed underneath it.
import { useId, type ReactNode } from "react";

import { Button, InlineBanner, Select, TextArea, TextField } from "@autograph/components";
import type { Field } from "@contracts";

import {
  correctionChanges,
  correctionProblem,
  recordKey,
  type CorrectionEdit,
  type CorrectionSession,
  type CorrectionValue,
} from "../helpers/corrections";
import type { CardRow } from "../helpers/cards";
import type { ProposalCorrections } from "../hooks/useCorrections";
import type { RenderPrimaryCell } from "./card-view";

const CAPTION = "text-[length:var(--text-caption)] text-[var(--color-text-muted)]";

export function CorrectionInput({
  field,
  proposed,
  edit,
  disabled,
  labelledBy,
  onChange,
}: {
  field: Field;
  proposed: CorrectionValue;
  edit: CorrectionEdit | undefined;
  disabled: boolean;
  /** Ids of the record and date cells, so each input names its own row. */
  labelledBy: string;
  onChange: (value: CorrectionValue) => void;
}): ReactNode {
  const id = useId();
  const value = edit ? edit.value : proposed;
  const problem = edit ? correctionProblem(edit) : null;
  const status = problem ?? (value === null ? "No value" : null);
  const shared = {
    disabled,
    value: value === null ? "" : String(value),
    "aria-labelledby": `${id}-label ${labelledBy}`,
    "aria-invalid": problem !== null,
    "aria-describedby": status ? `${id}-status` : undefined,
  };
  return (
    <div
      data-correction={field.id}
      className="mt-[var(--space-2)] flex min-w-[12rem] flex-col gap-[var(--space-1)]"
    >
      <span id={`${id}-label`} className="sr-only">
        Correct {field.label}
      </span>
      {field.type === "text" ? (
        <TextArea {...shared} rows={2} onValueChange={onChange} />
      ) : field.type === "bool" || field.type === "enum" ? (
        <Select
          {...shared}
          size="sm"
          options={[
            { value: "", label: "No value", disabled: field.required },
            ...(field.type === "bool"
              ? [
                  { value: "true", label: "Yes" },
                  { value: "false", label: "No" },
                ]
              : (field.option_set ?? [])
                  .filter((option) => option.lifecycle !== "retired" || option.id === value)
                  .map((option) => ({ value: option.id, label: option.label }))),
          ]}
          onValueChange={(next) =>
            onChange(next === "" ? null : field.type === "bool" ? next === "true" : next)
          }
        />
      ) : (
        <TextField
          {...shared}
          size="sm"
          type={field.type === "date" ? "date" : "text"}
          inputMode={field.type === "number" ? "decimal" : undefined}
          onValueChange={(next) => onChange(next.trim())}
        />
      )}
      <div className="flex items-center gap-[var(--space-1)]">
        {status ? (
          <span
            id={`${id}-status`}
            className={
              problem
                ? "text-[length:var(--text-caption)] text-[var(--color-status-danger)]"
                : CAPTION
            }
          >
            {status}
          </span>
        ) : null}
        {!field.required && value !== null ? (
          <Button intent="ghost" size="xs" disabled={disabled} onClick={() => onChange(null)}>
            Clear
          </Button>
        ) : null}
        {edit ? (
          <Button intent="ghost" size="xs" disabled={disabled} onClick={() => onChange(proposed)}>
            Undo
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Replaces Approve and Reject while a proposal is edited. */
export function CorrectionActions({
  id,
  session,
  corrections,
  size,
}: {
  id: number;
  session: CorrectionSession;
  corrections: ProposalCorrections;
  size: "xs" | "sm";
}): ReactNode {
  return (
    <div className="flex gap-[var(--space-2)]">
      <Button
        intent="ghost"
        size={size}
        disabled={session.submitting || !!session.retryKey}
        onClick={() => corrections.cancel(id)}
      >
        Cancel edits
      </Button>
      <Button
        intent="primary"
        size={size}
        loading={session.submitting}
        disabled={
          session.submitting ||
          (!session.refreshRequired && correctionChanges(session).blocked !== null)
        }
        onClick={() => void corrections.submit(id)}
      >
        {session.refreshRequired ? "Retry loading values" : "Submit for review"}
      </Button>
    </div>
  );
}

export function CorrectionPanel({
  rows,
  id,
  session,
  corrections,
  renderPrimaryCell,
}: {
  id: number;
  session: CorrectionSession;
  corrections: ProposalCorrections;
  rows: readonly CardRow[];
  renderPrimaryCell: RenderPrimaryCell;
}): ReactNode {
  const name = useId();
  const { conflicts } = session;
  const { blocked } = correctionChanges(session);
  return (
    <section
      aria-label="Edit proposal"
      className="flex flex-col gap-[var(--space-3)] border-b border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)]"
    >
      <p className={`m-[var(--space-0)] ${CAPTION}`}>
        Submitting replaces this proposal with a new one that still needs approval. Values without
        an input stay as proposed.
      </p>
      {session.error ? <InlineBanner tone="danger" title={session.error} /> : null}
      {!session.refreshRequired && conflicts.length > 0 ? (
        <>
          <InlineBanner
            tone="warning"
            title={
              conflicts.length === 1
                ? "1 record changed after this proposal was submitted"
                : `${conflicts.length} records changed after this proposal was submitted`
            }
            description="Your edits are kept. Choose what to do with each changed record, then submit again."
          />
          {conflicts.map(({ modelId, recordId, observedOrder, choice, deleted }) => {
            const key = recordKey(modelId, recordId);
            const row = rows.find((item) => recordKey(item.model_id, item.record_id) === key);
            return (
              <fieldset
                key={`${key}:${observedOrder}`}
                data-record-conflict={recordId}
                disabled={session.submitting || !!session.retryKey}
                className="m-[var(--space-0)] flex flex-wrap items-center gap-[var(--space-3)] border-0 p-[var(--space-0)] text-[length:var(--text-body)]"
              >
                <legend className="p-[var(--space-0)]">
                  {row ? renderPrimaryCell(row) : "A changed record"}
                </legend>
                {deleted ? (
                  <p>
                    This record was deleted on or before a proposed edit. Drop it to submit the
                    other changes, or cancel and restore the record before trying again.
                  </p>
                ) : null}
                {(deleted ? (["drop"] as const) : (["keep", "drop"] as const)).map((option) => (
                  <label key={option} className="flex items-center gap-[var(--space-1-5)]">
                    <input
                      type="radio"
                      name={`${name}:${key}`}
                      checked={choice === option}
                      onChange={() => corrections.choose(id, modelId, recordId, option)}
                    />
                    {option === "keep"
                      ? "Keep the proposed changes"
                      : "Drop this record from the proposal"}
                  </label>
                ))}
              </fieldset>
            );
          })}
        </>
      ) : null}
      {blocked && !session.submitting && !session.refreshRequired ? (
        <p className={`m-[var(--space-0)] ${CAPTION}`}>{blocked}</p>
      ) : null}
    </section>
  );
}
