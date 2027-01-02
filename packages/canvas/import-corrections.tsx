"use client";

import { Button } from "@autograph/components";
import {
  isValidIsoDate,
  type ImportMapping,
  type ImportMappingIssue,
} from "@autograph/work-session-tools/import/mapping";

export type LoadedCsvSource = {
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
  /** Original 1-based data row number for each entry in `rows`. */
  rowNumbers: number[];
};

/** An issue confirmed against the exact source cell that was checked. */
type RowIssue = {
  code: "unresolved_relation" | "ambiguous_relation" | "invalid_effective_start";
  column: string;
  rawValue: string;
  effectiveDate?: string;
  /** Original data row number. */
  row: number;
};

export type ImportCheck = {
  rowIssues: RowIssue[];
  /** True only when row-local issues fully explain the failed check. */
  canLeaveOut: boolean;
};

export type CorrectionGroup = Omit<RowIssue, "row"> & { key: string; rows: Set<number> };

export function rowCount(count: number): string {
  return `${count} row${count === 1 ? "" : "s"}`;
}

/** The server numbers the rows it received. Restore the file's numbering in a "Row N:" prefix. */
export function withOriginalRow(message: string, rowNumbers: readonly number[]): string {
  return message.replace(
    /^Row (\d+):/u,
    (prefix, row: string) => `Row ${rowNumbers[Number(row) - 1] ?? row}:`,
  );
}

export function withOriginalRows(
  issues: readonly ImportMappingIssue[],
  rowNumbers: readonly number[],
): ImportMappingIssue[] {
  return issues.map((issue) => ({
    ...issue,
    ...(issue.row !== undefined ? { row: rowNumbers[issue.row - 1] ?? issue.row } : {}),
    message: withOriginalRow(issue.message, rowNumbers),
  }));
}

/** `issues` must still use the numbering of the submitted `source` rows. */
export function checkRowIssues(
  source: Pick<LoadedCsvSource, "rows" | "rowNumbers">,
  mapping: ImportMapping,
  issues: readonly ImportMappingIssue[],
): ImportCheck {
  const rowIssues = issues.flatMap(
    ({ code, row, column, fieldId, rawValue, effectiveDate }): RowIssue[] => {
      if (row === undefined || column === undefined) return [];
      const sourceRow = source.rows[row - 1];
      const originalRow = source.rowNumbers[row - 1];
      if (!sourceRow || originalRow === undefined) return [];
      if (code === "invalid_effective_start") {
        if (fieldId !== "$effectiveStart" || mapping.effectiveStartColumn !== column) return [];
        const value = Object.hasOwn(sourceRow, column) ? (sourceRow[column]?.trim() ?? "") : "";
        if (isValidIsoDate(value)) return [];
        return [{ code, column, rawValue: value, row: originalRow }];
      }
      if (code !== "unresolved_relation" && code !== "ambiguous_relation") return [];
      if (!fieldId || !rawValue?.trim()) return [];
      if (!Object.hasOwn(mapping.columns, column) || mapping.columns[column] !== fieldId) return [];
      const value = rawValue.trim();
      if (!Object.hasOwn(sourceRow, column) || sourceRow[column]?.trim() !== value) return [];
      return [
        {
          code,
          column,
          rawValue: value,
          ...(effectiveDate ? { effectiveDate } : {}),
          row: originalRow,
        },
      ];
    },
  );
  return {
    rowIssues,
    // Date failures prevent validating the full set of matched identities.
    canLeaveOut:
      // Different historical keys may identify the same record. Only IDs group safely here.
      (!mapping.history || !!mapping.recordIdColumn) &&
      issues.length > 0 &&
      rowIssues.length === issues.length &&
      !issues.some(
        (issue) =>
          issue.fieldId === mapping.matchBy ||
          (mapping.matchBy && issue.code === "invalid_effective_start"),
      ),
  };
}

export function groupRowIssues(rowIssues: readonly RowIssue[]): CorrectionGroup[] {
  const groups = new Map<string, CorrectionGroup>();
  for (const { row, ...issue } of rowIssues) {
    const key = JSON.stringify([
      issue.column,
      issue.rawValue,
      issue.effectiveDate ?? null,
      issue.code === "invalid_effective_start" ? row : null,
    ]);
    const group = groups.get(key);
    if (group) group.rows.add(row);
    else groups.set(key, { ...issue, key, rows: new Set([row]) });
  }
  return [...groups.values()];
}

export function applyCorrections(
  source: LoadedCsvSource,
  groups: readonly CorrectionGroup[],
  corrections: Readonly<Record<string, string>>,
  existingDateOverrides: ReadonlyMap<number, string>,
): { source: LoadedCsvSource; dateOverrides: ReadonlyMap<number, string> } {
  const dateOverrides = new Map(existingDateOverrides);
  for (const { code, key, rows } of groups) {
    const value = corrections[key]?.trim();
    if (code === "invalid_effective_start" && isValidIsoDate(value)) {
      for (const row of rows) dateOverrides.set(row, value);
    }
  }
  const relationGroups = groups.filter(({ code }) => code !== "invalid_effective_start");
  return {
    dateOverrides,
    source: {
      ...source,
      rows: source.rows.map((row, index) => {
        let next = row;
        for (const { key, column, rows } of relationGroups) {
          const value = corrections[key]?.trim();
          if (value && rows.has(source.rowNumbers[index]!)) next = { ...next, [column]: value };
        }
        return next;
      }),
    },
  };
}

/** Keep only the rows whose original number passes `keep`. */
export function filterSourceRows(
  source: LoadedCsvSource,
  keep: (rowNumber: number) => boolean,
): LoadedCsvSource {
  return {
    ...source,
    rows: source.rows.filter((_, index) => keep(source.rowNumbers[index]!)),
    rowNumbers: source.rowNumbers.filter(keep),
  };
}

export function ImportCorrections({
  groups,
  corrections,
  readyCount,
  leftOutRows,
  canLeaveOut,
  disabled,
  onChange,
  onApply,
  onPreviewReady,
}: {
  groups: readonly CorrectionGroup[];
  corrections: Readonly<Record<string, string>>;
  readyCount: number;
  leftOutRows: readonly number[];
  canLeaveOut: boolean;
  disabled: boolean;
  onChange: (key: string, value: string) => void;
  onApply: () => void;
  onPreviewReady: () => void;
}) {
  const hasDates = groups.some(({ code }) => code === "invalid_effective_start");
  const hasRelations = groups.some(({ code }) => code !== "invalid_effective_start");
  const hasCorrection = groups.some(({ key, rawValue, code }) => {
    const value = corrections[key]?.trim();
    return code === "invalid_effective_start"
      ? isValidIsoDate(value)
      : Boolean(value) && value !== rawValue;
  });
  return (
    <div
      className="mt-3 rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] p-3 text-[length:var(--text-caption)]"
      data-testid="import-corrections"
    >
      <div className="font-[var(--font-weight-semibold)]">
        {hasDates
          ? hasRelations
            ? "Correct effective dates and linked records"
            : "Correct effective dates"
          : "Correct linked records"}
      </div>
      {hasRelations && (
        <p className="m-0 mt-1 text-[var(--color-text-muted)]">
          Enter the exact value of an existing record, or its record ID. Each correction applies to
          every row listed with it.
        </p>
      )}
      <div className="mt-2 flex flex-col gap-2">
        {groups.map(({ key, code, column, rawValue, effectiveDate, rows }) => (
          <label className="flex flex-wrap items-center gap-2" key={key}>
            {code === "invalid_effective_start" ? (
              <span className="min-w-0 break-words">
                Effective date for data row {rows.values().next().value}
              </span>
            ) : (
              <span className="min-w-0 break-words">
                {column}: &ldquo;{rawValue}&rdquo;
                {effectiveDate ? ` as of ${effectiveDate}` : ""} (
                {code === "ambiguous_relation" ? "several matches" : "no match"},{" "}
                {rowCount(rows.size)})
              </span>
            )}
            <input
              aria-label={
                code === "invalid_effective_start"
                  ? `Effective date for data row ${rows.values().next().value}`
                  : effectiveDate
                    ? `Correct ${column} value ${rawValue} as of ${effectiveDate}`
                    : `Correct ${column} value ${rawValue}`
              }
              className="w-56 rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-2 py-1 text-[length:var(--text-caption)] text-[var(--color-text-primary)]"
              disabled={disabled}
              onChange={(event) => onChange(key, event.target.value)}
              placeholder="Replace with..."
              type={code === "invalid_effective_start" ? "date" : "text"}
              value={corrections[key] ?? ""}
            />
          </label>
        ))}
      </div>
      <div className="mt-2">
        <Button
          disabled={disabled || !hasCorrection}
          intent="secondary"
          size="sm"
          onClick={onApply}
        >
          Apply corrections and recheck
        </Button>
      </div>
      {readyCount > 0 && (
        <div className="mt-3 border-t border-[var(--color-border-subtle)] pt-3">
          {canLeaveOut ? (
            <>
              <p className="m-0 break-words">
                {rowCount(readyCount)} without these issues. {rowCount(leftOutRows.length)} would be
                left out and kept here to correct. Data rows: {leftOutRows.join(", ")}
              </p>
              <div className="mt-2">
                <Button disabled={disabled} intent="secondary" size="sm" onClick={onPreviewReady}>
                  {`Leave out ${leftOutRows.length} and preview ${rowCount(readyCount)}`}
                </Button>
              </div>
            </>
          ) : (
            <p className="m-0">
              Rows can&rsquo;t be left out yet. Resolve any other errors, then preview changes
              again.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
