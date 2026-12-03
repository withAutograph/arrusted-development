import type { ReactNode } from "react";

import {
  CheckCircle,
  Close,
  ExclamationCircle,
  ExclamationTriangle,
  InformationCircle,
  type IconComponent,
} from "../icons";
import { cx, focusRing } from "./utils";

export type InlineBannerTone = "info" | "success" | "warning" | "danger" | "neutral";

export type InlineBannerProps = {
  tone?: InlineBannerTone;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons or links that resolve the banner. Keep to one or two. */
  actions?: ReactNode;
  /** Shows a dismiss control. The host decides whether the banner returns. */
  onDismiss?: () => void;
  dismissLabel?: string;
  /**
   * `polite` announces the banner when it appears. `assertive` interrupts, so
   * reserve it for failures that block the current task.
   */
  live?: "off" | "polite" | "assertive";
  className?: string;
};

const toneClass: Record<InlineBannerTone, { surface: string; icon: string }> = {
  info: {
    surface: "border-[var(--color-status-info)]/30 bg-[var(--color-status-info-bg)]",
    icon: "text-[var(--color-status-info-ink)]",
  },
  success: {
    surface: "border-[var(--color-status-success)]/30 bg-[var(--color-status-success-bg)]",
    icon: "text-[var(--color-status-success-ink)]",
  },
  warning: {
    surface: "border-[var(--color-status-warning)]/30 bg-[var(--color-status-warning-bg)]",
    icon: "text-[var(--color-status-warning-ink)]",
  },
  danger: {
    surface: "border-[var(--color-status-danger)]/30 bg-[var(--color-status-danger-bg)]",
    icon: "text-[var(--color-status-danger-ink)]",
  },
  neutral: {
    surface: "border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)]",
    icon: "text-[var(--color-text-muted)]",
  },
};

const toneIcon: Record<InlineBannerTone, IconComponent> = {
  info: InformationCircle,
  success: CheckCircle,
  warning: ExclamationTriangle,
  danger: ExclamationCircle,
  neutral: InformationCircle,
};

/**
 * A durable page-level message: a warning about stale data, the outcome of a
 * bulk action, or a failure the reader must resolve. Use a toast for a brief
 * confirmation that needs no follow-up.
 */
export function InlineBanner(props: InlineBannerProps) {
  const {
    tone = "info",
    title,
    description,
    actions,
    onDismiss,
    dismissLabel = "Dismiss",
    live = tone === "danger" ? "assertive" : "polite",
    className,
  } = props;
  const Icon = toneIcon[tone];
  const role = live === "assertive" ? "alert" : live === "polite" ? "status" : undefined;

  return (
    <div
      role={role}
      data-inline-banner
      data-tone={tone}
      className={cx(
        "flex min-w-0 items-start gap-[var(--space-3)] rounded-[var(--radius-panel)] border px-[var(--space-4)] py-[var(--space-3)]",
        toneClass[tone].surface,
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        className={cx(
          "mt-[var(--space-px)] size-[var(--size-banner-icon)] shrink-0",
          toneClass[tone].icon,
        )}
      />
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-[var(--space-4)] gap-y-[var(--space-2)]">
        <div className="grid min-w-0 flex-1 basis-[240px] gap-[var(--space-0-5)]">
          <p className="m-0 text-[length:var(--text-body)] font-[var(--font-weight-semibold)] leading-[var(--leading-body)] text-[var(--color-text-primary)]">
            {title}
          </p>
          {description ? (
            <div className="m-0 text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-secondary)]">
              {description}
            </div>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-[var(--space-2)]">{actions}</div>
        ) : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          aria-label={dismissLabel}
          onClick={onDismiss}
          className={cx(
            "-my-[var(--space-1)] -mr-[var(--space-2)] inline-flex size-[var(--size-control-sm)] shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]",
            focusRing,
          )}
        >
          <Close aria-hidden="true" className="size-[var(--size-icon-md)]" />
        </button>
      ) : null}
    </div>
  );
}
