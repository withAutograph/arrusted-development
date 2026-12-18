import { useState, type ReactNode } from "react";

import { Button } from "./Button";
import { Surface } from "./Surface";
import { cx } from "./utils";
import { Check, ChevronLeft, ChevronRight } from "../icons";

export type DecisionCardCheckDetail =
  | string
  | {
      label: string;
      status?: "pass" | "warning";
    };

export type DecisionCardCheckStatus = {
  /** Short status label (e.g. "4 of 4 checks", "1 policy exception"). */
  label: string;
  tone?: "success" | "warning";
  /** Detailed items revealed when expanding the checks panel. */
  details: readonly DecisionCardCheckDetail[];
};

export type DecisionCardFigure = {
  /** Optional uppercase mono eyebrow (e.g. "ANNUAL IMPACT / YR"). */
  eyebrow?: string;
  /** Hero consequence figure (e.g. "+$98,800", "+$14,000"). */
  value: string;
  /** Baseline-aligned or sub-line caption (e.g. "$119.5K fully loaded · 13 of 38 lifted"). */
  caption?: string;
  tone?: "default" | "warning";
};

export type DecisionCardProps = {
  /** Verb-led title/question (e.g. "Publish L6 Engineering comp band"). */
  ask: string;
  /** Optional hero figure anchoring the consequence of the decision. */
  figure?: DecisionCardFigure;
  /** Quiet provenance eyebrow (e.g. "Comp agent · Pave Q4 · HRIS (38) · 12m ago · due Fri"). */
  provenance?: string;
  /** Optional urgency line rendered with a 2px signal/warning left rule. */
  stakes?: string;
  /** Optional queue position stepper (e.g. { current: 1, total: 6, onPrev, onNext }). */
  stepper?: {
    current: number;
    total: number;
    onPrev: () => void;
    onNext: () => void;
  };
  /** The interactive archetype body (instrument panel, A/B cards, checklist, draft, merge diff). */
  children?: ReactNode;
  /** Concise agent reasoning rendered visibly (2-line clamp with "More"). */
  reasoning?: string;
  /** Collapsible checks summary strip (Tastelint-style drill-down). */
  checks?: DecisionCardCheckStatus;
  /** Primary verb-specific CTA (primary action fill, optional trailing shortcut hint). */
  primaryAction?: {
    label: string;
    shortcut?: string;
    disabled?: boolean;
    loading?: boolean;
    onClick: () => void;
  };
  /** Secondary/dismiss action (hairline border secondary button). */
  secondaryAction?: {
    label: string;
    onClick: () => void;
  };
  /** Inline 1-line steering callback rendered directly in the action bar. */
  onSteer?: (instruction: string) => void;
  /** Short agent handle chip shown inside the steer input (e.g. "@comp"). */
  steerAgentTag?: string;
  steerPlaceholder?: string;
  className?: string;
};

/**
 * Equal-height decision surface built on the design system's semantic tokens.
 */
export function DecisionCard(props: DecisionCardProps) {
  const {
    ask,
    figure,
    provenance,
    stakes,
    stepper,
    children,
    reasoning,
    checks,
    primaryAction,
    secondaryAction,
    onSteer,
    steerAgentTag = "@agent",
    steerPlaceholder = "Steer agent...",
    className,
  } = props;

  const [steerText, setSteerText] = useState("");
  const [checksOpen, setChecksOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  return (
    <Surface
      as="section"
      appearance="raised"
      data-decision-card=""
      className={cx(
        "flex h-full min-h-[420px] max-w-[760px] flex-col overflow-hidden rounded-[var(--radius-shell)] bg-[var(--color-bg-surface)]",
        className,
      )}
    >
      <div className="flex flex-1 flex-col px-[var(--space-6)] pt-[var(--space-5)] pb-[var(--space-5)]">
        {/* Eyebrow + Stepper */}
        {provenance || stepper ? (
          <div className="flex items-center justify-between gap-[var(--space-3)] font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] leading-[16px] font-[var(--font-weight-medium)] text-[var(--color-text-muted)]">
            <span className="truncate">{provenance}</span>
            {stepper && stepper.total > 1 ? (
              <div className="-mr-1 flex shrink-0 items-center gap-[var(--space-1)] tabular-nums">
                <span className="mr-1">
                  {stepper.current} / {stepper.total}
                </span>
                <button
                  type="button"
                  aria-label="Previous decision"
                  onClick={stepper.onPrev}
                  className="inline-flex size-6 items-center justify-center rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-surface)] hover:text-[var(--color-text-primary)]"
                >
                  <ChevronLeft className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Next decision"
                  onClick={stepper.onNext}
                  className="inline-flex size-6 items-center justify-center rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-surface)] hover:text-[var(--color-text-primary)]"
                >
                  <ChevronRight className="size-3.5" />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Ask */}
        <h2
          className={cx(
            "m-0 text-[24px] leading-[29px] font-[var(--font-weight-semibold)] tracking-[-0.02em] text-[var(--color-text-primary)]",
            (provenance || stepper) && "mt-[var(--space-2-5)]",
          )}
        >
          {ask}
        </h2>

        {/* Stakes: 2px signal/warning left rule */}
        {stakes ? (
          <p className="mt-[var(--space-2-5)] mb-0 border-l-2 border-[var(--color-signal)] pl-[var(--space-3)] text-[length:var(--text-control-sm)] leading-[19px] text-[var(--color-text-primary)]">
            {stakes}
          </p>
        ) : null}

        {/* Concise agent reasoning right under the ask (2-line clamp with More) */}
        {reasoning ? (
          <div className="mt-[var(--space-2-5)] text-[length:var(--text-control-sm)] leading-[20px] text-[var(--color-text-secondary)]">
            <p className={cx("m-0", !expanded && "line-clamp-2")}>{reasoning}</p>
            {reasoning.length > 140 ? (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="mt-[var(--space-1)] border-0 bg-transparent p-0 text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-link)] hover:text-[var(--color-link-hover)] hover:underline"
              >
                {expanded ? "Less" : "More"}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Standalone hero figure (used when archetype doesn't render its own instrument panel) */}
        {figure ? (
          <div className="mt-[var(--space-4)]">
            {figure.eyebrow ? (
              <div className="font-[family-name:var(--font-ui-mono)] text-[10.5px] leading-none font-[var(--font-weight-medium)] tracking-[0.08em] uppercase text-[var(--color-text-muted)]">
                {figure.eyebrow}
              </div>
            ) : null}
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-[var(--space-2-5)] gap-y-[var(--space-1)]">
              <span
                className={cx(
                  "text-[36px] leading-[40px] font-[var(--font-weight-medium)] tracking-[-0.03em]",
                  figure.tone === "warning"
                    ? "text-[var(--color-status-warning-ink)]"
                    : "text-[var(--color-text-primary)]",
                )}
              >
                {figure.value}
              </span>
              {figure.caption ? (
                <span className="text-[length:var(--text-control-sm)] leading-[20px] text-[var(--color-text-muted)]">
                  {figure.caption}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Interactive archetype body */}
        {children ? <div className="mt-[var(--space-4)]">{children}</div> : null}

        {/* Collapsible structured checks strip */}
        {checks ? (
          <div className="mt-[var(--space-4)] overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]">
            <button
              type="button"
              aria-expanded={checksOpen}
              onClick={() => setChecksOpen((v) => !v)}
              className="flex w-full items-center gap-[var(--space-2-5)] border-0 bg-transparent px-[var(--space-3)] py-[var(--space-2-5)] text-left transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-hover)]"
            >
              <ChevronRight
                aria-hidden="true"
                className={cx(
                  "size-3.5 shrink-0 text-[var(--color-text-muted)] transition-transform duration-[var(--duration-fast)]",
                  checksOpen && "rotate-90",
                )}
              />
              <span className="text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                {checks.label}
              </span>
              <span className="flex items-center gap-[3px]" aria-hidden="true">
                {checks.details.map((entry, i) => {
                  const label = typeof entry === "string" ? entry : entry.label;
                  const status =
                    typeof entry === "string"
                      ? checks.tone === "warning" && i === 0
                        ? "warning"
                        : "pass"
                      : (entry.status ?? "pass");
                  return (
                    <span
                      key={`${i}-${label}`}
                      className={cx(
                        "size-[7px] rounded-[2px]",
                        status === "warning"
                          ? "bg-[var(--color-status-warning)]"
                          : "bg-[var(--color-action-primary)]",
                      )}
                    />
                  );
                })}
              </span>
              <span className="ml-auto font-[family-name:var(--font-ui-mono)] text-[length:var(--text-micro)] text-[var(--color-text-muted)]">
                {checksOpen ? "Hide" : "Details"}
              </span>
            </button>
            {checksOpen ? (
              <div className="divide-y divide-[var(--color-border-subtle)] border-t border-[var(--color-border-subtle)]">
                {checks.details.map((entry, i) => {
                  const label = typeof entry === "string" ? entry : entry.label;
                  const status =
                    typeof entry === "string"
                      ? checks.tone === "warning" && i === 0
                        ? "warning"
                        : "pass"
                      : (entry.status ?? "pass");
                  const isWarn = status === "warning";
                  return (
                    <div
                      key={`${i}-${label}`}
                      className="flex items-start gap-[var(--space-2-5)] px-[var(--space-3)] py-[var(--space-2-5)] text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)]"
                    >
                      <span
                        aria-hidden="true"
                        className={cx(
                          "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[var(--color-text-inverse)]",
                          isWarn
                            ? "bg-[var(--color-status-warning)]"
                            : "bg-[var(--color-action-primary)]",
                        )}
                      >
                        {isWarn ? (
                          <span className="font-[family-name:var(--font-ui-mono)] text-[10px] leading-none font-bold">
                            !
                          </span>
                        ) : (
                          <Check className="size-2.5" />
                        )}
                      </span>
                      <span className="sr-only">{isWarn ? "Warning: " : "Passed: "}</span>
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Pinned footer bar: always-ready inline @agent steer input + actions */}
      {primaryAction || secondaryAction || onSteer ? (
        <footer className="mt-auto flex items-center justify-between gap-[var(--space-2-5)] border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-[var(--space-6)] py-[var(--space-3)]">
          {onSteer ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!steerText.trim()) return;
                onSteer(steerText.trim());
                setSteerText("");
              }}
              className="flex h-[34px] min-w-0 flex-1 items-center gap-[var(--space-2)] rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-2 transition-[border-color,box-shadow] duration-[var(--duration-fast)] focus-within:border-[var(--color-action-primary)] focus-within:ring-2 focus-within:ring-[var(--color-action-primary)]/15"
            >
              <span className="shrink-0 rounded-[4px] border border-[var(--color-action-primary)]/20 bg-[var(--color-bg-selected)] px-1.5 py-0.5 font-[family-name:var(--font-ui-mono)] text-[11px] leading-none font-[var(--font-weight-semibold)] text-[var(--color-action-primary)]">
                {steerAgentTag}
              </span>
              <input
                type="text"
                aria-label={`Steer ${steerAgentTag}`}
                value={steerText}
                onChange={(e) => setSteerText(e.target.value)}
                placeholder={steerPlaceholder}
                className="min-w-0 flex-1 border-0 bg-transparent text-[length:var(--text-control-sm)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none"
              />
              {steerText.trim() ? (
                <Button type="submit" size="xs" intent="primary">
                  Send
                </Button>
              ) : null}
            </form>
          ) : (
            <div className="flex-1" />
          )}

          <div className="flex shrink-0 items-center gap-[var(--space-2)]">
            {secondaryAction ? (
              <Button size="sm" intent="secondary" onClick={secondaryAction.onClick}>
                {secondaryAction.label}
              </Button>
            ) : null}
            {primaryAction ? (
              <Button
                size="sm"
                intent="primary"
                disabled={primaryAction.disabled}
                loading={primaryAction.loading}
                onClick={primaryAction.onClick}
                className="px-3.5"
                trailing={
                  primaryAction.shortcut ? (
                    <kbd className="rounded-[4px] border border-white/20 bg-white/10 px-1 py-0.5 font-[family-name:var(--font-ui-mono)] text-[10.5px] leading-none font-[var(--font-weight-medium)] text-[var(--color-text-inverse)]/85">
                      {primaryAction.shortcut}
                    </kbd>
                  ) : undefined
                }
              >
                {primaryAction.label}
              </Button>
            ) : null}
          </div>
        </footer>
      ) : null}
    </Surface>
  );
}
