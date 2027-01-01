/*
 * AsOfDatePill — a compact pill control for choosing an "as of" date.
 *
 * Click the pill → popover containing a `Today` quick-pick chip and the
 * standalone `DatePickerCalendar` surface. Selecting a day commits and closes;
 * clicking `Today` commits the current calendar date and closes. ESC and outside
 * click dismiss without committing.
 *
 * No Apply/Cancel buttons, no nested input, no native UA date picker — the
 * commit happens on the click that selected the date. This is a deliberate
 * deviation from the source `as-of-date-pill` (which uses Plan Start / Today /
 * Plan End presets specific to planning context); we keep only `Today`
 * and surface the actual calendar.
 *
 * Period navigation is opt-in. Passing any of `granularity`,
 * `defaultGranularity`, `onGranularityChange`, `stepping` or `presets` adds
 * period labels, period-end presets and keyboard focus inside the popover.
 * The host still owns the date.
 */
import { useCallback, useId, useRef, useState } from "react";

import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from "../../icons";
import { IconButton } from "../Button";
import { DatePickerCalendar } from "../date-picker";
import {
  clampISODateString,
  normalizeBoundDate,
  parseISODate,
  toIsoDateString,
} from "../date-picker/helpers";
import { BodyPortalPopover } from "../Overlays";
import { SegmentedControl } from "../SegmentedControl";
import { cx, type Size } from "../utils";
import { periodLabel, stepPeriod, type PeriodGranularity, type PeriodOptions } from "./periods";

export {
  periodEnd,
  periodLabel,
  stepPeriod,
  type PeriodGranularity,
  type PeriodOptions,
} from "./periods";

const PILL_SIZE_CLASS: Record<Size, string> = {
  xs: "h-[var(--size-control-xs)] gap-[var(--space-1)] px-[var(--space-2)] text-[length:var(--text-control-xs)]",
  sm: "h-[var(--size-control-sm)] gap-[var(--space-1-5)] px-[var(--space-3)] text-[length:var(--text-control-sm)]",
  md: "h-[var(--size-control-md)] gap-[var(--space-2)] px-[var(--space-4)] text-[length:var(--text-control-md)]",
  lg: "h-[var(--size-control-lg)] gap-[var(--space-2)] px-[var(--space-4)] text-[length:var(--text-control-md)]",
};

const ICON_SIZE_CLASS: Record<Size, string> = {
  xs: "h-[var(--size-icon-xs)] w-[var(--size-icon-xs)]",
  sm: "h-[var(--size-icon-sm)] w-[var(--size-icon-sm)]",
  md: "h-[var(--size-icon-sm)] w-[var(--size-icon-sm)]",
  lg: "h-[var(--size-icon-md)] w-[var(--size-icon-md)]",
};

const PRESET_CLASS = cx(
  "inline-flex items-center rounded-[var(--radius-pill)] border border-[var(--color-border-subtle)]",
  "bg-transparent px-[var(--space-3)] py-[var(--space-1)]",
  "text-[length:var(--text-control-xs)] font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]",
  "transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-action-primary)]",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-action-primary)]/40",
  "disabled:pointer-events-none disabled:opacity-50",
);

const GRANULARITY_OPTIONS: ReadonlyArray<{ value: PeriodGranularity; label: string }> = [
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
  { value: "day", label: "Day" },
];

export type AsOfDatePreset = {
  id: string;
  label: string;
  /** Returns the date to choose. A date outside the pill's bounds disables the preset. */
  value: (today: string) => string;
};

export type AsOfDatePillProps = {
  value: string;
  /** Resolve on click so a long-lived page can cross midnight. */
  today?: () => string;
  onValueChange: (value: string) => void;
  /** Inclusive lower bound (YYYY-MM-DD). */
  minDate?: string;
  /** Inclusive upper bound (YYYY-MM-DD). */
  maxDate?: string;
  /** Label preceding the date in the pill. Defaults to "As of". */
  label?: string;
  className?: string;
  size?: Size;
  /** Controlled period for labels and stepping. */
  granularity?: PeriodGranularity;
  /** Starting period when the pill manages its own. Defaults to "day". */
  defaultGranularity?: PeriodGranularity;
  /** Called by the Month / Quarter / Year choice. Choosing a period keeps the date. */
  onGranularityChange?: (granularity: PeriodGranularity) => void;
  /** Adds buttons that move to the previous and next period end. */
  stepping?: boolean;
  /**
   * Lets Next move past `today()`. Defaults to false. Previous can step back
   * through future periods. Use `maxDate` to limit both arrows and the calendar.
   */
  allowFuture?: boolean;
  /** Replaces the quick picks above the calendar. An empty list removes them. */
  presets?: readonly AsOfDatePreset[];
  /** The month the fiscal year ends in, 1 to 12. Defaults to 12. */
  fiscalYearEndMonth?: number;
};

function defaultPresets(options: PeriodOptions): AsOfDatePreset[] {
  return [
    { id: "month", label: "Last month end", value: (day) => stepPeriod(day, "month", -1, options) },
    {
      id: "quarter",
      label: "Last quarter end",
      value: (day) => stepPeriod(day, "quarter", -1, options),
    },
    { id: "year", label: "Last year end", value: (day) => stepPeriod(day, "year", -1, options) },
  ];
}

export function AsOfDatePill(props: AsOfDatePillProps) {
  const {
    value,
    onValueChange,
    minDate,
    maxDate,
    label = "As of",
    className,
    size = "sm",
    defaultGranularity,
    onGranularityChange,
    stepping = false,
    allowFuture = false,
    fiscalYearEndMonth,
  } = props;
  const [open, setOpen] = useState(false);
  const [ownGranularity, setOwnGranularity] = useState(defaultGranularity ?? "day");
  const granularity = props.granularity ?? ownGranularity;
  const canChooseGranularity =
    onGranularityChange !== undefined ||
    (props.granularity === undefined && defaultGranularity !== undefined);
  const hasPeriods =
    props.granularity !== undefined ||
    canChooseGranularity ||
    stepping ||
    props.presets !== undefined;
  const periodOptions: PeriodOptions = { fiscalYearEndMonth };
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const closePopover = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  function commitDate(next: string) {
    onValueChange(next);
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function resolveToday() {
    return props.today?.() ?? toIsoDateString(new Date());
  }

  // Stops at the nearest bound, and returns undefined when there is nowhere to go.
  function stepTarget(direction: -1 | 1) {
    const current = parseISODate(value);
    const next = stepPeriod(value, granularity, direction, periodOptions);
    if (!current || !next) return undefined;
    const from = toIsoDateString(current);
    const min = normalizeBoundDate(minDate);
    const max = normalizeBoundDate(maxDate);
    const today = direction === 1 && !allowFuture ? resolveToday() : undefined;
    const latest = today && (!max || today < max) ? today : max;
    if (min && latest && min > latest) return undefined;
    const target = clampISODateString(next, min, latest);
    return (direction === -1 ? target < from : target > from) ? target : undefined;
  }

  function presetTarget(preset: AsOfDatePreset) {
    const parsed = parseISODate(preset.value(resolveToday()));
    if (!parsed) return undefined;
    const target = toIsoDateString(parsed);
    const inBounds =
      clampISODateString(target, normalizeBoundDate(minDate), normalizeBoundDate(maxDate)) ===
      target;
    return inBounds ? target : undefined;
  }

  function renderStep(direction: -1 | 1) {
    // Not `disabled`: focus stays on the button at the limit, and a click after
    // midnight still resolves the new day.
    return (
      <IconButton
        label={`${direction === -1 ? "Previous" : "Next"} ${granularity}`}
        icon={direction === -1 ? <ChevronLeft /> : <ChevronRight />}
        size={size}
        aria-disabled={stepTarget(direction) === undefined || undefined}
        className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={() => {
          const target = stepTarget(direction);
          if (target) onValueChange(target);
        }}
      />
    );
  }

  const displayValue = periodLabel(value, granularity, periodOptions);
  const presets = props.presets ?? (hasPeriods ? defaultPresets(periodOptions) : []);

  return (
    <div
      className={cx(
        "relative inline-flex",
        stepping && "items-center gap-[var(--space-1)]",
        className,
      )}
    >
      {stepping ? renderStep(-1) : null}
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={hasPeriods && open ? panelId : undefined}
        aria-label={`${label}: ${displayValue}`}
        className={cx(
          "inline-flex items-center whitespace-nowrap rounded-[var(--radius-pill)] border border-[var(--color-border-subtle)]",
          "bg-transparent font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]",
          "transition-colors hover:bg-[var(--color-bg-hover)]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-action-primary)]/40",
          PILL_SIZE_CLASS[size],
        )}
        onClick={() => setOpen((current) => !current)}
      >
        <Calendar className={cx(ICON_SIZE_CLASS[size], "text-[var(--color-action-primary)]")} />
        <span>{label}</span>
        <span className="text-[var(--color-text-primary)]">{displayValue}</span>
        <ChevronDown
          className={cx(
            ICON_SIZE_CLASS[size],
            "text-[var(--color-text-muted)] transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {stepping ? renderStep(1) : null}
      <BodyPortalPopover
        id={hasPeriods ? panelId : undefined}
        focusOnOpen={hasPeriods}
        open={open}
        anchorRef={triggerRef}
        ariaLabel={`${label} date`}
        onClose={closePopover}
      >
        <div
          style={{ width: "var(--size-date-picker-popover)" }}
          className={cx("flex flex-col", hasPeriods && "max-h-[calc(100dvh-18px)] overflow-y-auto")}
        >
          {canChooseGranularity ? (
            <div className="flex shrink-0 justify-center px-[var(--space-3)] pt-[var(--space-3)]">
              <SegmentedControl
                size="sm"
                ariaLabel="Period"
                value={granularity}
                options={GRANULARITY_OPTIONS}
                onValueChange={(next) => {
                  setOwnGranularity(next);
                  onGranularityChange?.(next);
                }}
              />
            </div>
          ) : null}
          {props.presets?.length === 0 ? null : (
            <div className="flex shrink-0 flex-wrap justify-center gap-[var(--space-1)] px-[var(--space-3)] pt-[var(--space-3)] pb-[var(--space-1)]">
              {props.presets ? null : (
                <button
                  type="button"
                  className={PRESET_CLASS}
                  onClick={() => commitDate(clampISODateString(resolveToday(), minDate, maxDate))}
                >
                  Today
                </button>
              )}
              {open
                ? presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={PRESET_CLASS}
                      disabled={presetTarget(preset) === undefined}
                      onClick={() => {
                        const target = presetTarget(preset);
                        if (target) commitDate(target);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))
                : null}
            </div>
          )}
          <div className="shrink-0" style={{ height: "var(--size-as-of-date-calendar)" }}>
            <DatePickerCalendar
              today={open ? props.today?.() : undefined}
              value={value}
              onSelect={(next) => {
                if (!next) return;
                commitDate(next);
              }}
              minDate={minDate}
              maxDate={maxDate}
            />
          </div>
        </div>
      </BodyPortalPopover>
    </div>
  );
}
