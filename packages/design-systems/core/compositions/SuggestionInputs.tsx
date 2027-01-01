"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { rejectUnknownKeys, requirePlainObject } from "../../../engines/format/spec-primitives";
import { Button } from "../components/Button";
import { TextField } from "../components/FormControls";
import type { DataTableFilter } from "./DataTable";
import { FilterToolbar, type FilterToolbarProps } from "./filters/FilterToolbar";
import {
  validateFilterMatch,
  validateFiltersForFields,
  type FilterField,
  type FilterMatch,
} from "./filters/filter-contract";
import type { SchemaFormSpec } from "./SchemaForm";
import { prefillSchemaForm } from "./SchemaForm.validation";

type SuggestionInputProps = {
  label: string;
  placeholder?: string;
  /** The app owns the provider and the context shared with it. */
  suggest: (text: string, signal: AbortSignal) => Promise<unknown>;
};

export type FilterProposal = { filters: DataTableFilter[]; filterMatch: FilterMatch };

// Cancel on every keystroke, including while waiting to send the next request.
// A provider can ignore AbortSignal, so check it again before delivering results.
function useSuggestionInput(props: SuggestionInputProps) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle");
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => current.current?.abort(), []);

  function edit(value: string) {
    current.current?.abort();
    setStatus("idle");
    setText(value);
  }

  function request(value: string, receive: (result: unknown) => void, delay = 0) {
    if (!value.trim()) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setStatus("pending");
    const timer = setTimeout(async () => {
      try {
        const result = await props.suggest(value.trim(), signal);
        if (signal.aborted) return;
        receive(result);
        setStatus("idle");
      } catch {
        if (!signal.aborted) setStatus("error");
      }
    }, delay);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }

  return { text, status, edit, request };
}

export type FilterSuggestionInputProps = SuggestionInputProps & {
  fields: readonly FilterField[];
  valueOptions?: FilterToolbarProps["valueOptions"];
  valueFormatters?: FilterToolbarProps["valueFormatters"];
  onApply: (proposal: FilterProposal) => void;
};

/** Key by view to discard an in-flight preview when switching contexts. */
export function FilterSuggestionInput(props: FilterSuggestionInputProps) {
  const input = useSuggestionInput(props);
  const [preview, setPreview] = useState<FilterProposal | null>(null);

  function change(value: string) {
    input.edit(value);
    setPreview(null);
    input.request(
      value,
      (result) => {
        const raw = requirePlainObject(result, "suggestion");
        rejectUnknownKeys(raw, ["filters", "filterMatch"], "suggestion");
        setPreview({
          filters: validateFiltersForFields(raw.filters, props.fields),
          filterMatch: raw.filterMatch === undefined ? "all" : validateFilterMatch(raw.filterMatch),
        });
      },
      300,
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-[var(--space-2)]">
      <TextField
        aria-label={props.label}
        placeholder={props.placeholder}
        value={input.text}
        onValueChange={change}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (input.status === "error") change(input.text);
          }
        }}
      />
      {input.status === "pending" && <span role="status">Suggesting filters…</span>}
      {input.status === "error" && (
        <span role="alert">Couldn’t suggest filters. Rephrase or press Enter to retry.</span>
      )}
      {preview && (
        <div
          role="group"
          aria-label="Suggested filters"
          className="flex flex-wrap items-center gap-[var(--space-2)]"
        >
          <FilterToolbar
            fields={props.fields}
            valueOptions={props.valueOptions}
            valueFormatters={props.valueFormatters}
            filters={preview.filters}
            filterMatch={preview.filterMatch}
            onFiltersChange={(filters) => setPreview({ ...preview, filters })}
            onFilterMatchChange={(filterMatch) => setPreview({ ...preview, filterMatch })}
          />
          <Button
            size="sm"
            onClick={() => {
              props.onApply(preview);
              change("");
            }}
          >
            {preview.filters.length ? "Apply" : "Clear filters"}
          </Button>
          <Button size="sm" intent="ghost" onClick={() => change("")}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

export type RecordEntryInputProps = SuggestionInputProps & {
  template: SchemaFormSpec;
  onStage: (records: SchemaFormSpec[]) => void;
};

/** Key by destination. Append the whole batch to the app's editable buffer. */
export function RecordEntryInput(props: RecordEntryInputProps) {
  const input = useSuggestionInput(props);
  const pending = input.status === "pending";
  function stage() {
    if (pending) return;
    input.request(input.text, (result) => {
      if (!Array.isArray(result) || !result.length) throw new Error("Expected records");
      const records = Array.from(result, (values) => {
        const patch = requirePlainObject(values, "record");
        if (!Object.keys(patch).length) throw new Error("Expected record fields");
        return prefillSchemaForm(props.template, patch);
      });
      props.onStage(records);
      input.edit("");
    });
  }
  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
      <TextField
        aria-label={props.label}
        placeholder={props.placeholder}
        value={input.text}
        onValueChange={input.edit}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          stage();
        }}
      />
      <Button disabled={pending || !input.text.trim()} onClick={stage}>
        {pending ? "Preparing…" : "Stage"}
      </Button>
      {input.status === "error" && (
        <span role="alert">Couldn’t prepare these records. Check the request and try again.</span>
      )}
    </div>
  );
}
