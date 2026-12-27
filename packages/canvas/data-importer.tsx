"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, cx } from "@autograph/components";
import type { DataModel } from "@autograph/generated-app-runtime/data";
import {
  maxImportBytes,
  largeImportWarning,
  recommendedImportRows,
  readImportCsv,
  type SavedImportMapping,
} from "@autograph/work-session-tools/import";
import {
  activeEnumOptions,
  editableImportFields,
  eligibleRelationLookupFields,
  fieldDisplayLabel,
  inspectMappingDiagnostics,
  suggestImportMapping,
  uniqueMatchFields,
  type ImportMapping,
  type ImportMappingIssue,
} from "@autograph/work-session-tools/import/mapping";
import {
  applyCorrections,
  checkRowIssues,
  filterSourceRows,
  groupRowIssues,
  ImportCorrections,
  rowCount,
  withOriginalRow,
  withOriginalRows,
  type ImportCheck,
  type LoadedCsvSource,
} from "./import-corrections";

export type DataImporterSource = {
  fileName: string;
  headers: readonly string[];
  rows: readonly Record<string, string>[];
};

export type DataImporterPreviewRow = {
  recordId?: string;
  effectiveStart?: string;
  values: Record<string, unknown>;
};

export type DataImporterPreviewPayload = {
  mapping: ImportMapping;
  rows: readonly Record<string, string>[];
  asOf: string;
  mode: "mainline" | "draft";
};

export type DataImporterPreviewResult =
  | {
      ok: true;
      schemaRevisionId: string;
      rows: DataImporterPreviewRow[];
      /** Server-frozen RecordImport (including server-generated requestId) replayed verbatim on Save. */
      frozenInput: unknown;
      /** Display labels for resolved relation UUIDs, keyed by `fieldId -> { recordId -> label }`. */
      resolvedLabels?: Record<string, Record<string, string>>;
      /** Date-scoped display labels for historical imports, keyed by `effectiveDate -> fieldId -> { recordId -> label }`. */
      resolvedLabelsByDate?: Record<string, Record<string, Record<string, string>>>;
    }
  | {
      ok: false;
      error: string;
      issues?: ImportMappingIssue[];
    };

export type DataImporterSavePayload = {
  input: unknown;
  schemaRevisionId: string;
  mode: "mainline" | "draft";
};

export type DataImporterSaveResult =
  | { ok: true; count: number; changeSetId?: number | string }
  | { ok: false; error: string; stale?: boolean };

export type DataImporterProps = {
  /** Active target table owned by the host. */
  model: DataModel;
  /** All models in the schema (for resolving scalar relation text lookup fields). */
  models: readonly DataModel[];
  /** Effective date (`YYYY-MM-DD`) owned by the host. */
  asOf: string;
  /** Save mode owned by the host. */
  mode: "mainline" | "draft";
  /** Optional preloaded source rows (e.g. from MCP App `open_importer` or integration drift queue). */
  initialSource?: DataImporterSource;
  /** Optional pre-populated mapping for `initialSource`. */
  initialMapping?: ImportMapping;
  /** Optional saved mappings loaded from the app's `import_mapping` table (filtered to `model.id`). */
  savedMappings?: readonly SavedImportMapping[];
  /** Optional callback to persist the current mapping into the app's `import_mapping` table. */
  onSaveMapping?: (input: {
    name: string;
    mapping: ImportMapping;
  }) => Promise<{ ok: true; saved: SavedImportMapping } | { ok: false; error: string }>;
  /** Server action / API call running relation lookup + canonical dry-run validation. */
  onPreview: (payload: DataImporterPreviewPayload) => Promise<DataImporterPreviewResult>;
  /**
   * Server action / API call committing the frozen preview payload.
   * Return `{ ok: false, error }` for definitive non-commit rejections; throw for
   * transport/unknown-outcome failures so the importer retains the frozen request for replay.
   */
  onSave: (payload: DataImporterSavePayload) => Promise<DataImporterSaveResult>;
  /** Optional callback invoked after confirmed Save success (outside Save error handling). */
  onComplete?: (result: { count: number; changeSetId?: number | string }) => void;
  /** Notifies the host whenever its own Table / Date / Entry method / Mode controls should lock. */
  onLockChange?: (locked: boolean) => void;
  className?: string;
};

type PreviewState = {
  /** Original data row numbers submitted to this preview, in order. */
  rowNumbers: number[];
  /** Original data row numbers the person chose to leave out. */
  leftOutRows: number[];
  schemaRevisionId: string;
  asOf: string;
  hasEffectiveStartColumn: boolean;
  rows: DataImporterPreviewRow[];
  frozenInput: unknown;
  resolvedLabels?: Record<string, Record<string, string>>;
  resolvedLabelsByDate?: Record<string, Record<string, Record<string, string>>>;
  mode: "mainline" | "draft";
};

function lookupPreviewLabels(
  previewState: PreviewState,
  row: DataImporterPreviewRow,
  fieldId: string,
): Record<string, string> | undefined {
  const effectiveDate = row.effectiveStart ?? previewState.asOf;
  const byDate = previewState.resolvedLabelsByDate;
  if (byDate) {
    if (!Object.hasOwn(byDate, effectiveDate)) return undefined;
    const forDate = byDate[effectiveDate];
    return forDate && Object.hasOwn(forDate, fieldId) ? forDate[fieldId] : undefined;
  }
  const fallback = previewState.resolvedLabels;
  return fallback && Object.hasOwn(fallback, fieldId) ? fallback[fieldId] : undefined;
}

function formatPreviewCell(value: unknown, fieldLabels?: Record<string, string>): string {
  if (value === undefined) return "—";
  if (value === null) return "Clear";
  if (typeof value === "string" && fieldLabels && Object.hasOwn(fieldLabels, value)) {
    return fieldLabels[value] ?? value;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function sampleValuesForColumn(rows: readonly Record<string, string>[], header: string): string {
  const samples: string[] = [];
  for (const row of rows) {
    const val = Object.hasOwn(row, header) ? (row[header] ?? "").trim() : "";
    if (val && !samples.includes(val)) {
      samples.push(val);
      if (samples.length === 3) break;
    }
  }
  return samples.join(", ") || "—";
}

function reconcileMappingForSource(
  model: DataModel,
  models: readonly DataModel[],
  mapping: ImportMapping,
  headers: readonly string[],
  rows: readonly Record<string, string>[],
): ImportMapping {
  const fieldsMap = new Map(editableImportFields(model).map((field) => [field.id, field]));
  const reconciledColumns: Record<string, string> = {};
  for (const header of headers) {
    const rawTarget =
      mapping.columns && Object.hasOwn(mapping.columns, header) ? mapping.columns[header] : "";
    const validTarget = typeof rawTarget === "string" && fieldsMap.has(rawTarget) ? rawTarget : "";
    Object.defineProperty(reconciledColumns, header, {
      value: validTarget,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  const validMatchBy =
    mapping.matchBy && fieldsMap.get(mapping.matchBy)?.is_unique === true
      ? mapping.matchBy
      : undefined;
  const validEffectiveStartColumn =
    typeof mapping.effectiveStartColumn === "string" && mapping.effectiveStartColumn !== ""
      ? mapping.effectiveStartColumn
      : undefined;
  const mappedFieldIds = new Set(Object.values(reconciledColumns).filter(Boolean));
  const sanitizedLookup: Record<string, string> = {};
  for (const fieldId of mappedFieldIds) {
    const field = fieldsMap.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;
    const candidates = eligibleRelationLookupFields(field, models);
    if (candidates.length === 0) continue;
    const existing =
      mapping.relationLookup && Object.hasOwn(mapping.relationLookup, fieldId)
        ? mapping.relationLookup[fieldId]
        : undefined;
    if (existing && candidates.some((candidate) => candidate.id === existing)) {
      Object.defineProperty(sanitizedLookup, fieldId, {
        value: existing,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  const baseMapping: ImportMapping = {
    model: model.id,
    columns: reconciledColumns,
    ...(validEffectiveStartColumn ? { effectiveStartColumn: validEffectiveStartColumn } : {}),
    ...(mapping.enumValues ? { enumValues: mapping.enumValues } : {}),
    ...(Object.keys(sanitizedLookup).length > 0 ? { relationLookup: sanitizedLookup } : {}),
    ...(validMatchBy ? { matchBy: validMatchBy } : {}),
  };

  const diagnosticsForMapping = inspectMappingDiagnostics({
    model,
    models,
    mapping: baseMapping,
    rows,
  });
  if (diagnosticsForMapping.relationFieldsNeedingLookup.length === 0) return baseMapping;
  const nextLookup: Record<string, string> = { ...sanitizedLookup };
  let changed = false;
  for (const fieldId of diagnosticsForMapping.relationFieldsNeedingLookup) {
    if (Object.hasOwn(nextLookup, fieldId) && nextLookup[fieldId]) continue;
    const field = fieldsMap.get(fieldId);
    if (!field) continue;
    const candidates = eligibleRelationLookupFields(field, models);
    if (candidates.length > 0) {
      Object.defineProperty(nextLookup, fieldId, {
        value: candidates[0]!.id,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      changed = true;
    }
  }
  return changed ? { ...baseMapping, relationLookup: nextLookup } : baseMapping;
}

function ImportIssueList({ error, issues }: { error: string; issues: ImportMappingIssue[] }) {
  const groups: { key: string; message: string; rows?: Set<number> }[] = [];
  const relationRows = new Map<string, Set<number>>();
  for (const { code, row, column, fieldId, rawValue, effectiveDate, message } of issues) {
    if (
      (code === "ambiguous_relation" || code === "unresolved_relation") &&
      row !== undefined &&
      column !== undefined &&
      fieldId !== undefined &&
      rawValue !== undefined
    ) {
      const key = JSON.stringify([
        code,
        fieldId,
        column,
        rawValue,
        effectiveDate ?? null,
        message.replace(/^Row \d+:\s*/, ""),
      ]);
      const rows = relationRows.get(key);
      if (rows) {
        rows.add(row);
      } else {
        const affectedRows = new Set([row]);
        relationRows.set(key, affectedRows);
        groups.push({ key, message, rows: affectedRows });
      }
    } else {
      groups.push({ key: `issue:${groups.length}:${message}`, message });
    }
  }

  const items = groups.flatMap(({ key, message, rows }, index) => {
    const alreadyInHeading = index === 0 && message === error;
    const repeated = rows !== undefined && rows.size > 1;
    if (alreadyInHeading && !repeated) return [];
    return [
      <li key={key}>
        {!alreadyInHeading && message}
        {repeated && (
          <details>
            <summary>{rows.size} affected rows</summary>
            <p className="m-0 break-words">Data rows: {[...rows].join(", ")}</p>
          </details>
        )}
      </li>,
    ];
  });
  if (items.length === 0) return null;
  return (
    <>
      <ul className="mt-1 list-disc pl-4">{items.slice(0, 6)}</ul>
      {items.length > 6 && (
        <details className="mt-1">
          <summary>Show more issues</summary>
          <ul className="list-disc pl-4">{items.slice(6)}</ul>
        </details>
      )}
    </>
  );
}

export function DataImporter({
  model,
  models,
  asOf,
  mode,
  initialSource,
  initialMapping,
  savedMappings,
  onSaveMapping,
  onPreview,
  onSave,
  onComplete,
  onLockChange,
  className,
}: DataImporterProps) {
  const [loadedSource, setLoadedSource] = useState<LoadedCsvSource | null>(() =>
    initialSource
      ? {
          fileName: initialSource.fileName,
          headers: [...initialSource.headers],
          rows: initialSource.rows.map((row) => ({ ...row })),
          rowNumbers: initialSource.rows.map((_, index) => index + 1),
        }
      : null,
  );
  const [mapping, setMapping] = useState<ImportMapping | null>(() => {
    if (!initialSource) return null;
    if (initialMapping && initialMapping.model === model.id) {
      return reconcileMappingForSource(
        model,
        models,
        initialMapping,
        initialSource.headers,
        initialSource.rows,
      );
    }
    return suggestImportMapping({
      model,
      models,
      headers: initialSource.headers,
      rows: initialSource.rows,
    });
  });
  const [localSavedMappings, setLocalSavedMappings] = useState<SavedImportMapping[]>([]);
  const [selectedSavedId, setSelectedSavedId] = useState("");
  const [saveMappingName, setSaveMappingName] = useState("");
  const [savingMapping, setSavingMapping] = useState(false);
  const [previewState, setPreviewState] = useState<PreviewState | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveUncertain, setSaveUncertain] = useState(false);
  const [error, setError] = useState(() => {
    if (
      initialSource &&
      initialMapping &&
      initialMapping.model === model.id &&
      initialMapping.matchBy &&
      !editableImportFields(model).some(
        (field) => field.id === initialMapping.matchBy && field.is_unique === true,
      )
    ) {
      return `Saved match field "${initialMapping.matchBy}" is no longer a unique field on ${model.name}. Choose a new match field or confirm "Always create new records" before importing.`;
    }
    if (
      initialSource &&
      initialMapping &&
      initialMapping.model === model.id &&
      initialMapping.effectiveStartColumn &&
      !initialSource.headers.includes(initialMapping.effectiveStartColumn)
    ) {
      return `Saved effective date column "${initialMapping.effectiveStartColumn}" is not present in this file. Choose a column or use the import date (${asOf}).`;
    }
    return "";
  });
  const [issues, setIssues] = useState<ImportMappingIssue[]>([]);
  const [check, setCheck] = useState<ImportCheck | null>(null);
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState("");

  const loadGenRef = useRef(0);
  const previewGenRef = useRef(0);
  const saveMappingGenRef = useRef(0);
  const onLockChangeRef = useRef(onLockChange);
  onLockChangeRef.current = onLockChange;

  const prevModelIdRef = useRef(model.id);
  const prevContextRef = useRef({ asOf, mode });

  const fields = useMemo(() => editableImportFields(model), [model]);
  const fieldsById = useMemo(() => new Map(fields.map((field) => [field.id, field])), [fields]);
  const uniqueFields = useMemo(() => uniqueMatchFields(model), [model]);

  const diagnostics = useMemo(() => {
    if (!loadedSource || !mapping) {
      return {
        unresolvedEnums: {} as Record<string, string[]>,
        relationFieldsNeedingLookup: [] as string[],
      };
    }
    return inspectMappingDiagnostics({
      model,
      models,
      mapping,
      rows: loadedSource.rows,
    });
  }, [model, models, mapping, loadedSource]);

  const previewFields = useMemo(
    () =>
      previewState
        ? fields.filter((field) =>
            previewState.rows.some((row) => Object.hasOwn(row.values, field.id)),
          )
        : [],
    [fields, previewState],
  );

  const uncertainPreview = saveUncertain ? previewState : null;
  const locked = previewing || previewState !== null || saving || saveUncertain || savingMapping;

  useEffect(() => {
    onLockChangeRef.current?.(locked);
  }, [locked]);

  useEffect(() => {
    return () => {
      onLockChangeRef.current?.(false);
    };
  }, []);

  // Reset source/mapping/preview when host switches target table (never while saving or uncertain).
  useEffect(() => {
    if (saving || saveUncertain) return;
    if (prevModelIdRef.current === model.id) return;
    prevModelIdRef.current = model.id;
    loadGenRef.current += 1;
    previewGenRef.current += 1;
    saveMappingGenRef.current += 1;
    setLoadedSource(null);
    setMapping(null);
    setSelectedSavedId("");
    setSaveMappingName("");
    setSavingMapping(false);
    setPreviewState(null);
    setPreviewing(false);
    setError("");
    setIssues([]);
    setCheck(null);
    setCorrections({});
    setStatusMessage("");
  }, [model.id, saving, saveUncertain]);

  // Invalidate preview if host changes effective date or mode (never while saving or uncertain).
  useEffect(() => {
    if (saving || saveUncertain) return;
    const prev = prevContextRef.current;
    if (prev.asOf === asOf && prev.mode === mode) return;
    prevContextRef.current = { asOf, mode };
    previewGenRef.current += 1;
    setPreviewState(null);
    setPreviewing(false);
    // Which rows are ready can differ in the new context, so require a full recheck.
    setCheck((current) => current && { ...current, canLeaveOut: false });
  }, [asOf, mode, saving, saveUncertain]);

  function invalidatePreview() {
    previewGenRef.current += 1;
    setPreviewState(null);
    setPreviewing(false);
    setError("");
    setIssues([]);
    setCheck(null);
    setCorrections({});
    setStatusMessage("");
  }

  function leavePreview() {
    if (!previewState?.leftOutRows.length) {
      invalidatePreview();
      return;
    }
    // Return to the issues and corrections this partial preview was chosen from.
    setPreviewState(null);
    setError("");
  }

  async function handleFile(file: File | undefined) {
    if (!file || locked) return;
    const gen = ++loadGenRef.current;
    saveMappingGenRef.current += 1;
    invalidatePreview();
    setLoadedSource(null);
    setMapping(null);
    setSelectedSavedId("");
    setSaveMappingName("");

    if (file.size > maxImportBytes) {
      setError("Choose a CSV file no larger than 512 KiB.");
      return;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      if (loadGenRef.current !== gen) return;
      setLoadedSource(null);
      setMapping(null);
      setError("Could not read CSV file.");
      return;
    }

    if (loadGenRef.current !== gen) return;

    try {
      const parsed = readImportCsv(text);
      const suggested = suggestImportMapping({
        model,
        models,
        headers: parsed.headers,
        rows: parsed.rows,
      });
      setLoadedSource({
        fileName: file.name,
        headers: parsed.headers,
        rows: parsed.rows,
        rowNumbers: parsed.rows.map((_, index) => index + 1),
      });
      setMapping(suggested);
    } catch (err) {
      setLoadedSource(null);
      setMapping(null);
      setError(err instanceof Error ? err.message : "Could not parse CSV file.");
    }
  }

  function updateColumnMapping(header: string, targetFieldId: string) {
    if (!mapping || !loadedSource || locked) return;
    invalidatePreview();
    const nextColumns: Record<string, string> = { ...mapping.columns };
    Object.defineProperty(nextColumns, header, {
      value: targetFieldId,
      enumerable: true,
      configurable: true,
      writable: true,
    });

    const mappedTargets = new Set(Object.values(nextColumns).filter(Boolean));
    const nextMatchBy =
      mapping.matchBy && mappedTargets.has(mapping.matchBy) ? mapping.matchBy : undefined;

    const nextRelationLookup: Record<string, string> = {};
    for (const [fieldId, lookupId] of Object.entries(mapping.relationLookup ?? {})) {
      if (mappedTargets.has(fieldId)) {
        nextRelationLookup[fieldId] = lookupId;
      }
    }
    // Auto-select default text lookup field when user newly maps a relation column.
    if (targetFieldId && !Object.hasOwn(nextRelationLookup, targetFieldId)) {
      const targetField = fieldsById.get(targetFieldId);
      if (targetField?.type === "relation") {
        const candidates = eligibleRelationLookupFields(targetField, models);
        if (candidates.length > 0) {
          nextRelationLookup[targetFieldId] = candidates[0]!.id;
        }
      }
    }

    setMapping({
      model: model.id,
      columns: nextColumns,
      ...(mapping.effectiveStartColumn
        ? { effectiveStartColumn: mapping.effectiveStartColumn }
        : {}),
      ...(mapping.enumValues ? { enumValues: mapping.enumValues } : {}),
      ...(Object.keys(nextRelationLookup).length > 0 ? { relationLookup: nextRelationLookup } : {}),
      ...(nextMatchBy ? { matchBy: nextMatchBy } : {}),
    });
  }

  function updateEnumOverride(fieldId: string, rawValue: string, optionId: string) {
    if (!mapping || locked) return;
    invalidatePreview();
    const nextFieldMap: Record<string, string> = { ...(mapping.enumValues?.[fieldId] ?? {}) };
    if (optionId) {
      Object.defineProperty(nextFieldMap, rawValue, {
        value: optionId,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    } else {
      delete nextFieldMap[rawValue];
    }
    setMapping({
      ...mapping,
      enumValues: {
        ...(mapping.enumValues ?? {}),
        [fieldId]: nextFieldMap,
      },
    });
  }

  function updateRelationLookup(fieldId: string, lookupFieldId: string) {
    if (!mapping || locked) return;
    invalidatePreview();
    const nextLookup = { ...(mapping.relationLookup ?? {}) };
    if (lookupFieldId) nextLookup[fieldId] = lookupFieldId;
    else delete nextLookup[fieldId];
    setMapping({
      ...mapping,
      relationLookup: nextLookup,
    });
  }

  function updateEffectiveStartColumn(nextColumn: string) {
    if (!mapping || locked) return;
    invalidatePreview();
    setMapping({
      ...mapping,
      effectiveStartColumn: nextColumn || undefined,
    });
  }

  function updateMatchBy(nextMatchBy: string) {
    if (!mapping || locked) return;
    invalidatePreview();
    setMapping({
      ...mapping,
      matchBy: nextMatchBy || undefined,
    });
  }

  async function handlePreview(source = loadedSource, leftOutRows: number[] = []) {
    if (!source || !mapping || locked) return;
    const gen = ++previewGenRef.current;
    const partial = leftOutRows.length > 0;
    const submitted = partial
      ? filterSourceRows(source, (rowNumber) => !leftOutRows.includes(rowNumber))
      : source;
    setPreviewing(true);
    setError("");
    setStatusMessage("");
    // A partial preview keeps the issues it leaves out, so going back or failing loses nothing.
    if (!partial) {
      setIssues([]);
      setCheck(null);
    }

    try {
      const result = await onPreview({
        mapping,
        rows: submitted.rows,
        asOf,
        mode,
      });
      if (previewGenRef.current !== gen) return;
      setPreviewing(false);
      if (!result.ok) {
        const found = result.issues ?? [];
        const nextIssues = withOriginalRows(found, submitted.rowNumbers);
        const nextCheck = checkRowIssues(submitted, mapping, found, asOf);
        setError(withOriginalRow(result.error, submitted.rowNumbers));
        setIssues((current) => (partial ? [...nextIssues, ...current] : nextIssues));
        setCheck((current) =>
          partial && current
            ? { ...nextCheck, rowIssues: [...nextCheck.rowIssues, ...current.rowIssues] }
            : nextCheck,
        );
        return;
      }
      setPreviewState({
        rowNumbers: submitted.rowNumbers,
        leftOutRows,
        schemaRevisionId: result.schemaRevisionId,
        asOf,
        hasEffectiveStartColumn: Boolean(mapping.effectiveStartColumn),
        rows: result.rows,
        frozenInput: result.frozenInput,
        resolvedLabels: result.resolvedLabels,
        resolvedLabelsByDate: result.resolvedLabelsByDate,
        mode,
      });
    } catch (err) {
      if (previewGenRef.current !== gen) return;
      setPreviewing(false);
      setError(
        err instanceof Error
          ? withOriginalRow(err.message, submitted.rowNumbers)
          : "Preview failed. Check your values.",
      );
    }
  }

  function handleApplyCorrections() {
    if (!loadedSource || locked) return;
    const corrected = applyCorrections(loadedSource, correctionGroups, corrections);
    setLoadedSource(corrected);
    setCorrections({});
    void handlePreview(corrected);
  }

  async function handleSave() {
    if (!previewState || saving) return;
    setSaving(true);
    setError("");
    let completed: { count: number; changeSetId?: number | string } | null = null;

    try {
      const result = await onSave({
        input: previewState.frozenInput,
        schemaRevisionId: previewState.schemaRevisionId,
        mode: previewState.mode,
      });
      setSaving(false);
      if (!result.ok) {
        // The kernel checks for an existing receipt before testing versions.
        // A stale replay settles a lost reply. A permissions failure cannot.
        if (result.stale) setSaveUncertain(false);
        setError(withOriginalRow(result.error, previewState.rowNumbers));
        return;
      }
      const { leftOutRows } = previewState;
      setSaveUncertain(false);
      setStatusMessage(
        `${rowCount(result.count)} ${
          previewState.mode === "draft" ? "saved as drafts for review" : "saved"
        }${result.changeSetId !== undefined ? `. Change ${result.changeSetId}` : ""}.${
          leftOutRows.length > 0
            ? ` ${rowCount(leftOutRows.length)} not submitted and still here to correct.`
            : ""
        }`,
      );
      setPreviewState(null);
      if (leftOutRows.length > 0) {
        // Keep the mapping, issues and original numbering for the rows that were not submitted.
        setLoadedSource(
          (current) =>
            current && filterSourceRows(current, (rowNumber) => leftOutRows.includes(rowNumber)),
        );
      } else {
        setLoadedSource(null);
        setMapping(null);
        setSelectedSavedId("");
        setSaveMappingName("");
      }
      completed = { count: result.count, changeSetId: result.changeSetId };
    } catch (err) {
      setSaving(false);
      setSaveUncertain(true);
      setError(err instanceof Error ? withOriginalRow(err.message, previewState.rowNumbers) : "");
    }

    if (completed) {
      onComplete?.(completed);
    }
  }

  const correctionGroups = useMemo(() => groupRowIssues(check?.rowIssues ?? []), [check]);
  const issueRows = new Set(check?.rowIssues.map(({ row }) => row));
  const rowsNeedingAttention = (loadedSource?.rowNumbers ?? []).filter((row) => issueRows.has(row));
  const visibleIssues = previewState || previewing ? [] : issues;
  // Show file row numbers once the preview no longer covers the whole file in order.
  const showRowNumbers =
    previewState !== null &&
    previewState.rows.length === previewState.rowNumbers.length &&
    (previewState.leftOutRows.length > 0 ||
      previewState.rowNumbers.some((rowNumber, index) => rowNumber !== index + 1));
  const showEffectiveDate = Boolean(
    previewState &&
    (previewState.hasEffectiveStartColumn ||
      previewState.rows.some((row) => row.effectiveStart !== undefined)),
  );
  const createCount = previewState ? previewState.rows.filter((row) => !row.recordId).length : 0;
  const updateCount = previewState
    ? previewState.rows.filter((row) => Boolean(row.recordId)).length
    : 0;
  const unresolvedEnumEntries = Object.entries(diagnostics.unresolvedEnums).filter(
    ([, values]) => values.length > 0,
  );

  const modelSavedMappings = useMemo(() => {
    const byId = new Map<string, SavedImportMapping>();
    for (const entry of savedMappings ?? []) {
      if (entry.mapping.model === model.id) byId.set(entry.id, entry);
    }
    for (const entry of localSavedMappings) {
      if (entry.mapping.model === model.id) byId.set(entry.id, entry);
    }
    return [...byId.values()];
  }, [savedMappings, localSavedMappings, model.id]);

  function applySavedMapping(savedId: string) {
    setSelectedSavedId(savedId);
    if (!savedId || !loadedSource || locked) return;
    const found = modelSavedMappings.find((entry) => entry.id === savedId);
    if (!found) return;
    invalidatePreview();
    const reconciled = reconcileMappingForSource(
      model,
      models,
      found.mapping,
      loadedSource.headers,
      loadedSource.rows,
    );
    setMapping(reconciled);
    setSaveMappingName(found.name);
    if (found.mapping.matchBy && !reconciled.matchBy) {
      setError(
        `Saved match field "${found.mapping.matchBy}" is no longer a unique field on ${model.name}. Choose a new match field or confirm "Always create new records" before importing.`,
      );
    } else if (
      reconciled.effectiveStartColumn &&
      !loadedSource.headers.includes(reconciled.effectiveStartColumn)
    ) {
      setError(
        `Saved effective date column "${reconciled.effectiveStartColumn}" is not present in this file. Choose a column or use the import date (${asOf}).`,
      );
    }
  }

  async function handleSaveMapping() {
    if (!onSaveMapping || !mapping || locked || savingMapping) return;
    const trimmed = saveMappingName.trim();
    if (!trimmed) {
      setError("Enter a name to save this mapping.");
      return;
    }
    // Materialize every loaded source header into `columns` (defaulting unmapped ones to "")
    // so explicitly ignored drift columns do not re-trigger `strictHeaders` needs_mapping loops.
    const materializedColumns: Record<string, string> = { ...mapping.columns };
    if (loadedSource) {
      for (const header of loadedSource.headers) {
        if (!Object.hasOwn(materializedColumns, header)) {
          Object.defineProperty(materializedColumns, header, {
            value: "",
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }
    }
    const mappingToSave: ImportMapping = { ...mapping, columns: materializedColumns };
    const gen = ++saveMappingGenRef.current;
    setSavingMapping(true);
    setError("");
    try {
      const result = await onSaveMapping({ name: trimmed, mapping: mappingToSave });
      if (saveMappingGenRef.current !== gen) return;
      setSavingMapping(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setMapping(mappingToSave);
      setLocalSavedMappings((prev) => [
        ...prev.filter((entry) => entry.id !== result.saved.id),
        result.saved,
      ]);
      setSelectedSavedId(result.saved.id);
      setStatusMessage(`Saved mapping "${result.saved.name}".`);
    } catch (err) {
      if (saveMappingGenRef.current !== gen) return;
      setSavingMapping(false);
      setError(err instanceof Error ? err.message : "Could not save mapping.");
    }
  }

  return (
    <div
      className={cx(
        "rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-4)] text-[length:var(--text-body)] text-[var(--color-text-primary)]",
        className,
      )}
      data-testid="data-importer"
    >
      {/* Step 1: CSV File Upload */}
      <div>
        <div className="mb-1.5 text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
          1. Source CSV
        </div>
        <label className="flex cursor-pointer flex-col items-center justify-center rounded-[var(--radius-control)] border border-dashed border-[var(--color-border-strong)] bg-[var(--color-bg-subtle)] px-[var(--space-4)] py-[var(--space-4)] text-center hover:bg-[var(--color-bg-hover)]">
          <input
            accept=".csv,text/csv"
            aria-label="CSV file"
            className="sr-only"
            disabled={locked}
            onChange={(event) => {
              void handleFile(event.target.files?.[0]);
              event.target.value = "";
            }}
            type="file"
          />
          <span className="font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
            {loadedSource
              ? `${loadedSource.fileName} (${loadedSource.rows.length} row${loadedSource.rows.length === 1 ? "" : "s"})`
              : "Choose a CSV file"}
          </span>
          <span className="mt-1 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            {recommendedImportRows} records recommended · 512 KiB file limit · Blank cells are
            omitted (existing values stay unchanged on updates)
          </span>
        </label>
      </div>

      {(previewState?.rowNumbers.length ?? loadedSource?.rows.length ?? 0) >
        recommendedImportRows && (
        <p role="status" className="mt-2 text-[length:var(--text-body)]">
          {largeImportWarning}
        </p>
      )}

      {/* Step 2: Column, Enum, Relation & Match Mapping */}
      {loadedSource && mapping && (
        <div className="mt-[var(--space-4)] border-t border-[var(--color-border-subtle)] pt-[var(--space-4)]">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
              2. Map columns
            </div>
            {(modelSavedMappings.length > 0 || onSaveMapping) && (
              <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-caption)]">
                {modelSavedMappings.length > 0 && (
                  <label className="flex items-center gap-1.5">
                    <span className="font-[var(--font-weight-medium)] text-[var(--color-text-muted)]">
                      Saved mapping
                    </span>
                    <select
                      aria-label="Saved mapping"
                      className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                      disabled={locked}
                      onChange={(event) => applySavedMapping(event.target.value)}
                      value={selectedSavedId}
                    >
                      <option value="">Choose saved mapping...</option>
                      {modelSavedMappings.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {onSaveMapping && (
                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label="Mapping name"
                      className="w-40 rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                      disabled={locked || savingMapping}
                      onChange={(event) => setSaveMappingName(event.target.value)}
                      placeholder="Mapping name..."
                      type="text"
                      value={saveMappingName}
                    />
                    <Button
                      disabled={locked || savingMapping}
                      intent="secondary"
                      size="xs"
                      onClick={() => void handleSaveMapping()}
                    >
                      {savingMapping ? "Saving..." : "Save mapping"}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)]">
            <table className="w-full border-collapse text-left text-[length:var(--text-caption)]">
              <thead className="bg-[var(--color-bg-subtle)] text-[var(--color-text-muted)]">
                <tr>
                  <th className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]">
                    CSV Column
                  </th>
                  <th className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]">
                    Samples
                  </th>
                  <th className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]">
                    Target Field
                  </th>
                </tr>
              </thead>
              <tbody>
                {loadedSource.headers.map((header) => (
                  <tr
                    className="border-b border-[var(--color-border-subtle)] last:border-b-0"
                    key={header}
                  >
                    <td className="px-3 py-2 font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
                      {header}
                    </td>
                    <td className="px-3 py-2 text-[var(--color-text-muted)]">
                      {sampleValuesForColumn(loadedSource.rows, header)}
                    </td>
                    <td className="px-3 py-2">
                      <select
                        aria-label={`Map column ${header}`}
                        className="w-full rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                        disabled={locked}
                        onChange={(event) => updateColumnMapping(header, event.target.value)}
                        value={
                          Object.hasOwn(mapping.columns, header)
                            ? (mapping.columns[header] ?? "")
                            : ""
                        }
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

          {/* Conditional Enum Override Mapper */}
          {unresolvedEnumEntries.length > 0 && (
            <div className="mt-3 rounded-[var(--radius-control)] border border-[var(--color-status-warning)] bg-[var(--color-status-warning-bg)] p-3">
              <div className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] text-[var(--color-status-warning-ink)]">
                Map unrecognized enum values
              </div>
              <div className="mt-2 flex flex-col gap-2">
                {unresolvedEnumEntries.map(([fieldId, rawValues]) => {
                  const field = fieldsById.get(fieldId);
                  if (!field) return null;
                  return (
                    <div className="flex flex-col gap-1" key={fieldId}>
                      <span className="text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
                        {fieldDisplayLabel(field)}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {rawValues.map((rawValue) => (
                          <label
                            className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)]"
                            key={rawValue}
                          >
                            <span className="font-mono text-[var(--color-text-secondary)]">
                              &ldquo;{rawValue}&rdquo; →
                            </span>
                            <select
                              aria-label={`Map ${fieldDisplayLabel(field)} value ${rawValue}`}
                              className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-1.5 py-0.5 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                              disabled={locked}
                              onChange={(event) =>
                                updateEnumOverride(fieldId, rawValue, event.target.value)
                              }
                              value={(() => {
                                const rawOverride =
                                  mapping.enumValues?.[fieldId] &&
                                  Object.hasOwn(mapping.enumValues[fieldId]!, rawValue)
                                    ? (mapping.enumValues[fieldId]![rawValue] ?? "")
                                    : "";
                                return activeEnumOptions(field).some(
                                  (opt) => opt.id === rawOverride,
                                )
                                  ? rawOverride
                                  : "";
                              })()}
                            >
                              <option value="">Choose option...</option>
                              {activeEnumOptions(field).map((opt) => (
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

          {/* Conditional Scalar Relation Text Lookup Selector */}
          {diagnostics.relationFieldsNeedingLookup.length > 0 && (
            <div className="mt-3 rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] p-3">
              <div className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                Match linked records by exact text field
              </div>
              <div className="mt-2 flex flex-wrap gap-3">
                {diagnostics.relationFieldsNeedingLookup.map((fieldId) => {
                  const field = fieldsById.get(fieldId);
                  if (!field) return null;
                  const candidates = eligibleRelationLookupFields(field, models);
                  return (
                    <label
                      className="flex items-center gap-2 text-[length:var(--text-caption)]"
                      key={fieldId}
                    >
                      <span className="font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]">
                        {fieldDisplayLabel(field)} ({field.target_model}):
                      </span>
                      <select
                        aria-label={`Lookup ${fieldDisplayLabel(field)} by`}
                        className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                        disabled={locked}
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

          {mapping.effectiveStartColumn && (
            <p className="mt-3 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
              This column dates both new records and updates. Use YYYY-MM-DD. Blank dates use {asOf}
              .
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[length:var(--text-caption)]">
                <span className="font-[var(--font-weight-medium)] text-[var(--color-text-muted)]">
                  Effective date column (optional)
                </span>
                <select
                  aria-label="Effective date column"
                  className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                  disabled={locked}
                  onChange={(event) => updateEffectiveStartColumn(event.target.value)}
                  value={mapping.effectiveStartColumn ?? ""}
                >
                  <option value="">{`Use import date (${asOf})`}</option>
                  {mapping.effectiveStartColumn &&
                    !loadedSource.headers.includes(mapping.effectiveStartColumn) && (
                      <option value={mapping.effectiveStartColumn}>
                        {`${mapping.effectiveStartColumn} (missing)`}
                      </option>
                    )}
                  {loadedSource.headers.map((header) => (
                    <option key={header} value={header}>
                      {header}
                    </option>
                  ))}
                </select>
              </label>

              {uniqueFields.length > 0 && (
                <label className="flex items-center gap-2 text-[length:var(--text-caption)]">
                  <span className="font-[var(--font-weight-medium)] text-[var(--color-text-muted)]">
                    Match existing by (optional)
                  </span>
                  <select
                    aria-label="Match existing by"
                    className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                    disabled={locked}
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
            </div>

            {!previewState && (
              <Button
                disabled={locked}
                intent="primary"
                size="sm"
                onClick={() => void handlePreview()}
              >
                {previewing ? "Checking records..." : "Preview changes"}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Errors / Validation Issues */}
      {(error || uncertainPreview || visibleIssues.length > 0) && (
        <div
          className="mt-3 rounded-[var(--radius-control)] border border-[var(--color-status-danger)] bg-[var(--color-status-danger-bg)] px-3 py-2 text-[length:var(--text-caption)] text-[var(--color-status-danger-ink)]"
          role="alert"
        >
          {error && <div className="font-[var(--font-weight-medium)]">{error}</div>}
          {uncertainPreview && (
            <div>
              The import may already have saved. Retry the same save here to avoid duplicates.{" "}
              {uncertainPreview.mode === "draft"
                ? "Check Review for the draft before starting a new import."
                : "Check the target table at the previewed effective date before starting a new import."}
            </div>
          )}
          <ImportIssueList error={error} issues={visibleIssues} />
        </div>
      )}

      {/* Success Banner */}
      {statusMessage && (
        <div
          className="mt-3 rounded-[var(--radius-control)] border border-[var(--color-status-success)] bg-[var(--color-status-success-bg)] px-3 py-2 text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-status-success-ink)]"
          role="status"
        >
          {statusMessage}
        </div>
      )}

      {loadedSource && check && !previewState && correctionGroups.length > 0 && (
        <ImportCorrections
          canLeaveOut={check.canLeaveOut}
          corrections={corrections}
          disabled={locked}
          groups={correctionGroups}
          leftOutRows={rowsNeedingAttention}
          readyCount={loadedSource.rows.length - rowsNeedingAttention.length}
          onApply={handleApplyCorrections}
          onChange={(key, value) => setCorrections((current) => ({ ...current, [key]: value }))}
          onPreviewReady={() => void handlePreview(loadedSource, rowsNeedingAttention)}
        />
      )}

      {/* Step 3: Canonical Preview & Save */}
      {previewState && (
        <div
          className="mt-[var(--space-4)] border-t border-[var(--color-border-subtle)] pt-[var(--space-4)]"
          data-testid="import-preview"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
                3. Review {previewState.rows.length} row{previewState.rows.length === 1 ? "" : "s"}
              </span>
              {createCount > 0 && (
                <Badge size="xs" tone="success">
                  {createCount} new
                </Badge>
              )}
              {updateCount > 0 && (
                <Badge size="xs" tone="info">
                  {updateCount} update{updateCount === 1 ? "" : "s"}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                disabled={saving || saveUncertain}
                intent="secondary"
                size="sm"
                onClick={leavePreview}
              >
                {previewState.leftOutRows.length > 0 ? "Back to corrections" : "Edit mapping"}
              </Button>
              <Button
                disabled={saving}
                intent="primary"
                size="sm"
                onClick={() => void handleSave()}
              >
                {saving
                  ? "Saving..."
                  : saveUncertain
                    ? "Retry same save"
                    : previewState.mode === "draft"
                      ? "Save drafts"
                      : "Apply records"}
              </Button>
            </div>
          </div>

          {previewState.leftOutRows.length > 0 && (
            <p className="m-0 mb-3 break-words text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
              Only the {rowCount(previewState.rowNumbers.length)} below will be submitted.{" "}
              {rowCount(previewState.leftOutRows.length)} left out. Data rows:{" "}
              {previewState.leftOutRows.join(", ")}
            </p>
          )}

          <div className="max-h-72 overflow-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)]">
            <table className="w-full border-collapse text-left text-[length:var(--text-caption)]">
              <thead className="sticky top-0 bg-[var(--color-bg-subtle)] text-[var(--color-text-muted)]">
                <tr>
                  {showRowNumbers && (
                    <th className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]">
                      Data row
                    </th>
                  )}
                  <th className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]">
                    Action
                  </th>
                  {showEffectiveDate && (
                    <th className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]">
                      Effective date
                    </th>
                  )}
                  {previewFields.map((field) => (
                    <th
                      className="border-b border-[var(--color-border-subtle)] px-3 py-2 font-[var(--font-weight-medium)]"
                      key={field.id}
                    >
                      {fieldDisplayLabel(field)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewState.rows.map((row, index) => (
                  <tr
                    className="border-b border-[var(--color-border-subtle)] last:border-b-0"
                    key={index}
                  >
                    {showRowNumbers && (
                      <td className="px-3 py-1.5 text-[var(--color-text-muted)]">
                        {previewState.rowNumbers[index]}
                      </td>
                    )}
                    <td className="px-3 py-1.5 font-[var(--font-weight-medium)]">
                      {row.recordId ? (
                        <span className="text-[var(--color-status-info-ink)]">Update</span>
                      ) : (
                        <span className="text-[var(--color-status-success-ink)]">New record</span>
                      )}
                    </td>
                    {showEffectiveDate && (
                      <td className="px-3 py-1.5 text-[var(--color-text-primary)]">
                        {row.effectiveStart ?? previewState.asOf}
                      </td>
                    )}
                    {previewFields.map((field) => (
                      <td className="px-3 py-1.5 text-[var(--color-text-primary)]" key={field.id}>
                        {formatPreviewCell(
                          row.values[field.id],
                          lookupPreviewLabels(previewState, row, field.id),
                        )}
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
