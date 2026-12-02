import type { ReactNode } from "react";

import { ExclamationCircle, Inbox, type IconComponent } from "../icons";
import { cx } from "./utils";

export type EmptyStateTone = "neutral" | "danger";

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  /** A glyph from the design-system icon barrel. Defaults by tone. */
  icon?: IconComponent;
  actions?: ReactNode;
  tone?: EmptyStateTone;
  /** `panel` draws its own surface. `plain` sits inside a card or table. */
  appearance?: "panel" | "plain";
  /** Heading level for the title, so the state fits the page outline. */
  headingLevel?: 2 | 3 | 4;
  /** Set `alert` when the state replaces content that failed to load. */
  role?: "alert" | "status";
  className?: string;
};

/**
 * A region with nothing to show yet, or a region that failed to load. Say what
 * would appear here and give the one action that fills it.
 */
export function EmptyState(props: EmptyStateProps) {
  const {
    title,
    description,
    icon,
    actions,
    tone = "neutral",
    appearance = "panel",
    headingLevel = 2,
    role,
    className,
  } = props;
  const Icon = icon ?? (tone === "danger" ? ExclamationCircle : Inbox);
  const Heading = `h${headingLevel}` as const;

  return (
    <section
      role={role}
      data-empty-state
      data-tone={tone}
      className={cx(
        "grid min-w-0 place-content-center justify-items-center gap-[var(--space-3)] px-[var(--space-6)] py-[var(--space-8)] text-center",
        appearance === "panel" &&
          "min-h-[240px] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "grid size-[var(--size-empty-state-icon)] place-items-center rounded-[var(--radius-pill)]",
          tone === "danger"
            ? "bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-ink)]"
            : "bg-[var(--color-bg-muted)] text-[var(--color-text-muted)]",
        )}
      >
        <Icon className="size-[var(--size-icon-lg)]" />
      </span>
      <div className="grid max-w-[var(--size-empty-state-text)] gap-[var(--space-1)]">
        <Heading className="m-0 text-[length:var(--text-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]">
          {title}
        </Heading>
        {description ? (
          <p className="m-0 text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-muted)]">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="mt-[var(--space-1)] flex flex-wrap justify-center gap-[var(--space-2)]">
          {actions}
        </div>
      ) : null}
    </section>
  );
}
