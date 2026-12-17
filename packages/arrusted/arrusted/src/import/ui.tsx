"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import type { DataModel } from "../../../../generated-app-runtime/data";
import { fingerprintHeaders, maxImportBytes, profileImportCsv } from "./csv";
import {
  applyImportMapping,
  autoSuggestImportMapping,
  editableImportFields,
  fieldDisplayLabel,
  formatAgentImportHandoff,
  relationLookupCandidates,
  uniqueMatchFields,
  type ImportMapping,
  type ImportMappingIssue,
} from "./mapping";

export type DataImporterPreviewRow = {
  recordId?: string;
  values: Record<string, unknown>;
};

export type DataImporterPreviewPayload = {
  model: string;
  asOf: string;
  requestId: string;
  mode: "mainline" | "draft";
  mapping: ImportMapping;
  rows: readonly Record<string, string>[];
};

export type DataImporterPreviewResult =
  | {
      ok: true;
      schemaRevisionId: string;
      rows: DataImporterPreviewRow[];
      /** Opaque host-owned payload passed verbatim back into `onSave` / `onStageToCanvas`. */
      frozenInput: unknown;
    }
  | {
      ok: false;
      error: string;
      issues?: ImportMappingIssue[];
    };

export type DataImporterSaveResult =
  | { ok: true; count: number; changeSetId?: number | string; message?: string }
  | { ok: false; error: string };

export type DataImporterProps = {
  models: readonly DataModel[];
  initialModelId?: string;
  initialDate: string;
  /** Optional saved mappings recalled automatically by header fingerprint. */
  savedMappings?: readonly ImportMapping[];
  /** Host server action / API call that runs relation lookup + dry-run validation. */
  onPreview: (payload: DataImporterPreviewPayload) => Promise<DataImporterPreviewResult>;
  /** Host server action / API call that commits the previewed import. */
  onSave: (input: {
    frozenInput: unknown;
    mode: "mainline" | "draft";
    schemaRevisionId: string;
    mapping: ImportMapping;
  }) => Promise<DataImporterSaveResult>;
  /** Optional callback to stage the previewed rows directly into a Canvas session. */
  onStageToCanvas?: (input: {
    frozenInput: unknown;
    rows: DataImporterPreviewRow[];
    model: string;
    asOf: string;
  }) => Promise<DataImporterSaveResult>;
  /** Optional 1-shot AI mapping suggestion hook supplied by the host app or MCP agent. */
  onSuggestMapping?: (input: {
    model: DataModel;
    headers: readonly string[];
    sampleRows: readonly Record<string, string>[];
    currentMapping: ImportMapping;
  }) => Promise<ImportMapping>;
  /** Optional callback to persist the mapping for 1-click repeat imports. */
  onSaveMapping?: (mapping: ImportMapping) => Promise<void>;
  /** Optional callback invoked after a successful save or stage. */
  onComplete?: (result: { count: number; changeSetId?: number | string }) => void;
  /** Optional callback notified whenever preview or save is in flight / locked. */
  onBusyChange?: (busy: boolean) => void;
  className?: string;
};

function formatPreviewCell(value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "Clear";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function DataImporter({
  models,
  initialModelId,
  initialDate,
  savedMappings,
  onPreview,
  onSave,
  onStageToCanvas,
  onSuggestMapping,
  onSaveMapping,
  onComplete,
  onBusyChange,
  className,
}: DataImporterProps) {
  const [modelId, setModelId] = useState(initialModelId ?? models[0]?.id ?? "");
  const [asOf, setAsOf] = useState(initialDate);
  const [mode, setMode] = useState<"mainline" | "draft">("mainline");
  const [fileName, setFileName] = useState<string>("");
  const [pasteMode, setPasteMode] = useState(false);
  const [rawCsv, setRawCsv] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [parsedRows, setParsedRows] = useState<Record<string, string>[]>([]);
  const [sampleValuesByCol, setSampleValuesByCol] = useState<Record<string, string[]>>({});
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [matchedSavedName, setMatchedSavedName] = useState<string | null>(null);
  const [unresolvedEnums, setUnresolvedEnums] = useState<Record<string, string[]>>({});
  const [relationFieldsNeedingLookup, setRelationFieldsNeedingLookup] = useState<string[]>([]);
  const [saveMappingChecked, setSaveMappingChecked] = useState(false);
  const [mappingName, setMappingName] = useState("");
  const [previewState, setPreviewState] = useState<{
    schemaRevisionId: string;
    rows: DataImporterPreviewRow[];
    frozenInput: unknown;
    mode: "mainline" | "draft";
  } | null>(null);
  const [uncertainCommit, setUncertainCommit] = useState<"save" | "stage" | null>(null);
  const [error, setError] = useState("");
  const [issues, setIssues] = useState<ImportMappingIssue[]>([]);
  const [statusMessage, setStatusMessage] = useState("");
  const [copiedHandoff, setCopiedHandoff] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [pending, startTransition] = useTransition();

  const model = useMemo(
    () => models.find((candidate) => candidate.id === modelId) ?? models[0],
    [models, modelId],
  );
  const fields = useMemo(() => (model ? editableImportFields(model) : []), [model]);
  const fieldsById = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);
  const uniqueFields = useMemo(() => (model ? uniqueMatchFields(model) : []), [model]);
  const mappedFieldIds = useMemo(
    () => new Set(Object.values(mapping?.columns ?? {}).filter(Boolean)),
    [mapping],
  );
  const previewFields = useMemo(
    () =>
      previewState
        ? fields.filter((field) =>
            previewState.rows.some((row) => Object.hasOwn(row.values, field.id)),
          )
        : [],
    [fields, previewState],
  );

  const isLocked = pending || previewState !== null || uncertainCommit !== null;
  useEffect(() => {
    onBusyChange?.(isLocked);
    return () => {
      onBusyChange?.(false);
    };
  }, [isLocked, onBusyChange]);

  if (!model) return null;
  const activeModel: DataModel = model;

  function clearFeedback() {
    setError("");
    setIssues([]);
    setStatusMessage("");
    setPreviewState(null);
  }

  function resetLoadedSource() {
    setFileName("");
    setRawCsv("");
    setHeaders([]);
    setParsedRows([]);
    setSampleValuesByCol({});
    setMapping(null);
    setMatchedSavedName(null);
    setUnresolvedEnums({});
    setRelationFieldsNeedingLookup([]);
  }

  function applyCsvSource(csvText: string, sourceName: string, targetModel: DataModel) {
    clearFeedback();
    try {
      const { parsed, profile } = profileImportCsv(csvText, {
        sampleRowLimit: 10,
        sampleValueLimit: 3,
      });
      const samples: Record<string, string[]> = {};
      for (const col of profile.columns) {
        samples[col.column] = col.sampleValues;
      }
      const suggestion = autoSuggestImportMapping({
        model: targetModel,
        models,
        headers: parsed.headers,
        sampleRows: parsed.rows,
        savedMappings,
      });
      setFileName(sourceName);
      setRawCsv(csvText);
      setHeaders(parsed.headers);
      setParsedRows(parsed.rows);
      setSampleValuesByCol(samples);
      setMapping(suggestion.mapping);
      setMatchedSavedName(
        suggestion.matchedSavedMapping
          ? (suggestion.matchedSavedMapping.name ?? `${targetModel.name} saved mapping`)
          : null,
      );
      setUnresolvedEnums(suggestion.unresolvedEnums);
      setRelationFieldsNeedingLookup(suggestion.relationFieldsNeedingLookup);
      setMappingName(suggestion.matchedSavedMapping?.name ?? sourceName.replace(/\.csv$/iu, ""));
    } catch (err) {
      resetLoadedSource();
      setError(err instanceof Error ? err.message : "Could not read CSV file.");
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    if (file.size > maxImportBytes) {
      clearFeedback();
      resetLoadedSource();
      setError("Choose a CSV file no larger than 512 KiB.");
      return;
    }
    const text = await file.text();
    applyCsvSource(text, file.name, activeModel);
  }

  function handleModelChange(nextModelId: string) {
    setModelId(nextModelId);
    const nextModel = models.find((candidate) => candidate.id === nextModelId);
    if (nextModel && rawCsv) {
      applyCsvSource(rawCsv, fileName || "pasted.csv", nextModel);
    } else {
      clearFeedback();
      setMapping(null);
    }
  }

  function syncDiagnosticsFromMapping(nextMapping: ImportMapping) {
    const normalizedMapping: ImportMapping = {
      ...nextMapping,
      model: activeModel.id,
      headerFingerprint: fingerprintHeaders(headers),
    };
    const nextSuggestion = autoSuggestImportMapping({
      model: activeModel,
      models,
      headers,
      sampleRows: parsedRows,
      savedMappings: [normalizedMapping],
    });
    setUnresolvedEnums(nextSuggestion.unresolvedEnums);
    setRelationFieldsNeedingLookup(nextSuggestion.relationFieldsNeedingLookup);
    return nextSuggestion;
  }

  function updateColumnMapping(column: string, targetFieldId: string) {
    if (!mapping) return;
    clearFeedback();
    const nextColumns = { ...mapping.columns, [column]: targetFieldId };
    const mappedTargets = new Set(Object.values(nextColumns).filter(Boolean));
    // Preserve explicit user matchBy choice (including "Always create new records" = undefined),
    // only clearing matchBy if its mapped column was removed.
    const preservedMatchBy =
      mapping.matchBy && mappedTargets.has(mapping.matchBy) ? mapping.matchBy : undefined;
    const candidateMapping: ImportMapping = {
      ...mapping,
      columns: nextColumns,
      matchBy: preservedMatchBy,
    };
    const nextSuggestion = syncDiagnosticsFromMapping(candidateMapping);
    setMapping({
      ...nextSuggestion.mapping,
      columns: nextColumns,
      matchBy: preservedMatchBy,
    });
  }

  function updateEnumValue(fieldId: string, rawValue: string, optionId: string) {
    if (!mapping) return;
    clearFeedback();
    const nextFieldMap = { ...(mapping.enumValues?.[fieldId] ?? {}) };
    if (optionId) nextFieldMap[rawValue] = optionId;
    else delete nextFieldMap[rawValue];
    setMapping({
      ...mapping,
      enumValues: {
        ...(mapping.enumValues ?? {}),
        [fieldId]: nextFieldMap,
      },
    });
  }

  function updateRelationLookup(fieldId: string, lookupFieldId: string) {
    if (!mapping) return;
    clearFeedback();
    const nextLookup = { ...(mapping.relationLookup ?? {}) };
    if (lookupFieldId) nextLookup[fieldId] = lookupFieldId;
    else delete nextLookup[fieldId];
    setMapping({
      ...mapping,
      relationLookup: nextLookup,
    });
  }

  function updateMatchBy(nextMatchBy: string) {
    if (!mapping) return;
    clearFeedback();
    setMapping({
      ...mapping,
      matchBy: nextMatchBy || undefined,
    });
  }

  function handleSuggestMapping() {
    if (!mapping || !onSuggestMapping) return;
    clearFeedback();
    startTransition(async () => {
      try {
        const proposed = await onSuggestMapping({
          model: activeModel,
          headers,
          sampleRows: parsedRows.slice(0, 10),
          currentMapping: mapping,
        });
        const normalizedProposed: ImportMapping = {
          ...proposed,
          model: activeModel.id,
          headerFingerprint: fingerprintHeaders(headers),
        };
        const nextSuggestion = syncDiagnosticsFromMapping(normalizedProposed);
        const mergedRelationLookup = {
          ...nextSuggestion.mapping.relationLookup,
          ...normalizedProposed.relationLookup,
        };
        setMapping({
          ...normalizedProposed,
          ...(Object.keys(mergedRelationLookup).length > 0
            ? { relationLookup: mergedRelationLookup }
            : {}),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not generate mapping suggestion.");
      }
    });
  }

  async function handleCopyAgentHandoff() {
    const prompt = formatAgentImportHandoff({
      model: activeModel,
      fileName: fileName || undefined,
      headers,
      sampleRows: parsedRows.slice(0, 3),
    });
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedHandoff(true);
      setTimeout(() => setCopiedHandoff(false), 2500);
    } catch {
      setError("Could not copy to clipboard.");
    }
  }

  function handlePreview() {
    if (!mapping) return;
    clearFeedback();
    // Run fast local validation first so obvious enum/mapping errors appear instantaneously.
    const localCheck = applyImportMapping({
      model: activeModel,
      rows: parsedRows,
      mapping,
      models,
      allowUnresolvedRelations: true,
    });
    if (localCheck.issues.length > 0) {
      setIssues(localCheck.issues);
      setError(localCheck.issues[0]!.message);
      return;
    }

    startTransition(async () => {
      try {
        const result = await onPreview({
          model: activeModel.id,
          asOf,
          requestId: crypto.randomUUID(),
          mode,
          mapping,
          rows: parsedRows,
        });
        if (!result.ok) {
          setError(result.error);
          setIssues(result.issues ?? []);
          return;
        }
        setPreviewState({
          schemaRevisionId: result.schemaRevisionId,
          rows: result.rows,
          frozenInput: result.frozenInput,
          mode,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Preview failed. Check your values.");
      }
    });
  }

  function handleCommit(stageToCanvas: boolean) {
    if (!previewState || !mapping) return;
    setError("");
    startTransition(async () => {
      let completedResult: { count: number; changeSetId?: number | string } | null = null;
      try {
        const result =
          stageToCanvas && onStageToCanvas
            ? await onStageToCanvas({
                frozenInput: previewState.frozenInput,
                rows: previewState.rows,
                model: activeModel.id,
                asOf,
              })
            : await onSave({
                frozenInput: previewState.frozenInput,
                mode: previewState.mode,
                schemaRevisionId: previewState.schemaRevisionId,
                mapping,
              });
        if (!result.ok) {
          // Definitive server rejection (not_applied): safe to edit mapping and retry.
          setUncertainCommit(null);
          setError(result.error);
          return;
        }
        setUncertainCommit(null);
        let mappingWarning = "";
        if (saveMappingChecked && onSaveMapping) {
          try {
            await onSaveMapping({
              ...mapping,
              name: mappingName.trim() || `${activeModel.name} import`,
            });
          } catch (saveMapErr) {
            mappingWarning = ` (Warning: could not save reusable mapping — ${
              saveMapErr instanceof Error ? saveMapErr.message : "unknown error"
            })`;
          }
        }
        setStatusMessage(
          (result.message ??
            `${result.count} row${result.count === 1 ? "" : "s"} ${
              stageToCanvas
                ? "staged to Canvas"
                : previewState.mode === "draft"
                  ? "saved as drafts for review"
                  : "saved"
            }${result.changeSetId !== undefined ? ` (change ${result.changeSetId})` : ""}.`) +
            mappingWarning,
        );
        setPreviewState(null);
        setHeaders([]);
        setParsedRows([]);
        setRawCsv("");
        setFileName("");
        setMapping(null);
        completedResult = { count: result.count, changeSetId: result.changeSetId };
      } catch (err) {
        // Transport / response-loss uncertainty: retain the exact frozenInput/requestId
        // and only allow retrying the same action so we never duplicate or switch commit paths.
        setUncertainCommit(stageToCanvas ? "stage" : "save");
        setError(
          err instanceof Error
            ? `${err.message} Retry the same ${stageToCanvas ? "stage" : "Save"} to avoid duplicate records.`
            : `Could not confirm ${stageToCanvas ? "stage" : "Save"}. Retry the same action to avoid duplicate records.`,
        );
      }
      if (completedResult) {
        onComplete?.(completedResult);
      }
    });
  }

  const createCount = previewState ? previewState.rows.filter((row) => !row.recordId).length : 0;
  const updateCount = previewState
    ? previewState.rows.filter((row) => Boolean(row.recordId)).length
    : 0;

  const enumFieldsNeedingAttention = Object.entries(unresolvedEnums).filter(
    ([fieldId, vals]) => mappedFieldIds.has(fieldId) && vals.length > 0,
  );
  const activeRelationLookups = relationFieldsNeedingLookup.filter((fieldId) =>
    mappedFieldIds.has(fieldId),
  );

  return (
    <div
      className={`rounded-lg border border-border-subtle bg-bg-surface p-4 text-sm text-text-primary ${className ?? ""}`}
      data-testid="data-importer"
    >
      {/* Header & target table controls */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border-subtle pb-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-muted">Target table</span>
            <select
              aria-label="Target table"
              className="rounded border border-border-strong bg-bg-surface px-2.5 py-1.5 text-sm"
              disabled={pending || previewState !== null}
              onChange={(event) => handleModelChange(event.target.value)}
              value={model.id}
            >
              {models.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-muted">Effective date</span>
            <input
              aria-label="Effective date"
              className="rounded border border-border-strong bg-bg-surface px-2.5 py-1.5 text-sm"
              disabled={pending || previewState !== null}
              onChange={(event) => {
                clearFeedback();
                setAsOf(event.target.value);
              }}
              type="date"
              value={asOf}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-muted">Save mode</span>
            <select
              aria-label="Save mode"
              className="rounded border border-border-strong bg-bg-surface px-2.5 py-1.5 text-sm"
              disabled={pending || previewState !== null}
              onChange={(event) => {
                clearFeedback();
                setMode(event.target.value as "mainline" | "draft");
              }}
              value={mode}
            >
              <option value="mainline">Save directly</option>
              <option value="draft">Save as drafts for review</option>
            </select>
          </label>
        </div>

        <button
          className="rounded border border-border-strong bg-bg-subtle px-2.5 py-1.5 text-xs font-medium text-text-secondary hover:bg-bg-hover"
          onClick={handleCopyAgentHandoff}
          type="button"
        >
          {copiedHandoff
            ? "Copied prompt for AI agent"
            : "Messy or pivoted file? Copy for AI agent"}
        </button>
      </div>

      {/* Step 1: Source Dropzone / Paste */}
      <div className="mt-4">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            1. Source CSV
          </span>
          <button
            className="text-xs font-medium text-action-primary hover:underline"
            disabled={pending || previewState !== null}
            onClick={() => setPasteMode((prev) => !prev)}
            type="button"
          >
            {pasteMode ? "Upload file instead" : "Paste CSV text"}
          </button>
        </div>

        {pasteMode ? (
          <div className="flex flex-col gap-2">
            <textarea
              aria-label="Paste CSV"
              className="min-h-24 w-full rounded border border-border-strong bg-bg-surface p-2 font-mono text-xs"
              disabled={pending || previewState !== null}
              onChange={(event) => {
                setRawCsv(event.target.value);
                if (headers.length > 0 || mapping !== null) {
                  setHeaders([]);
                  setParsedRows([]);
                  setMapping(null);
                  setMatchedSavedName(null);
                  setUnresolvedEnums({});
                  setRelationFieldsNeedingLookup([]);
                  clearFeedback();
                }
              }}
              placeholder="name,email,status&#10;Ada Lovelace,ada@example.com,active"
              value={rawCsv}
            />
            <div>
              <button
                className="rounded bg-action-primary px-3 py-1.5 text-xs font-medium text-text-inverse hover:bg-action-primary-hover disabled:opacity-50"
                disabled={pending || !rawCsv.trim() || previewState !== null}
                onClick={() => applyCsvSource(rawCsv, "pasted.csv", model)}
                type="button"
              >
                Load pasted CSV
              </button>
            </div>
          </div>
        ) : (
          <label
            className={`flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed px-4 py-5 text-center transition-colors ${
              isDragging
                ? "border-action-primary bg-bg-selected"
                : "border-border-strong bg-bg-subtle hover:bg-bg-hover"
            }`}
            onDragLeave={() => setIsDragging(false)}
            onDragOver={(event) => {
              event.preventDefault();
              setIsDragging(true);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setIsDragging(false);
              if (pending || previewState !== null) return;
              void handleFile(event.dataTransfer.files[0]);
            }}
          >
            <input
              accept=".csv,text/csv"
              aria-label="CSV file"
              className="sr-only"
              disabled={pending || previewState !== null}
              onChange={(event) => void handleFile(event.target.files?.[0])}
              type="file"
            />
            <span className="font-medium text-text-primary">
              {fileName
                ? `${fileName} (${parsedRows.length} row${parsedRows.length === 1 ? "" : "s"})`
                : "Drop a CSV file here or click to browse"}
            </span>
            <span className="mt-1 text-xs text-text-muted">
              Up to 100 rows / 512 KiB · Comma, tab, semicolon, or pipe delimited
            </span>
          </label>
        )}
      </div>

      {/* Step 2: Deterministic Mapping */}
      {mapping && headers.length > 0 && (
        <div className="mt-5 border-t border-border-subtle pt-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                2. Map columns
              </span>
              {matchedSavedName && (
                <span className="rounded bg-status-info-bg px-2 py-0.5 text-xs font-medium text-status-info-ink">
                  Matched saved mapping: {matchedSavedName}
                </span>
              )}
            </div>
            {onSuggestMapping && (
              <button
                className="rounded border border-border-strong bg-bg-surface px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-bg-hover disabled:opacity-50"
                disabled={pending || previewState !== null}
                onClick={handleSuggestMapping}
                type="button"
              >
                Suggest mapping
              </button>
            )}
          </div>

          <div className="overflow-x-auto rounded border border-border-subtle">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-bg-subtle text-text-muted">
                <tr>
                  <th className="border-b border-border-subtle px-3 py-2 font-medium">
                    CSV Column
                  </th>
                  <th className="border-b border-border-subtle px-3 py-2 font-medium">
                    Sample Values
                  </th>
                  <th className="border-b border-border-subtle px-3 py-2 font-medium">
                    Target Field
                  </th>
                </tr>
              </thead>
              <tbody>
                {headers.map((header) => (
                  <tr className="border-b border-border-subtle last:border-b-0" key={header}>
                    <td className="px-3 py-2 font-medium text-text-primary">{header}</td>
                    <td className="px-3 py-2 text-text-muted">
                      {(sampleValuesByCol[header] ?? []).slice(0, 3).join(", ") || "—"}
                    </td>
                    <td className="px-3 py-2">
                      <select
                        aria-label={`Map column ${header}`}
                        className="w-full rounded border border-border-strong bg-bg-surface px-2 py-1 text-xs"
                        disabled={pending || previewState !== null}
                        onChange={(event) => updateColumnMapping(header, event.target.value)}
                        value={mapping.columns[header] ?? ""}
                      >
                        <option value="">Ignore column</option>
                        {fields.map((field) => (
                          <option key={field.id} value={field.id}>
                            {fieldDisplayLabel(field)}
                            {field.required ? " *" : ""}
                            {field.is_unique ? " (unique)" : ""}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Conditional Enum Value Mapper */}
          {enumFieldsNeedingAttention.length > 0 && (
            <div className="mt-4 rounded border border-status-warning bg-status-warning-bg p-3">
              <div className="text-xs font-semibold text-status-warning-ink">
                Map unrecognized enum values
              </div>
              <div className="mt-2 flex flex-col gap-2">
                {enumFieldsNeedingAttention.map(([fieldId, rawValues]) => {
                  const field = fieldsById.get(fieldId);
                  if (!field) return null;
                  return (
                    <div className="flex flex-col gap-1.5" key={fieldId}>
                      <span className="text-xs font-medium text-text-primary">
                        {fieldDisplayLabel(field)}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {rawValues.map((rawValue) => (
                          <label
                            className="flex items-center gap-1.5 rounded border border-border-subtle bg-bg-surface px-2 py-1 text-xs"
                            key={rawValue}
                          >
                            <span className="font-mono text-text-secondary">
                              &ldquo;{rawValue}&rdquo; →
                            </span>
                            <select
                              aria-label={`Map ${fieldDisplayLabel(field)} value ${rawValue}`}
                              className="rounded border border-border-strong bg-bg-surface px-1.5 py-0.5 text-xs"
                              disabled={pending || previewState !== null}
                              onChange={(event) =>
                                updateEnumValue(fieldId, rawValue, event.target.value)
                              }
                              value={mapping.enumValues?.[fieldId]?.[rawValue] ?? ""}
                            >
                              <option value="">Choose option...</option>
                              {(field.option_set ?? []).map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {typeof opt.label === "string" ? opt.label : opt.id}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Conditional Relation Lookup Selector */}
          {activeRelationLookups.length > 0 && (
            <div className="mt-4 rounded border border-border-subtle bg-bg-subtle p-3">
              <div className="text-xs font-semibold text-text-primary">
                Resolve linked records by field
              </div>
              <div className="mt-2 flex flex-wrap gap-3">
                {activeRelationLookups.map((fieldId) => {
                  const field = fieldsById.get(fieldId);
                  if (!field) return null;
                  const candidates = relationLookupCandidates(field, models);
                  return (
                    <label className="flex items-center gap-2 text-xs" key={fieldId}>
                      <span className="font-medium text-text-secondary">
                        {fieldDisplayLabel(field)} ({field.target_model}):
                      </span>
                      <select
                        aria-label={`Lookup ${fieldDisplayLabel(field)} by`}
                        className="rounded border border-border-strong bg-bg-surface px-2 py-1 text-xs"
                        disabled={pending || previewState !== null}
                        onChange={(event) => updateRelationLookup(fieldId, event.target.value)}
                        value={mapping.relationLookup?.[fieldId] ?? ""}
                      >
                        {candidates.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {fieldDisplayLabel(candidate)}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Upsert matchBy + Save Mapping Controls */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              {uniqueFields.length > 0 && (
                <label className="flex items-center gap-2 text-xs">
                  <span className="font-medium text-text-muted">Match existing records by</span>
                  <select
                    aria-label="Match existing records by"
                    className="rounded border border-border-strong bg-bg-surface px-2 py-1 text-xs"
                    disabled={pending || previewState !== null}
                    onChange={(event) => updateMatchBy(event.target.value)}
                    value={mapping.matchBy ?? ""}
                  >
                    <option value="">Always create new records</option>
                    {uniqueFields.map((field) => (
                      <option key={field.id} value={field.id}>
                        {fieldDisplayLabel(field)} (upsert)
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {onSaveMapping && (
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input
                    checked={saveMappingChecked}
                    disabled={pending}
                    onChange={(event) => setSaveMappingChecked(event.target.checked)}
                    type="checkbox"
                  />
                  <span>Save mapping</span>
                  {saveMappingChecked && (
                    <input
                      aria-label="Mapping name"
                      className="ml-1 rounded border border-border-strong bg-bg-surface px-2 py-0.5 text-xs"
                      onChange={(event) => setMappingName(event.target.value)}
                      placeholder="Mapping name"
                      value={mappingName}
                    />
                  )}
                </label>
              )}
            </div>

            {!previewState && (
              <button
                className="rounded bg-action-primary px-3.5 py-1.5 text-xs font-medium text-text-inverse hover:bg-action-primary-hover disabled:opacity-50"
                disabled={pending}
                onClick={handlePreview}
                type="button"
              >
                {pending ? "Validating..." : "Preview import"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Errors / Issues */}
      {error && (
        <div
          className="mt-4 rounded border border-status-danger bg-status-danger-bg px-3 py-2 text-xs text-status-danger-ink"
          role="alert"
        >
          <div className="font-medium">{error}</div>
          {issues.length > 1 && (
            <ul className="mt-1 list-disc pl-4">
              {issues.slice(1, 6).map((issue, idx) => (
                <li key={idx}>{issue.message}</li>
              ))}
              {issues.length > 6 && <li>+{issues.length - 6} more issues</li>}
            </ul>
          )}
        </div>
      )}

      {/* Success Banner */}
      {statusMessage && (
        <div
          className="mt-4 rounded border border-status-success bg-status-success-bg px-3 py-2 text-xs font-medium text-status-success-ink"
          role="status"
        >
          {statusMessage}
        </div>
      )}

      {/* Step 3: Preview Diff & Commit */}
      {previewState && (
        <div className="mt-5 border-t border-border-subtle pt-4" data-testid="import-preview">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                3. Preview ({previewState.rows.length} row
                {previewState.rows.length === 1 ? "" : "s"})
              </span>
              {createCount > 0 && (
                <span className="rounded bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-ink">
                  {createCount} new
                </span>
              )}
              {updateCount > 0 && (
                <span className="rounded bg-status-info-bg px-2 py-0.5 text-xs font-medium text-status-info-ink">
                  {updateCount} update{updateCount === 1 ? "" : "s"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                className="rounded border border-border-strong bg-bg-surface px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-bg-hover disabled:opacity-50"
                disabled={pending || uncertainCommit !== null}
                onClick={() => setPreviewState(null)}
                type="button"
              >
                Edit mapping
              </button>
              {onStageToCanvas && (
                <button
                  className="rounded border border-action-primary bg-bg-surface px-3 py-1.5 text-xs font-medium text-action-primary hover:bg-bg-selected disabled:opacity-50"
                  disabled={pending || uncertainCommit === "save"}
                  onClick={() => handleCommit(true)}
                  type="button"
                >
                  {uncertainCommit === "stage" ? "Retry stage to Canvas" : "Stage to Canvas"}
                </button>
              )}
              <button
                className="rounded bg-action-primary px-3.5 py-1.5 text-xs font-medium text-text-inverse hover:bg-action-primary-hover disabled:opacity-50"
                disabled={pending || uncertainCommit === "stage"}
                onClick={() => handleCommit(false)}
                type="button"
              >
                {pending
                  ? "Saving..."
                  : uncertainCommit === "save"
                    ? "Retry same save"
                    : previewState.mode === "draft"
                      ? "Save as drafts"
                      : "Confirm and save"}
              </button>
            </div>
          </div>

          <div className="max-h-72 overflow-auto rounded border border-border-subtle">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-bg-subtle text-text-muted">
                <tr>
                  <th className="border-b border-border-subtle px-3 py-2 font-medium">Action</th>
                  {previewFields.map((field) => (
                    <th
                      className="border-b border-border-subtle px-3 py-2 font-medium"
                      key={field.id}
                    >
                      {fieldDisplayLabel(field)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewState.rows.map((row, index) => (
                  <tr className="border-b border-border-subtle last:border-b-0" key={index}>
                    <td className="px-3 py-1.5 font-medium">
                      {row.recordId ? (
                        <span className="text-status-info-ink">Update</span>
                      ) : (
                        <span className="text-status-success-ink">Create</span>
                      )}
                    </td>
                    {previewFields.map((field) => (
                      <td className="px-3 py-1.5 text-text-primary" key={field.id}>
                        {formatPreviewCell(row.values[field.id])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
