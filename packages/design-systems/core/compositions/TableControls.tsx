"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/Button";
import { Checkbox, TextField } from "../components/FormControls";
import { BodyPortalPopover } from "../components/Overlays";
import { ChevronDown, Search, TableCells } from "../icons";
import { FilterToolbar, type FilterToolbarProps } from "./filters/FilterToolbar";

export type TableControlColumn = {
  id: string;
  label: string;
  description?: string;
};

export type ColumnVisibilityControlProps = {
  columns: readonly TableControlColumn[];
  visibleColumnIds: readonly string[];
  onVisibleColumnIdsChange: (columnIds: string[]) => void;
  requiredColumnIds?: readonly string[];
};

export function ColumnVisibilityControl(props: ColumnVisibilityControlProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const searchId = useId();
  const visibleIds = new Set(props.visibleColumnIds);
  const requiredIds = new Set(props.requiredColumnIds);
  const shown = props.columns.filter((column) =>
    `${column.label} ${column.description ?? ""}`
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase()),
  );
  const visibleCount = props.columns.filter((column) => visibleIds.has(column.id)).length;

  useEffect(() => {
    if (!open) return;
    const timeout = window.setTimeout(() => document.getElementById(searchId)?.focus(), 0);
    return () => window.clearTimeout(timeout);
  }, [open, searchId]);

  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      window.setTimeout(() => triggerRef.current?.querySelector("button")?.focus(), 0);
    };
    document.addEventListener("keydown", handleEscape, true);
    return () => document.removeEventListener("keydown", handleEscape, true);
  }, [open]);

  const toggleColumn = (id: string, checked: boolean) => {
    if (requiredIds.has(id) && !checked) return;
    if (!checked && visibleCount <= 1) return;
    const next = checked
      ? [...props.visibleColumnIds, id]
      : props.visibleColumnIds.filter((columnId) => columnId !== id);
    props.onVisibleColumnIdsChange(next);
  };

  return (
    <>
      <span ref={triggerRef} className="inline-flex">
        <Button
          size="sm"
          leading={<TableCells aria-hidden="true" className="size-[var(--size-icon-sm)]" />}
          trailing={<ChevronDown aria-hidden="true" className="size-[var(--size-icon-xs)]" />}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setSearch("");
            setOpen((current) => !current);
          }}
        >
          Columns{" "}
          <span className="text-[var(--color-text-muted)]">
            {visibleCount}/{props.columns.length}
          </span>
        </Button>
      </span>
      <BodyPortalPopover
        anchorRef={triggerRef}
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel="Columns"
        align="end"
      >
        <div className="grid w-[min(20rem,calc(100vw-1rem))] gap-[var(--space-3)] p-[var(--space-3)]">
          <div className="flex items-start justify-between gap-[var(--space-2)]">
            <div>
              <h2 className="m-0 text-[length:var(--text-section-title)] font-[var(--font-weight-semibold)]">
                Columns
              </h2>
              <p className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                {visibleCount} of {props.columns.length} visible
              </p>
            </div>
            <Button
              size="xs"
              intent="ghost"
              disabled={visibleCount === props.columns.length}
              onClick={() =>
                props.onVisibleColumnIdsChange(props.columns.map((column) => column.id))
              }
            >
              Show all columns
            </Button>
          </div>
          <TextField
            id={searchId}
            size="sm"
            type="search"
            aria-label="Search columns"
            placeholder="Search columns"
            trailing={
              <Search
                aria-hidden="true"
                className="size-[var(--size-icon-sm)] text-[var(--color-text-muted)]"
              />
            }
            value={search}
            onValueChange={setSearch}
          />
          <div
            className="grid max-h-64 gap-[var(--space-1)] overflow-y-auto"
            aria-label="Available columns"
          >
            {shown.length ? (
              shown.map((column) => {
                const checked = visibleIds.has(column.id);
                const locked = checked && (requiredIds.has(column.id) || visibleCount <= 1);
                return (
                  <div
                    key={column.id}
                    className="rounded-[var(--radius-control)] px-[var(--space-2)] py-[var(--space-1-5)] hover:bg-[var(--color-bg-hover)]"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={locked}
                      label={column.label}
                      className="w-full"
                      onCheckedChange={(next) => toggleColumn(column.id, next)}
                    />
                    {column.description ? (
                      <p className="mb-0 ml-[var(--space-6)] mt-[var(--space-0-5)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                        {column.description}
                      </p>
                    ) : null}
                  </div>
                );
              })
            ) : (
              <p className="m-0 py-[var(--space-3)] text-center text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                No columns match your search.
              </p>
            )}
          </div>
          <p className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            Keep at least one column visible.
          </p>
        </div>
      </BodyPortalPopover>
    </>
  );
}

export type TableControlsProps = FilterToolbarProps &
  ColumnVisibilityControlProps & {
    ariaLabel: string;
    search?: { value: string; onChange: (value: string) => void; placeholder?: string };
    viewSlot?: ReactNode;
    actionSlot?: ReactNode;
  };

export function TableControls(props: TableControlsProps) {
  return (
    <div
      role="group"
      aria-label={props.ariaLabel}
      className="flex min-w-0 flex-wrap items-center justify-between gap-[var(--space-2)]"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
        {props.viewSlot}
        {props.search ? (
          <div className="w-[min(16rem,100%)] max-w-full">
            <TextField
              size="sm"
              type="search"
              aria-label="Search table"
              placeholder={props.search.placeholder ?? "Search records"}
              value={props.search.value}
              onValueChange={props.search.onChange}
            />
          </div>
        ) : null}
        <FilterToolbar
          fields={props.fields}
          filters={props.filters}
          onFiltersChange={props.onFiltersChange}
          filterMatch={props.filterMatch}
          onFilterMatchChange={props.onFilterMatchChange}
          valueOptions={props.valueOptions}
          valueFormatters={props.valueFormatters}
        />
      </div>
      <div className="flex items-center gap-[var(--space-2)]">
        {props.actionSlot}
        <ColumnVisibilityControl
          columns={props.columns}
          visibleColumnIds={props.visibleColumnIds}
          onVisibleColumnIdsChange={props.onVisibleColumnIdsChange}
          requiredColumnIds={props.requiredColumnIds}
        />
      </div>
    </div>
  );
}
