"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { DataModel } from "arrusted/data";
import type { RecordImport } from "arrusted/import/server";
import { DataImporter } from "arrusted/import/ui";
import { previewMappedCsvRecords, previewRecords, saveRecords } from "./actions";

function previewValue(value: unknown) {
  if (value === undefined) return "Unchanged";
  if (value === null) return "Clear";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function RecordEntry({
  models,
  initialDate,
}: {
  models: readonly DataModel[];
  initialDate: string;
}) {
  const router = useRouter();
  const [modelId, setModelId] = useState(models[0]?.id ?? "");
  const model = models.find((candidate) => candidate.id === modelId);
  const fields =
    model?.fields.filter(
      (field) =>
        !field.aliasOf &&
        !field.readOnly &&
        field.lifecycle !== "retired" &&
        field.storage !== "custom",
    ) ?? [];
  const [asOf, setAsOf] = useState(initialDate);
  const [entry, setEntry] = useState<"record" | "csv" | "proposal">("record");
  const [importerBusy, setImporterBusy] = useState(false);
  const [proposal, setProposal] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<"mainline" | "draft">("mainline");
  const [review, setReview] = useState<{
    input: RecordImport;
    revision: string;
    mode: "mainline" | "draft";
  } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const reviewFields = fields.filter((field) =>
    review?.input.rows.some((row) => Object.hasOwn(row.values, field.id)),
  );
  if (!model) return null;
  function resetReview() {
    setReview(null);
    setMessage("");
    setError("");
  }
  function fail(error: unknown) {
    setError(
      error instanceof Error
        ? error.message
        : "Could not complete the request. Retry the same Save if its result is uncertain.",
    );
  }
  function preview() {
    resetReview();
    startTransition(async () => {
      try {
        const rows = [
          {
            values: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "")),
          },
        ];
        const input: RecordImport =
          entry === "proposal"
            ? JSON.parse(proposal)
            : {
                model: modelId,
                asOf,
                requestId: crypto.randomUUID(),
                rows,
              };
        if (!models.some((model) => model.id === input.model))
          throw new Error("This proposal belongs to another table. Open that table to review it.");
        const result = await previewRecords(input, mode);
        if ("error" in result) {
          setError(result.error);
          return;
        }
        setModelId(input.model);
        setReview({ input: result.input, revision: result.schemaRevisionId, mode });
      } catch (error) {
        fail(error);
      }
    });
  }
  function save() {
    if (!review) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await saveRecords(review.input, review.mode, review.revision);
        if ("error" in result) {
          setError(result.error);
          return;
        }
        setMessage(
          `${result.count} row${result.count === 1 ? "" : "s"} ${review.mode === "draft" ? "saved as drafts for review" : "saved"}. Change ${result.changeSetId}.`,
        );
        setReview(null);
        setValues({});
        router.refresh();
      } catch (error) {
        fail(error);
      }
    });
  }
  return (
    <details className="record-entry">
      <summary>Add records or import CSV</summary>
      <fieldset disabled={pending || review !== null}>
        <legend>Record entry</legend>
        {entry !== "csv" && models.length > 1 ? (
          <label>
            Table
            <select
              value={modelId}
              onChange={(event) => {
                setModelId(event.target.value);
                setValues({});
                resetReview();
              }}
            >
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {String(model.label ?? model.name)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {entry !== "csv" ? (
          <label>
            Effective date
            <input
              type="date"
              value={asOf}
              onChange={(event) => {
                setAsOf(event.target.value);
                resetReview();
              }}
            />
          </label>
        ) : null}
        <label>
          Entry method
          <select
            disabled={pending || review !== null || importerBusy}
            value={entry}
            onChange={(event) => {
              setEntry(event.target.value as "record" | "csv" | "proposal");
              resetReview();
            }}
          >
            <option value="record">New record</option>
            <option value="csv">Import CSV</option>
            <option value="proposal">Agent proposal JSON</option>
          </select>
        </label>
        {entry === "csv" ? (
          <DataImporter
            initialDate={asOf}
            initialModelId={modelId}
            models={models}
            onBusyChange={setImporterBusy}
            onComplete={() => router.refresh()}
            onPreview={previewMappedCsvRecords}
            onSave={async ({ frozenInput, mode: saveMode, schemaRevisionId }) => {
              const result = await saveRecords(
                frozenInput as RecordImport,
                saveMode,
                schemaRevisionId,
              );
              if ("error" in result) return { ok: false, error: result.error };
              return { ok: true, count: result.count, changeSetId: result.changeSetId };
            }}
          />
        ) : entry === "record" ? (
          <>
            {fields.map((field) => (
              <label key={field.id}>
                {String(field.label ?? field.name)}
                {field.required ? " (required for new records)" : ""}
                {field.type === "enum" || field.type === "bool" ? (
                  <select
                    value={values[field.id] ?? ""}
                    onChange={(event) =>
                      setValues((values) => ({ ...values, [field.id]: event.target.value }))
                    }
                  >
                    <option value="">Leave empty</option>
                    {(field.type === "bool"
                      ? [
                          { id: "true", label: "True" },
                          { id: "false", label: "False" },
                        ]
                      : (field.option_set ?? [])
                    ).map((option) => (
                      <option key={option.id} value={option.id}>
                        {String(option.label ?? option.id)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={field.type === "date" ? "date" : "text"}
                    value={values[field.id] ?? ""}
                    onChange={(event) =>
                      setValues((values) => ({ ...values, [field.id]: event.target.value }))
                    }
                    placeholder={
                      [
                        "json",
                        "money_rate",
                        "relation_list",
                        "known_aliases",
                        "text_list",
                      ].includes(field.type)
                        ? "JSON value"
                        : field.type === "relation"
                          ? "Related record ID"
                          : undefined
                    }
                  />
                )}
              </label>
            ))}
          </>
        ) : (
          <label>
            Proposal JSON
            <textarea
              rows={8}
              value={proposal}
              onChange={(event) => setProposal(event.target.value)}
            />
          </label>
        )}
        {entry !== "csv" ? (
          <>
            <label>
              Save as
              <select
                value={mode}
                onChange={(event) => setMode(event.target.value as "mainline" | "draft")}
              >
                <option value="mainline">Apply directly</option>
                <option value="draft">Drafts for review</option>
              </select>
            </label>
            <button type="button" onClick={preview}>
              Preview changes
            </button>
          </>
        ) : null}
      </fieldset>
      {review ? (
        <section aria-label="Import preview">
          <h3>
            Review {review.input.rows.length} row{review.input.rows.length === 1 ? "" : "s"} ·{" "}
            {review.input.asOf}
          </h3>
          <p>
            {review.mode === "draft"
              ? "Save these rows as drafts for review in Canvas."
              : "Apply these rows directly."}{" "}
            {review.input.rows.some((row) => row.recordId !== undefined)
              ? "Matched rows update existing records; other rows create new records."
              : "Each row creates a new record."}
          </p>
          <div className="record-preview">
            <table>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Action</th>
                  {reviewFields.map((field) => (
                    <th key={field.id}>{String(field.label ?? field.name)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {review.input.rows.map((row, index) => (
                  <tr key={index}>
                    <td>{index + 1}</td>
                    <td>{row.recordId ? "Update" : "New record"}</td>
                    {reviewFields.map((field) => (
                      <td key={field.id}>{previewValue(row.values[field.id])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className="primary" disabled={pending} onClick={save}>
            {pending ? "Saving…" : review.mode === "draft" ? "Save drafts" : "Apply records"}
          </button>{" "}
          <button type="button" disabled={pending} onClick={() => setReview(null)}>
            Back to editing
          </button>
        </section>
      ) : null}
      {pending && !review ? <p role="status">Checking records…</p> : null}
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </details>
  );
}
