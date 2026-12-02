import type { ReactNode } from "react";

import { cx } from "./utils";

export type DescriptionListItem = {
  id: string;
  label: ReactNode;
  value: ReactNode;
  /** Short supporting text under the value, such as a source or a date. */
  hint?: ReactNode;
};

export type DescriptionListProps = {
  items: DescriptionListItem[];
  /**
   * `stacked` puts each label above its value and wraps into columns.
   * `inline` puts labels in a left column; use it in narrow side panels.
   */
  layout?: "stacked" | "inline";
  /** Column count for the stacked layout at wide widths. */
  columns?: 1 | 2 | 3;
  /** Text for a value that is null, undefined or an empty string. */
  emptyValue?: string;
  className?: string;
};

const columnClass: Record<1 | 2 | 3, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
};

function isBlank(value: ReactNode) {
  return value === null || value === undefined || value === "";
}

/** Labelled facts about one record. Values keep full contrast; labels recede. */
export function DescriptionList(props: DescriptionListProps) {
  const { items, layout = "stacked", columns = 2, emptyValue = "Not set", className } = props;

  return (
    <dl
      data-description-list={layout}
      className={cx(
        "m-0 grid min-w-0",
        layout === "stacked"
          ? cx("gap-x-[var(--space-6)] gap-y-[var(--space-4)]", columnClass[columns])
          : "grid-cols-[minmax(0,var(--size-detail-label-column))_minmax(0,1fr)] gap-x-[var(--space-4)] gap-y-[var(--space-2-5)]",
        className,
      )}
    >
      {items.map((item) => {
        const blank = isBlank(item.value);
        const value = (
          <dd
            className={cx(
              "m-0 min-w-0 break-words text-[length:var(--text-body)] leading-[var(--leading-body)]",
              blank ? "text-[var(--color-text-muted)]" : "text-[var(--color-text-primary)]",
            )}
          >
            {blank ? emptyValue : item.value}
            {item.hint ? (
              <span className="mt-[var(--space-0-5)] block text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
                {item.hint}
              </span>
            ) : null}
          </dd>
        );
        const label = (
          <dt className="m-0 min-w-0 text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] text-[var(--color-text-secondary)]">
            {item.label}
          </dt>
        );
        return layout === "stacked" ? (
          <div
            key={item.id}
            data-field-id={item.id}
            className="grid min-w-0 content-start gap-[var(--space-1)]"
          >
            {label}
            {value}
          </div>
        ) : (
          <div key={item.id} data-field-id={item.id} className="contents">
            {label}
            {value}
          </div>
        );
      })}
    </dl>
  );
}
