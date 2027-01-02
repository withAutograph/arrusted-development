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
  isValidIsoDate,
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
  effectiveEnd?: string;
  beforeFirst?: boolean;
  continuation?: boolean;
  recordId?: string;
  effectiveStart?: string;
  values: Record<string, unknown>;
  /** Changed mapped fields. An empty array on a matched row denotes a verified no-op. */
  changedFields?: string[];
  /** Values readable by the preview actor at the effective date. */
  previousValues?: Record<string, unknown>;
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
      /** One-based submitted row positions retained in the frozen write. */
      writeRowNumbers?: number[];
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
  /** Counts only, cleared whenever there is no current preview to summarize. */
  onPreviewSummary?: (summary: string | null) => void;
  className?: string;
};

type PreviewState = {
  /** Original data row numbers submitted to this preview, in order. */
  rowNumbers: number[];
  /** Original data row numbers retained in the frozen write, in order. */
  writeRowNumbers?: number[];
  /** Original data row numbers the person chose to leave out. */
  leftOutRows: number[];
  schemaRevisionId: string;
  asOf: string;
  rows: DataImporterPreviewRow[];
  frozenInput: unknown;
  resolvedLabels?: Record<string, Record<string, string>>;
  resolvedLabelsByDate?: Record<string, Record<string, Record<string, string>>>;
  mode: "mainline" | "draft";
};

const changeLabels = { new: "New record", update: "Update", unchanged: "Unchanged" } as const;
type RowChange = keyof typeof changeLabels;

function rowChange(row: DataImporterPreviewRow): RowChange {
  if (!row.recordId && !row.continuation) return "new";
  return row.changedFields?.length === 0 ? "unchanged" : "update";
}

function sourceValue(row: Record<string, string> | undefined, column: string | undefined): string {
  return row && column && Object.hasOwn(row, column) ? (row[column]?.trim() ?? "") : "";
}

function dateCaption(
  mapping: ImportMapping | null,
  sourceRow: Record<string, string> | undefined,
  hasOverride: boolean,
): string {
  if (hasOverride) return "Manual override";
  const dateColumn = mapping?.effectiveStartColumn;
  if (sourceRow && dateColumn && !sourceValue(sourceRow, dateColumn)) {
    return "Import date (blank fallback)";
  }
  return sourceValue(sourceRow, mapping?.dateSourceColumn) || dateColumn || "Import date";
}

const changeColumn = "sticky left-0 w-[6.5rem] min-w-[6.5rem] max-w-[6.5rem]";
const dateColumn = "sticky left-[6.5rem] w-[9.5rem] min-w-[9.5rem] max-w-[9.5rem]";
const previewHeader =
  "border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-3 py-2 font-[var(--font-weight-medium)]";
const previewCell = "border-b border-[var(--color-border-subtle)] px-3 py-1.5 align-top";

function previewInput(
  source: LoadedCsvSource,
  mapping: ImportMapping,
  dateOverrides: ReadonlyMap<number, string>,
  asOf: string,
): Pick<DataImporterPreviewPayload, "mapping" | "rows"> {
  const dateColumn = mapping.effectiveStartColumn;
  if (
    !source.rowNumbers.some((number) => dateOverrides.has(number)) ||
    (dateColumn && !source.headers.includes(dateColumn))
  ) {
    return { mapping, rows: source.rows };
  }
  // The original column may also map to a business field. Only the temporary date
  // column is used for validation and matching at the selected effective date.
  let temporaryColumn = "__arrusted_effective_date";
  while (
    source.headers.includes(temporaryColumn) ||
    Object.hasOwn(mapping.columns, temporaryColumn) ||
    source.rows.some((row) => Object.hasOwn(row, temporaryColumn))
  ) {
    temporaryColumn += "_";
  }
  return {
    mapping: { ...mapping, effectiveStartColumn: temporaryColumn },
    rows: source.rows.map((row, index) => ({
      ...row,
      [temporaryColumn]:
        dateOverrides.get(source.rowNumbers[index]!) ??
        (dateColumn ? sourceValue(row, dateColumn) : asOf),
    })),
  };
}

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
  // A custom host may only provide labels for the batch date.
  if (effectiveDate !== previewState.asOf) return undefined;
  const fallback = previewState.resolvedLabels;
  return fallback && Object.hasOwn(fallback, fieldId) ? fallback[fieldId] : undefined;
}

function formatPreviewCell(
  value: unknown,
  fieldLabels: Record<string, string> | undefined,
): string {
  if (value === undefined) return "—";
  if (value === null) return "Clear";
  if (typeof value === "string" && fieldLabels && Object.hasOwn(fieldLabels, value)) {
    const label = fieldLabels[value];
    if (label) return label;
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
    !mapping.recordIdColumn && mapping.matchBy && fieldsMap.get(mapping.matchBy)?.is_unique === true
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
    ...(mapping.recordIdColumn ? { recordIdColumn: mapping.recordIdColumn } : {}),
    ...(mapping.history ? { history: true } : {}),
    ...(validEffectiveStartColumn ? { effectiveStartColumn: validEffectiveStartColumn } : {}),
    ...(validEffectiveStartColumn && mapping.useImportDateForBlanks === true
      ? { useImportDateForBlanks: true }
      : {}),
    ...(mapping.changeLabelColumn && headers.includes(mapping.changeLabelColumn)
      ? { changeLabelColumn: mapping.changeLabelColumn }
      : {}),
    ...(validEffectiveStartColumn &&
    mapping.dateSourceColumn &&
    headers.includes(mapping.dateSourceColumn)
      ? { dateSourceColumn: mapping.dateSourceColumn }
      : {}),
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
      const key = JSON.stringify([code, fieldId, column, rawValue, effectiveDate ?? null]);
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
  onPreviewSummary,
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
  const [dateOverrides, setDateOverrides] = useState<ReadonlyMap<number, string>>(() => new Map());
  const [editedDate, setEditedDate] = useState<{ rowNumber: number; value: string } | null>(null);
  const [changeFilter, setChangeFilter] = useState("all");
  const [statusMessage, setStatusMessage] = useState("");

  const loadGenRef = useRef(0);
  const previewGenRef = useRef(0);
  const saveMappingGenRef = useRef(0);
  const onLockChangeRef = useRef(onLockChange);
  onLockChangeRef.current = onLockChange;
  const onPreviewSummaryRef = useRef(onPreviewSummary);
  onPreviewSummaryRef.current = onPreviewSummary;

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
  // Keep stale saved changelogs visible until the user repairs or disables them.
  const canUseHistory =
    model.temporal !== "timeless" &&
    mapping?.effectiveStartColumn &&
    (mapping.recordIdColumn ||
      uniqueFields.some((f) => f.id === mapping.matchBy && f.type === "text"));
  const locked = previewing || previewState !== null || saving || saveUncertain || savingMapping;
  const hasSourceRowOrder =
    previewState !== null && previewState.rows.length === previewState.rowNumbers.length;
  const sourceRowsByNumber = useMemo(
    () =>
      new Map(loadedSource?.rowNumbers.map((number, index) => [number, loadedSource.rows[index]])),
    [loadedSource],
  );
  const previewRows =
    previewState?.rows.map((row, index) => {
      const rowNumber = hasSourceRowOrder ? previewState.rowNumbers[index] : undefined;
      const sourceRow = rowNumber === undefined ? undefined : sourceRowsByNumber.get(rowNumber);
      return {
        row,
        rowNumber,
        sourceRow,
        change: rowChange(row),
        changeLabel: sourceValue(sourceRow, mapping?.changeLabelColumn),
      };
    }) ?? [];
  const changeCounts = { new: 0, update: 0, unchanged: 0 };
  const descriptiveCounts = new Map<string, number>();
  for (const { change, changeLabel } of previewRows) {
    changeCounts[change] += 1;
    if (changeLabel)
      descriptiveCounts.set(changeLabel, (descriptiveCounts.get(changeLabel) ?? 0) + 1);
  }
  const writeCount =
    previewState?.writeRowNumbers?.length ?? changeCounts.new + changeCounts.update;
  const previewSummary =
    previewState && !editedDate && !saveUncertain
      ? `${changeCounts.new} new, ${changeCounts.update} updated, ${changeCounts.unchanged} unchanged, ${previewState.leftOutRows.length} left out`
      : null;

  useEffect(() => {
    onPreviewSummaryRef.current?.(previewSummary);
  }, [previewSummary]);

  useEffect(() => {
    onLockChangeRef.current?.(locked);
  }, [locked]);

  useEffect(() => {
    return () => {
      onLockChangeRef.current?.(false);
      onPreviewSummaryRef.current?.(null);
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
    setDateOverrides(new Map());
    setEditedDate(null);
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
    setEditedDate(null);
    setPreviewing(false);
    // Which rows are ready can differ in the new context, so require a full recheck.
    setCheck((current) => current && { ...current, canLeaveOut: false });
  }, [asOf, mode, saving, saveUncertain]);

  function invalidatePreview() {
    previewGenRef.current += 1;
    setPreviewState(null);
    setEditedDate(null);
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
    setEditedDate(null);
    setError("");
  }

  async function handleFile(file: File | undefined) {
    if (!file || locked) return;
    const gen = ++loadGenRef.current;
    saveMappingGenRef.current += 1;
    invalidatePreview();
    setLoadedSource(null);
    setDateOverrides(new Map());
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

    const next = { ...mapping, columns: nextColumns };
    if (Object.keys(nextRelationLookup).length > 0) next.relationLookup = nextRelationLookup;
    else delete next.relationLookup;
    if (
      mapping.matchBy &&
      mapping.columns[header] === mapping.matchBy &&
      !mappedTargets.has(mapping.matchBy)
    ) {
      delete next.matchBy;
      delete next.history;
    }
    setMapping(next);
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
    const next = { ...mapping, effectiveStartColumn: nextColumn || undefined };
    delete next.useImportDateForBlanks;
    delete next.dateSourceColumn;
    if (!nextColumn) delete next.history;
    setMapping(next);
  }

  function updateDateFallback(checked: boolean) {
    if (!mapping || locked) return;
    invalidatePreview();
    const next = { ...mapping };
    if (checked) next.useImportDateForBlanks = true;
    else delete next.useImportDateForBlanks;
    setMapping(next);
  }

  function updateMatchBy(nextMatchBy: string) {
    if (!mapping || locked) return;
    invalidatePreview();
    const next = { ...mapping };
    delete next.matchBy;
    delete next.recordIdColumn;
    if (nextMatchBy.startsWith("id:")) next.recordIdColumn = nextMatchBy.slice(3);
    else if (nextMatchBy) next.matchBy = nextMatchBy;
    if (
      !next.recordIdColumn &&
      !uniqueFields.some((f) => f.id === next.matchBy && f.type === "text")
    )
      delete next.history;
    setMapping(next);
  }

  async function handlePreview(
    source = loadedSource,
    leftOutRows: number[] = [],
    overrides = dateOverrides,
  ) {
    if (!source || !mapping || previewing || saving || saveUncertain || savingMapping) return;
    const gen = ++previewGenRef.current;
    const partial = leftOutRows.length > 0;
    const submitted = partial
      ? filterSourceRows(source, (rowNumber) => !leftOutRows.includes(rowNumber))
      : source;
    const input = previewInput(submitted, mapping, overrides, asOf);
    const temporaryColumn =
      input.mapping.effectiveStartColumn !== mapping.effectiveStartColumn
        ? input.mapping.effectiveStartColumn
        : undefined;
    const displayError = (message: string) =>
      temporaryColumn
        ? message.replaceAll(
            `"${temporaryColumn}"`,
            `"${mapping.effectiveStartColumn ?? "Effective date"}"`,
          )
        : message;
    setPreviewState(null);
    setEditedDate(null);
    setChangeFilter("all");
    setPreviewing(true);
    setError("");
    setStatusMessage("");
    // A partial preview keeps the issues it leaves out, so going back or failing loses nothing.
    if (!partial) {
      setIssues([]);
      setCheck(null);
    }

    try {
      const result = await onPreview({ ...input, asOf, mode });
      if (previewGenRef.current !== gen) return;
      setPreviewing(false);
      if (!result.ok) {
        const found = (result.issues ?? []).map((issue) =>
          temporaryColumn && issue.column === temporaryColumn && issue.fieldId === "$effectiveStart"
            ? {
                ...issue,
                column: mapping.effectiveStartColumn,
                message: displayError(issue.message),
              }
            : issue,
        );
        const nextIssues = withOriginalRows(found, submitted.rowNumbers);
        const nextCheck = checkRowIssues(submitted, mapping, found);
        setError(withOriginalRow(displayError(result.error), submitted.rowNumbers));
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
        writeRowNumbers: result.writeRowNumbers?.map((row) => submitted.rowNumbers[row - 1] ?? row),
        leftOutRows,
        schemaRevisionId: result.schemaRevisionId,
        asOf,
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
          ? withOriginalRow(displayError(err.message), submitted.rowNumbers)
          : "Preview failed. Check your values.",
      );
    }
  }

  function handleApplyCorrections() {
    if (!loadedSource || locked) return;
    const corrected = applyCorrections(loadedSource, correctionGroups, corrections, dateOverrides);
    setLoadedSource(corrected.source);
    setDateOverrides(corrected.dateOverrides);
    setCorrections({});
    void handlePreview(corrected.source, [], corrected.dateOverrides);
  }

  function recheckEditedDate() {
    if (
      !editedDate ||
      !previewState ||
      saving ||
      saveUncertain ||
      !isValidIsoDate(editedDate.value)
    ) {
      return;
    }
    const next = new Map(dateOverrides).set(editedDate.rowNumber, editedDate.value);
    setDateOverrides(next);
    // A new date can change a match. Include held rows in duplicate checks again.
    void handlePreview(loadedSource, [], next);
  }

  async function handleSave() {
    if (!previewState || saving || editedDate || writeCount === 0) return;
    const savedRowNumbers = previewState.writeRowNumbers ?? previewState.rowNumbers;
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
        if (result.stale) {
          setSaveUncertain(false);
          setPreviewState(null);
          setCheck((current) => current && { ...current, canLeaveOut: false });
        }
        setError(withOriginalRow(result.error, savedRowNumbers));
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
      setDateOverrides(new Map([...dateOverrides].filter(([row]) => leftOutRows.includes(row))));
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
      setError(err instanceof Error ? withOriginalRow(err.message, savedRowNumbers) : "");
    }

    if (completed) {
      onComplete?.(completed);
    }
  }

  const correctionGroups = useMemo(() => groupRowIssues(check?.rowIssues ?? []), [check]);
  const issueRows = new Set(check?.rowIssues.map(({ row }) => row));
  // A partial submission must leave out the complete history of each held record.
  const idColumn = mapping?.recordIdColumn;
  if (mapping?.history && idColumn && loadedSource && issueRows.size) {
    const group = (n: number) => sourceRowsByNumber.get(n)?.[idColumn]?.trim().toLowerCase();
    const held = new Set([...issueRows].map(group));
    for (const n of loadedSource.rowNumbers) if (held.has(group(n))) issueRows.add(n);
  }
  const rowsNeedingAttention = (loadedSource?.rowNumbers ?? []).filter((row) => issueRows.has(row));
  const visibleIssues = previewState || previewing ? [] : issues;
  // Show file row numbers once the preview no longer covers the whole file in order.
  const showRowNumbers =
    hasSourceRowOrder &&
    (mapping?.history ||
      previewState.leftOutRows.length > 0 ||
      previewState.rowNumbers.some((rowNumber, index) => rowNumber !== index + 1));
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
              This column dates both new records and updates. Use YYYY-MM-DD.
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
              {mapping.effectiveStartColumn && (
                <label className="flex items-center gap-2 text-[length:var(--text-caption)]">
                  <input
                    checked={mapping.useImportDateForBlanks === true}
                    disabled={locked}
                    onChange={(event) => updateDateFallback(event.target.checked)}
                    type="checkbox"
                  />
                  Use import date ({asOf}) for blank effective dates
                </label>
              )}

              <label className="flex items-center gap-2 text-[length:var(--text-caption)]">
                <span className="font-[var(--font-weight-medium)] text-[var(--color-text-muted)]">
                  Match existing by (optional)
                </span>
                <select
                  aria-label="Match existing by"
                  className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
                  disabled={locked}
                  onChange={(event) => updateMatchBy(event.target.value)}
                  value={
                    mapping.recordIdColumn
                      ? "id:" + mapping.recordIdColumn
                      : (mapping.matchBy ?? "")
                  }
                >
                  <option value="">Always create new records</option>
                  {mapping.recordIdColumn &&
                    !loadedSource.headers.includes(mapping.recordIdColumn) && (
                      <option value={"id:" + mapping.recordIdColumn}>
                        {mapping.recordIdColumn} (missing ID column)
                      </option>
                    )}
                  {uniqueFields.map((field) => (
                    <option key={field.id} value={field.id}>
                      {fieldDisplayLabel(field)} (upsert)
                    </option>
                  ))}
                  <optgroup label="Arrusted record ID">
                    {loadedSource.headers.map((header) => (
                      <option key={header} value={"id:" + header}>
                        {header} (record ID)
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              {(mapping.history || canUseHistory) && (
                <label className="flex items-center gap-2 text-[length:var(--text-caption)]">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={!!mapping.history}
                    onChange={(event) => {
                      invalidatePreview();
                      setMapping({ ...mapping, history: event.target.checked });
                    }}
                  />
                  Import as a changelog (multiple dates per record)
                  {!canUseHistory &&
                    " — Choose a dated model, date column and stable ID or unique text field, or turn this off."}
                </label>
              )}
            </div>

            {!previewState && (
              <div className="flex items-center gap-2">
                {dateOverrides.size > 0 && (
                  <Button
                    disabled={locked}
                    intent="secondary"
                    size="sm"
                    onClick={() => {
                      invalidatePreview();
                      setDateOverrides(new Map());
                    }}
                  >
                    Reset date edits
                  </Button>
                )}
                <Button
                  disabled={locked}
                  intent="primary"
                  size="sm"
                  onClick={() => void handlePreview()}
                >
                  {previewing ? "Checking records..." : "Preview changes"}
                </Button>
              </div>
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
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
                3. Review {previewState.rows.length} row{previewState.rows.length === 1 ? "" : "s"}
              </span>
              {changeCounts.new > 0 && (
                <Badge size="xs" tone="success">
                  {changeCounts.new} new
                </Badge>
              )}
              {changeCounts.update > 0 && (
                <Badge size="xs" tone="info">
                  {changeCounts.update} update{changeCounts.update === 1 ? "" : "s"}
                </Badge>
              )}
              {changeCounts.unchanged > 0 && (
                <Badge size="xs" tone="neutral">
                  {changeCounts.unchanged} unchanged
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
                disabled={saving || editedDate !== null || writeCount === 0}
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

          {writeCount === 0 && (
            <p className="m-0 mb-3 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
              No changes to submit.
            </p>
          )}
          {previewState.leftOutRows.length > 0 && (
            <p className="m-0 mb-3 break-words text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
              {writeCount > 0 &&
                `Only the ${rowCount(writeCount)} with changes will be submitted. `}
              {rowCount(previewState.leftOutRows.length)} left out. Data rows:{" "}
              {previewState.leftOutRows.join(", ")}
            </p>
          )}

          <label className="mb-2 flex items-center gap-2 text-[length:var(--text-caption)]">
            Filter by change
            <select
              className="rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1"
              disabled={editedDate !== null}
              onChange={(event) => setChangeFilter(event.target.value)}
              value={changeFilter}
            >
              <option value="all">All ({previewState.rows.length})</option>
              <option disabled={changeCounts.new === 0} value="new">
                New records ({changeCounts.new})
              </option>
              <option disabled={changeCounts.update === 0} value="update">
                Updates ({changeCounts.update})
              </option>
              <option disabled={changeCounts.unchanged === 0} value="unchanged">
                Unchanged ({changeCounts.unchanged})
              </option>
              {descriptiveCounts.size > 0 && (
                <optgroup label="Change labels">
                  {[...descriptiveCounts].map(([label, count]) => (
                    <option key={label} value={`label:${label}`}>
                      {label} ({count})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <div className="max-h-72 overflow-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)]">
            <table className="w-max min-w-full border-separate border-spacing-0 text-left text-[length:var(--text-caption)]">
              <thead className="sticky top-0 z-20 text-[var(--color-text-muted)]">
                <tr>
                  <th className={cx(previewHeader, changeColumn, "z-10")} scope="col">
                    Change
                  </th>
                  <th className={cx(previewHeader, dateColumn, "z-10")} scope="col">
                    Effective date
                  </th>
                  {showRowNumbers && (
                    <th className={previewHeader} scope="col">
                      Data row
                    </th>
                  )}
                  {previewFields.map((field) => (
                    <th className={previewHeader} key={field.id} scope="col">
                      {fieldDisplayLabel(field)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewRows.map(({ row, rowNumber, sourceRow, change, changeLabel }, index) => {
                  if (
                    changeFilter !== "all" &&
                    changeFilter !== change &&
                    changeFilter !== `label:${changeLabel}`
                  )
                    return null;
                  const effectiveDate = row.effectiveStart ?? previewState.asOf;
                  const fixedFirstDate = model.temporal === "timeless" && change === "new";
                  const editingThisDate =
                    rowNumber !== undefined && editedDate?.rowNumber === rowNumber;
                  return (
                    <tr key={rowNumber ?? index}>
                      <td
                        className={cx(
                          previewCell,
                          changeColumn,
                          "z-10 bg-[var(--color-bg-surface)]",
                        )}
                      >
                        <div
                          className={cx(
                            "font-[var(--font-weight-medium)]",
                            change === "new" && "text-[var(--color-status-success-ink)]",
                            change === "update" && "text-[var(--color-status-info-ink)]",
                            change === "unchanged" && "text-[var(--color-text-muted)]",
                          )}
                        >
                          {row.beforeFirst && change === "update"
                            ? "Backfill"
                            : changeLabels[change]}
                        </div>
                        {changeLabel && (
                          <div className="break-words text-[var(--color-text-muted)]">
                            {changeLabel}
                          </div>
                        )}
                      </td>
                      <td
                        className={cx(previewCell, dateColumn, "z-10 bg-[var(--color-bg-surface)]")}
                      >
                        {editingThisDate ? (
                          <>
                            <input
                              aria-label={`Effective date for data row ${rowNumber}`}
                              className="max-w-full rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1"
                              onChange={(event) =>
                                setEditedDate({ rowNumber, value: event.target.value })
                              }
                              type="date"
                              value={editedDate.value}
                            />
                            <div className="mt-1 flex flex-wrap gap-1">
                              <Button
                                disabled={!isValidIsoDate(editedDate.value)}
                                intent="secondary"
                                onClick={recheckEditedDate}
                                size="xs"
                              >
                                Recheck date
                              </Button>
                              <Button
                                intent="secondary"
                                onClick={() => setEditedDate(null)}
                                size="xs"
                              >
                                Cancel
                              </Button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="flex items-center gap-1">
                              <span>{fixedFirstDate ? "1900-01-01" : effectiveDate}</span>
                              {!fixedFirstDate && rowNumber !== undefined && (
                                <Button
                                  aria-label={`Edit effective date for data row ${rowNumber}`}
                                  disabled={saving || saveUncertain || editedDate !== null}
                                  intent="secondary"
                                  onClick={() => setEditedDate({ rowNumber, value: effectiveDate })}
                                  size="xs"
                                >
                                  Edit
                                </Button>
                              )}
                            </div>
                            <div className="break-words text-[var(--color-text-muted)]">
                              {fixedFirstDate
                                ? "Fixed first date"
                                : dateCaption(
                                    mapping,
                                    sourceRow,
                                    rowNumber !== undefined && dateOverrides.has(rowNumber),
                                  )}
                              {row.effectiveEnd && <div>Through {row.effectiveEnd}</div>}
                            </div>
                          </>
                        )}
                      </td>
                      {showRowNumbers && <td className={previewCell}>{rowNumber}</td>}
                      {previewFields.map((field) => {
                        const labels = lookupPreviewLabels(previewState, row, field.id);
                        const changed = row.changedFields?.includes(field.id);
                        const hasPreviousValue =
                          changed &&
                          field.type !== "relation" &&
                          field.type !== "relation_list" &&
                          row.previousValues &&
                          Object.hasOwn(row.previousValues, field.id);
                        return (
                          <td
                            className={cx(
                              previewCell,
                              changed && "bg-[var(--color-status-info-bg)]",
                            )}
                            key={field.id}
                          >
                            {formatPreviewCell(row.values[field.id], labels)}
                            {changed && <span className="sr-only"> (changed)</span>}
                            {hasPreviousValue && (
                              <div className="text-[var(--color-text-muted)]">
                                Before: {formatPreviewCell(row.previousValues?.[field.id], labels)}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
