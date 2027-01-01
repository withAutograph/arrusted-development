"use client";

import { rejectUnknownKeys } from "../../../../engines/format/spec-primitives";
import type { DataTableFilter } from "../DataTable";
import type { CompositionSpec } from "../spec";
import { optionalString, requireObject } from "../spec";
import {
  formatFilterSummary,
  validateFilterFields,
  validateFilterMatch,
  type FilterMatch,
  validateFiltersForFields,
  type FilterField,
} from "./filter-contract";
import { FilterToolbar } from "./FilterToolbar";

export type FilterSpec = {
  fields: FilterField[];
  filters: DataTableFilter[];
  ariaLabel?: string;
  filterMatch?: FilterMatch;
};

export function validateFilterSpec(value: unknown): FilterSpec {
  const object = requireObject(value, "filter_summary.config");
  rejectUnknownKeys(
    object,
    new Set(["fields", "filters", "filterMatch", "ariaLabel"]),
    "filter_summary.config",
  );
  const fields = validateFilterFields(object.fields);
  const filters = validateFiltersForFields(object.filters, fields);
  return {
    fields,
    filters,
    ...(object.filterMatch === undefined
      ? {}
      : { filterMatch: validateFilterMatch(object.filterMatch) }),
    ariaLabel: optionalString(object.ariaLabel, "filter_summary.ariaLabel"),
  };
}

/** Renders validated filter state as a read-only summary without implying that a JSON spec owns callbacks. */
export function FilterSpecComposition(props: {
  spec: CompositionSpec<"filter_summary", FilterSpec>;
}) {
  const { fields, filters, ariaLabel = "Applied filters" } = props.spec.config;
  return (
    <section aria-label={ariaLabel} className="grid gap-[var(--space-2)]">
      <p className="m-0 text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)]">
        Applied filters
      </p>
      {filters.length > 1 ? (
        <p className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
          {props.spec.config.filterMatch === "any"
            ? "Any condition can match."
            : "All conditions must match."}
        </p>
      ) : null}
      {filters.length ? (
        <ul className="m-0 flex list-none flex-wrap gap-[var(--space-2)] p-0">
          {filters.map((filter, index) => {
            const field = fields.find((candidate) => candidate.id === filter.columnId)!;
            return (
              <li
                key={`${filter.columnId}-${index}`}
                className="rounded-[var(--radius-control)] bg-[var(--color-bg-subtle)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-caption)]"
              >
                {formatFilterSummary(filter, field)}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          No filters applied.
        </p>
      )}
    </section>
  );
}

/** Binds a validated JSON spec to callbacks that remain in trusted host code. */
export function FilterSpecAdapter(props: {
  spec: FilterSpec;
  onFiltersChange: (filters: DataTableFilter[]) => void;
}) {
  const spec = validateFilterSpec(props.spec);
  return (
    <section aria-label={spec.ariaLabel ?? "Filters"}>
      <FilterToolbar
        fields={spec.fields}
        filters={spec.filters}
        filterMatch={spec.filterMatch}
        onFiltersChange={props.onFiltersChange}
      />
    </section>
  );
}
