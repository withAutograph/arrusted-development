import { useId, type ReactNode } from "react";

import { cx } from "./utils";

export type ProgressTone = "brand" | "info" | "success" | "warning" | "danger" | "neutral";

export type ProgressBarProps = {
  /** The visible label. It is also the accessible name. */
  label: ReactNode;
  /** Omit for an indeterminate task with no known end. */
  value?: number;
  max?: number;
  tone?: ProgressTone;
  size?: "sm" | "md";
  /**
   * `progress` is a task moving toward done, such as an import.
   * `meter` is a measure inside a known range, such as capacity used.
   */
  kind?: "progress" | "meter";
  /** The text at the end of the label row. Defaults to the percentage. */
  valueLabel?: ReactNode;
  hint?: ReactNode;
  className?: string;
};

const fillClass: Record<ProgressTone, string> = {
  brand: "bg-[var(--color-action-primary)]",
  info: "bg-[var(--color-status-info)]",
  success: "bg-[var(--color-status-success)]",
  warning: "bg-[var(--color-status-warning)]",
  danger: "bg-[var(--color-status-danger)]",
  neutral: "bg-[var(--color-text-muted)]",
};

function clampPercent(value: number, max: number) {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}

export function ProgressBar(props: ProgressBarProps) {
  const {
    label,
    value,
    max = 100,
    tone = "brand",
    size = "md",
    kind = "progress",
    valueLabel,
    hint,
    className,
  } = props;
  const labelId = useId();
  const determinate = typeof value === "number";
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
  const safeValue =
    determinate && Number.isFinite(value) ? Math.min(safeMax, Math.max(0, value)) : 0;
  const percent = determinate ? clampPercent(value, max) : 0;
  const labelText = determinate ? (valueLabel ?? `${Math.round(percent)}%`) : valueLabel;

  return (
    <div
      data-progress={kind}
      data-tone={tone}
      className={cx("grid min-w-0 gap-[var(--space-1-5)]", className)}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-[var(--space-3)] text-[length:var(--text-caption)] leading-[var(--leading-caption)]">
        <span
          id={labelId}
          className="min-w-0 truncate font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]"
        >
          {label}
        </span>
        {labelText ? (
          <span className="shrink-0 tabular-nums text-[var(--color-text-muted)]">{labelText}</span>
        ) : null}
      </div>
      <div
        role={kind === "meter" ? "meter" : "progressbar"}
        aria-label={typeof label === "string" ? label : undefined}
        aria-labelledby={typeof label === "string" ? undefined : labelId}
        aria-valuemin={determinate ? 0 : undefined}
        aria-valuemax={determinate ? safeMax : undefined}
        aria-valuenow={determinate ? safeValue : undefined}
        aria-valuetext={determinate && typeof valueLabel === "string" ? valueLabel : undefined}
        className={cx(
          "relative w-full overflow-hidden rounded-[var(--radius-pill)] bg-[var(--color-bg-muted)]",
          size === "sm" ? "h-[var(--size-progress-track-sm)]" : "h-[var(--size-progress-track)]",
        )}
      >
        <div
          data-progress-fill
          className={cx(
            "h-full rounded-[var(--radius-pill)]",
            fillClass[tone],
            determinate
              ? "transition-[width] duration-[var(--duration-medium)] ease-[var(--ease-standard)]"
              : "ds-progress-indeterminate",
          )}
          style={determinate ? { width: `${percent}%` } : undefined}
        />
      </div>
      {hint ? (
        <p className="m-0 text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
