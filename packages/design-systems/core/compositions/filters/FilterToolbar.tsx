"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Button } from "../../components/Button";
import { Checkbox, FieldFrame, Select, TextField } from "../../components/FormControls";
import { BodyPortalPopover } from "../../components/Overlays";
import { SearchableListbox } from "../../components/searchable-listbox";
import { Sheet } from "../../components/sheet";
import { cx, focusRing } from "../../components/utils";
import type { DataTableFilter } from "../DataTable";
import {
  formatFilterSummary,
  formatFilterValue,
  getFilterOperators,
  validateFilterFields,
  validateFiltersForFields,
  type FilterField,
  type FilterMatch,
  type NumericFilterFormatter,
} from "./filter-contract";

export type FilterToolbarProps = {
  fields: readonly FilterField[];
  filters: readonly DataTableFilter[];
  filterMatch?: FilterMatch;
  onFilterMatchChange?: (match: FilterMatch) => void;
  onFiltersChange: (filters: DataTableFilter[]) => void;
  valueOptions?: Readonly<
    Record<string, readonly { value: string | number | boolean; label: string }[]>
  >;
  valueFormatters?: ReadonlyMap<string, NumericFilterFormatter>;
};

type EditTarget = { index: number; snapshot: DataTableFilter };
const VISIBLE_SUMMARY_COUNT = 3;

export function FilterToolbar(props: FilterToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const addButtonContainerRef = useRef<HTMLSpanElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [showAllSummaries, setShowAllSummaries] = useState(false);
  const [draft, setDraft] = useState<DataTableFilter | null>(null);
  const [addDrafts, setAddDrafts] = useState<Record<string, DataTableFilter>>({});
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const [commitError, setCommitError] = useState<string | null>(null);
  const narrow = useNarrowScreen();
  const validatedFields = validateFilterFields(props.fields);
  const orderedFields = [...validatedFields].sort(
    (left, right) =>
      (left.priority ?? Number.MAX_SAFE_INTEGER) - (right.priority ?? Number.MAX_SAFE_INTEGER),
  );

  const close = () => {
    const anchor = anchorRef.current;
    setOpen(false);
    setDraft(null);
    setAddDrafts({});
    setEditTarget(null);
    setCommitError(null);
    window.setTimeout(() => {
      const focusTarget = anchor?.isConnected
        ? anchor
        : addButtonContainerRef.current?.querySelector<HTMLButtonElement>("button");
      focusTarget?.focus();
    }, 0);
  };

  const showAdd = (anchor: HTMLElement) => {
    anchorRef.current = anchor;
    const firstField = orderedFields[0];
    setDraft(
      firstField
        ? defaultDraft(firstField, availableOptions(firstField, props.valueOptions))
        : null,
    );
    setAddDrafts({});
    setEditTarget(null);
    setCommitError(null);
    setEditorVersion((version) => version + 1);
    setOpen(true);
  };

  const showEdit = (anchor: HTMLElement, filter: DataTableFilter, index: number) => {
    anchorRef.current = anchor;
    setDraft(cloneFilter(filter));
    setAddDrafts({});
    setEditTarget({ index, snapshot: cloneFilter(filter) });
    setCommitError(null);
    setEditorVersion((version) => version + 1);
    setOpen(true);
  };

  const commitFilter = (next: DataTableFilter) => {
    const nextFilters = [...props.filters];
    if (editTarget) {
      const current = nextFilters[editTarget.index];
      if (!current || !sameFilter(current, editTarget.snapshot)) {
        setCommitError("This filter changed while you edited it. Close the editor and try again.");
        return;
      }
      nextFilters[editTarget.index] = next;
    } else {
      const pending = Object.values(addDrafts).filter((filter) => !isEmptyDraft(filter));
      if (pending.length === 0) {
        try {
          validateFiltersForFields([next], validatedFields);
        } catch (error) {
          setCommitError(error instanceof Error ? error.message : "The filter is invalid.");
        }
        return;
      }
      nextFilters.push(...pending);
    }
    try {
      validateFiltersForFields(nextFilters, validatedFields);
    } catch (error) {
      setCommitError(error instanceof Error ? error.message : "The filter is invalid.");
      return;
    }
    props.onFiltersChange(nextFilters);
    close();
  };

  const removeFilter = (index: number) => {
    props.onFiltersChange(props.filters.filter((_, filterIndex) => filterIndex !== index));
    window.setTimeout(() => {
      const chips = toolbarRef.current?.querySelectorAll<HTMLButtonElement>("[data-filter-chip]");
      const target = chips?.[index] ?? chips?.[index - 1];
      if (target) target.focus();
      else addButtonContainerRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }, 0);
  };

  const pendingFields = editTarget
    ? []
    : Object.entries(addDrafts)
        .filter(([, filter]) => !isEmptyDraft(filter))
        .map(([fieldId]) => fieldId);

  const panel = (
    <FilterPanel
      fields={orderedFields}
      valueOptions={props.valueOptions}
      valueFormatters={props.valueFormatters}
      draft={draft}
      editorVersion={editorVersion}
      onFieldSelect={(field) => {
        if (draft?.columnId === field.id) {
          if (!editTarget) {
            setAddDrafts((current) => ({ ...current, [field.id]: draft }));
          }
          return;
        }
        const next =
          addDrafts[field.id] ?? defaultDraft(field, availableOptions(field, props.valueOptions));
        setDraft(next);
        if (!editTarget && field.type === "boolean") {
          setAddDrafts((current) => ({ ...current, [field.id]: next }));
        }
        setCommitError(null);
        setEditorVersion((version) => version + 1);
      }}
      onDraftChange={(next) => {
        setDraft(next);
        if (!editTarget) {
          setAddDrafts((current) => ({ ...current, [next.columnId]: next }));
        }
        setCommitError(null);
      }}
      onCommit={commitFilter}
      onCancel={close}
      error={commitError}
      pendingFields={pendingFields}
      canApply={Boolean(editTarget ? draft && !isEmptyDraft(draft) : pendingFields.length > 0)}
    />
  );

  return (
    <div ref={toolbarRef} className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
      <span ref={addButtonContainerRef} className="inline-flex">
        <Button
          size="sm"
          aria-expanded={open && editTarget === null}
          aria-haspopup="dialog"
          disabled={orderedFields.length === 0}
          onClick={(event) =>
            open && editTarget === null ? close() : showAdd(event.currentTarget)
          }
        >
          Add filter
        </Button>
      </span>
      {orderedFields.length === 0 ? (
        <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
          No filter properties are available.
        </span>
      ) : null}
      {props.filters.length >= 2 ? (
        props.onFilterMatchChange ? (
          <Select
            size="sm"
            aria-label="Match conditions"
            value={props.filterMatch ?? "all"}
            options={[
              { value: "all", label: "Match all" },
              { value: "any", label: "Match any" },
            ]}
            onValueChange={(value) => props.onFilterMatchChange?.(value === "any" ? "any" : "all")}
          />
        ) : (
          <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            {props.filterMatch === "any" ? "Match any" : "Match all"}
          </span>
        )
      ) : null}
      {props.filters
        .slice(0, showAllSummaries ? undefined : VISIBLE_SUMMARY_COUNT)
        .map((filter, index) => {
          const field = validatedFields.find((candidate) => candidate.id === filter.columnId);
          const label = field
            ? formatFilterSummary(filter, field, props.valueFormatters?.get(field.id))
            : `${filter.columnId}: stale filter`;
          return (
            <span
              key={index}
              className="inline-flex max-w-full items-center rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)]"
            >
              <button
                type="button"
                data-filter-chip
                className={cx(
                  "min-w-0 truncate rounded-l-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]",
                  focusRing,
                )}
                aria-expanded={open && editTarget?.index === index}
                aria-haspopup={field ? "dialog" : undefined}
                onClick={(event) => field && showEdit(event.currentTarget, filter, index)}
              >
                {label}
              </button>
              <button
                type="button"
                aria-label={`Remove ${label}`}
                className={cx(
                  "shrink-0 rounded-r-[var(--radius-control)] border-l border-[var(--color-border-subtle)] px-[var(--space-2)] py-[var(--space-1)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]",
                  focusRing,
                )}
                onClick={() => removeFilter(index)}
              >
                ×
              </button>
            </span>
          );
        })}
      {props.filters.length > VISIBLE_SUMMARY_COUNT && !showAllSummaries ? (
        <Button
          size="xs"
          intent="ghost"
          aria-label={`Show ${props.filters.length - VISIBLE_SUMMARY_COUNT} additional filters`}
          onClick={() => setShowAllSummaries(true)}
        >
          +{props.filters.length - VISIBLE_SUMMARY_COUNT}
        </Button>
      ) : null}
      {props.filters.length > 0 ? (
        <Button size="xs" intent="ghost" onClick={() => props.onFiltersChange([])}>
          Clear filters
        </Button>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {props.filters.length} active {props.filters.length === 1 ? "filter" : "filters"}.{" "}
        {props.filterMatch === "any" ? "Any condition can match." : "All conditions must match."}
      </span>
      {narrow ? (
        <Sheet open={open} title="Filter" width="min(20rem, calc(100vw - 2rem))" onClose={close}>
          {panel}
        </Sheet>
      ) : (
        <BodyPortalPopover
          anchorRef={anchorRef as RefObject<HTMLElement | null>}
          open={open}
          onClose={close}
          ariaLabel="Filter"
          align="start"
        >
          <div className="w-[min(32rem,calc(100vw-1rem))] p-[var(--space-2)]">{panel}</div>
        </BodyPortalPopover>
      )}
    </div>
  );
}

function FilterPanel(props: {
  fields: readonly FilterField[];
  valueOptions?: FilterToolbarProps["valueOptions"];
  valueFormatters?: FilterToolbarProps["valueFormatters"];
  draft: DataTableFilter | null;
  editorVersion: number;
  onFieldSelect: (field: FilterField) => void;
  onDraftChange: (filter: DataTableFilter) => void;
  onCommit: (filter: DataTableFilter) => void;
  onCancel: () => void;
  error: string | null;
  pendingFields: readonly string[];
  canApply: boolean;
}) {
  const selectedField = props.fields.find((field) => field.id === props.draft?.columnId);
  const valueId = useId();
  useEffect(() => {
    if (!selectedField) return;
    const timeout = window.setTimeout(() => document.getElementById(valueId)?.focus(), 0);
    return () => window.clearTimeout(timeout);
  }, [selectedField?.id, valueId]);

  return (
    <form
      className="flex flex-col gap-[var(--space-3)]"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.draft) props.onCommit(props.draft);
      }}
    >
      <div className="grid min-h-48 grid-cols-1 gap-[var(--space-3)] min-[641px]:grid-cols-[10rem_minmax(0,1fr)]">
        <div
          className="flex gap-[var(--space-1)] overflow-x-auto pb-[var(--space-1)] min-[641px]:max-h-72 min-[641px]:flex-col min-[641px]:overflow-x-visible min-[641px]:overflow-y-auto min-[641px]:border-r min-[641px]:border-[var(--color-border-subtle)] min-[641px]:pb-0 min-[641px]:pr-[var(--space-3)]"
          role="group"
          aria-label="Filter properties"
        >
          {props.fields.map((field, index) => (
            <Button
              key={field.id}
              autoFocus={!selectedField && index === 0}
              type="button"
              size="sm"
              intent="ghost"
              aria-pressed={selectedField?.id === field.id}
              className="shrink-0 justify-start text-left aria-pressed:bg-[var(--color-bg-selected)] aria-pressed:font-[var(--font-weight-semibold)] aria-pressed:text-[var(--color-text-primary)] min-[641px]:w-full"
              onClick={() => props.onFieldSelect(field)}
            >
              {field.label}
              {props.pendingFields.includes(field.id) ? (
                <span
                  aria-hidden="true"
                  className="ml-auto h-2 w-2 shrink-0 rounded-full bg-[var(--color-action-primary)]"
                  data-testid={`pending-${field.id}`}
                />
              ) : null}
            </Button>
          ))}
        </div>
        <div className="min-w-0">
          {selectedField && props.draft ? (
            <FilterEditor
              key={props.editorVersion}
              field={selectedField}
              draft={props.draft}
              options={availableOptions(selectedField, props.valueOptions)}
              formatter={props.valueFormatters?.get(selectedField.id)}
              valueId={valueId}
              onDraftChange={props.onDraftChange}
            />
          ) : (
            <p className="text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
              Choose a property to define a filter.
            </p>
          )}
        </div>
      </div>
      {props.error ? (
        <p
          role="alert"
          className="text-[length:var(--text-caption)] text-[var(--color-status-danger)]"
        >
          {props.error}
        </p>
      ) : null}
      <div className="flex justify-end gap-[var(--space-2)]">
        <Button size="sm" type="button" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button size="sm" intent="primary" type="submit" disabled={!props.draft || !props.canApply}>
          Apply
        </Button>
      </div>
    </form>
  );
}

function FilterEditor(props: {
  field: FilterField;
  draft: DataTableFilter;
  options: readonly FilterValueOption[];
  formatter?: NumericFilterFormatter;
  valueId: string;
  onDraftChange: (filter: DataTableFilter) => void;
}) {
  const operators = getFilterOperators(props.field);
  const conditionOperators = operators.filter((operator) => operator !== "in");
  const supportsValues =
    operators.includes("in") && (props.options.length > 0 || props.draft.operator === "in");
  const supportsCondition = conditionOperators.length > 0;
  const mode = props.draft.operator === "in" ? "values" : "condition";
  const [valueText, setValueText] = useState(() => displayDraftValue(props.draft));
  useEffect(() => {
    setValueText(displayDraftValue(props.draft));
  }, [props.draft.columnId]);

  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      {supportsValues && supportsCondition ? (
        <FieldFrame label="Filter mode">
          <Select
            size="sm"
            aria-label="Filter mode"
            value={mode}
            options={[
              { value: "values", label: "Values" },
              { value: "condition", label: "Condition" },
            ]}
            onValueChange={(nextMode) => {
              if (nextMode === "values") {
                const selected =
                  props.draft.operator === "equals" &&
                  props.options.some((option) => Object.is(option.value, props.draft.value))
                    ? [props.draft.value as FilterValue]
                    : [];
                props.onDraftChange({
                  columnId: props.field.id,
                  operator: "in",
                  value: selected,
                } as DataTableFilter);
                return;
              }
              const selected = Array.isArray(props.draft.value) ? props.draft.value[0] : undefined;
              const nextDraft = defaultConditionDraft(props.field, selected);
              setValueText(displayDraftValue(nextDraft));
              props.onDraftChange(nextDraft);
            }}
          />
        </FieldFrame>
      ) : null}
      {mode === "values" && supportsValues ? (
        <FilterValueChecklist
          field={props.field}
          draft={props.draft}
          options={props.options}
          formatter={props.formatter}
          searchId={props.valueId}
          onDraftChange={props.onDraftChange}
        />
      ) : (
        <ConditionEditor
          field={props.field}
          draft={props.draft}
          valueId={props.valueId}
          valueText={valueText}
          setValueText={setValueText}
          onDraftChange={props.onDraftChange}
        />
      )}
    </div>
  );
}

function ConditionEditor(props: {
  field: FilterField;
  draft: DataTableFilter;
  valueId: string;
  valueText: string;
  setValueText: (value: string) => void;
  onDraftChange: (filter: DataTableFilter) => void;
}) {
  const operators = getFilterOperators(props.field).filter((operator) => operator !== "in");
  return (
    <div className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <FieldFrame label="Operator">
        <Select
          size="sm"
          aria-label={`${props.field.label} operator`}
          value={props.draft.operator}
          options={operators.map((operator) => ({
            value: operator,
            label: operatorLabel(operator),
          }))}
          onValueChange={(operator) =>
            props.onDraftChange({ ...props.draft, operator } as DataTableFilter)
          }
        />
      </FieldFrame>
      <FieldFrame label="Value">
        {props.field.options ? (
          <FilterOptionListbox
            id={props.valueId}
            aria-label={`${props.field.label} value`}
            value={typeof props.draft.value === "string" ? props.draft.value : ""}
            options={props.field.options}
            placeholder="Choose a value"
            onValueChange={(value) =>
              props.onDraftChange({ ...props.draft, value } as DataTableFilter)
            }
          />
        ) : props.field.type === "boolean" ? (
          <Select
            id={props.valueId}
            size="sm"
            aria-label={`${props.field.label} value`}
            value={props.draft.value === true ? "true" : "false"}
            options={[
              { value: "true", label: "Yes" },
              { value: "false", label: "No" },
            ]}
            onValueChange={(value) =>
              props.onDraftChange({
                columnId: props.field.id,
                operator: "equals",
                value: value === "true",
              })
            }
          />
        ) : (
          <TextField
            id={props.valueId}
            size="sm"
            type={props.field.type === "number" ? "number" : "text"}
            step={props.field.type === "number" ? "any" : undefined}
            inputMode={props.field.type === "decimal" ? "decimal" : undefined}
            value={props.valueText}
            onValueChange={(value) => {
              props.setValueText(value);
              const nextValue =
                props.field.type === "number"
                  ? value.trim() === ""
                    ? Number.NaN
                    : Number(value)
                  : props.field.type === "decimal"
                    ? value.trim()
                    : value;
              props.onDraftChange({ ...props.draft, value: nextValue } as DataTableFilter);
            }}
            aria-label={`${props.field.label} value`}
          />
        )}
      </FieldFrame>
    </div>
  );
}

type FilterValue = string | number | boolean;
type FilterValueOption = { value: FilterValue; label: string };

function FilterOptionListbox(props: {
  id?: string;
  "aria-label": string;
  value: string;
  options: readonly { value: string; label: string }[];
  placeholder?: string;
  onValueChange: (value: string) => void;
}) {
  const selectedLabel = props.options.find((option) => option.value === props.value)?.label ?? "";
  const [query, setQuery] = useState(selectedLabel);

  useEffect(() => {
    setQuery(selectedLabel);
  }, [selectedLabel]);

  return (
    <div
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          event.target instanceof HTMLElement &&
          event.target.getAttribute("aria-expanded") === "true"
        ) {
          event.preventDefault();
          event.nativeEvent.stopPropagation();
        }
      }}
    >
      <SearchableListbox
        id={props.id}
        ariaLabel={props["aria-label"]}
        placeholder={props.placeholder ?? "Search options"}
        options={props.options.map((option) => ({
          ...option,
          searchText: option.label,
        }))}
        value={selectedLabel ? props.value : null}
        query={query}
        onQueryChange={setQuery}
        onValueChange={(value) => {
          setQuery(props.options.find((option) => option.value === value)?.label ?? "");
          props.onValueChange(value);
        }}
        getOptionKey={(value) => value}
        maxResults={500}
      />
    </div>
  );
}

function FilterValueChecklist(props: {
  field: FilterField;
  draft: DataTableFilter;
  options: readonly FilterValueOption[];
  formatter?: NumericFilterFormatter;
  searchId: string;
  onDraftChange: (filter: DataTableFilter) => void;
}) {
  const [search, setSearch] = useState("");
  const selected = Array.isArray(props.draft.value) ? props.draft.value : [];
  const { formatter, field } = props;
  const options = [
    ...(formatter
      ? props.options.map((option) => ({
          ...option,
          label: formatFilterValue(option.value, field, formatter),
        }))
      : props.options),
    ...selected
      .filter((value) => !props.options.some((option) => Object.is(option.value, value)))
      .map((value) => ({
        value,
        label: `${formatFilterValue(value, field, formatter)} (unavailable)`,
      })),
  ];
  const shown = options.filter((option) =>
    option.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  const setSelected = (values: FilterValue[]) =>
    props.onDraftChange({
      columnId: props.field.id,
      operator: "in",
      value: values,
    } as DataTableFilter);
  const hasValue = (value: FilterValue) => selected.some((item) => Object.is(item, value));

  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      <TextField
        id={props.searchId}
        size="sm"
        type="search"
        aria-label="Search values"
        placeholder="Search values"
        value={search}
        onValueChange={setSearch}
      />
      <div className="flex items-center justify-between gap-[var(--space-2)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
        <span>{selected.length} selected</span>
        <span className="flex gap-[var(--space-1)]">
          <Button
            type="button"
            size="xs"
            intent="ghost"
            disabled={shown.every((option) => hasValue(option.value))}
            onClick={() =>
              setSelected([
                ...selected,
                ...shown.filter((option) => !hasValue(option.value)).map((option) => option.value),
              ])
            }
          >
            Select shown
          </Button>
          <Button
            type="button"
            size="xs"
            intent="ghost"
            disabled={!shown.some((option) => hasValue(option.value))}
            onClick={() =>
              setSelected(
                selected.filter((value) => !shown.some((option) => Object.is(option.value, value))),
              )
            }
          >
            Clear shown
          </Button>
        </span>
      </div>
      <div
        className="flex max-h-40 flex-col gap-[var(--space-1)] overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] p-[var(--space-2)]"
        aria-label={`${props.field.label} values`}
      >
        {shown.length ? (
          shown.map((option) => (
            <Checkbox
              key={`${typeof option.value}:${String(option.value)}`}
              checked={hasValue(option.value)}
              label={option.label}
              className="min-h-[var(--size-input-xs)]"
              onCheckedChange={(checked) =>
                setSelected(
                  checked
                    ? [...selected, option.value]
                    : selected.filter((value) => !Object.is(value, option.value)),
                )
              }
            />
          ))
        ) : (
          <p className="py-[var(--space-2)] text-center text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            {options.length === 0 ? "No values are available." : "No values match your search."}
          </p>
        )}
      </div>
    </div>
  );
}

function defaultDraft(field: FilterField, options: readonly FilterValueOption[]): DataTableFilter {
  const operators = getFilterOperators(field);
  if (
    operators.includes("in") &&
    (options.length > 0 || operators.every((operator) => operator === "in"))
  ) {
    return { columnId: field.id, operator: "in", value: [] } as DataTableFilter;
  }
  return defaultConditionDraft(field);
}

function isEmptyDraft(filter: DataTableFilter | undefined): boolean {
  if (!filter) return true;
  if (Array.isArray(filter.value)) return filter.value.length === 0;
  if (typeof filter.value === "number") return !Number.isFinite(filter.value);
  if (typeof filter.value === "string") return filter.value.trim().length === 0;
  return false;
}

function defaultConditionDraft(field: FilterField, value?: FilterValue): DataTableFilter {
  const operator = getFilterOperators(field).find((candidate) => candidate !== "in") ?? "equals";
  if (value !== undefined) return { columnId: field.id, operator, value } as DataTableFilter;
  if (field.type === "number")
    return { columnId: field.id, operator, value: Number.NaN } as DataTableFilter;
  if (field.type === "boolean") return { columnId: field.id, operator: "equals", value: true };
  return { columnId: field.id, operator, value: "" } as DataTableFilter;
}

function displayDraftValue(filter: DataTableFilter) {
  if (Array.isArray(filter.value)) return "";
  if (typeof filter.value === "number" && !Number.isFinite(filter.value)) return "";
  return String(filter.value);
}

function operatorLabel(operator: DataTableFilter["operator"]) {
  if (operator === "greater_than") return "is greater than";
  if (operator === "less_than") return "is less than";
  if (operator === "contains") return "contains";
  return "is";
}

function sameFilter(left: DataTableFilter, right: DataTableFilter) {
  if (left.columnId !== right.columnId || left.operator !== right.operator) return false;
  const leftValue = left.value;
  const rightValue = right.value;
  if (Array.isArray(leftValue) && Array.isArray(rightValue)) {
    return (
      leftValue.length === rightValue.length &&
      leftValue.every((value, index) => Object.is(value, rightValue[index]))
    );
  }
  return Object.is(leftValue, rightValue);
}

function cloneFilter(filter: DataTableFilter): DataTableFilter {
  return {
    ...filter,
    value: Array.isArray(filter.value) ? [...filter.value] : filter.value,
  } as DataTableFilter;
}

function availableOptions(
  field: FilterField,
  optionsByField: FilterToolbarProps["valueOptions"],
): readonly FilterValueOption[] {
  if (field.options) return field.options;
  return optionsByField && Object.hasOwn(optionsByField, field.id)
    ? (optionsByField[field.id] ?? [])
    : [];
}

function useNarrowScreen() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 640px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}
