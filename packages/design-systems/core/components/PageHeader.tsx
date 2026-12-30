import type { ReactNode } from "react";
import { cx } from "./utils";
import { Typography } from "./Typography";

export function PageHeader(props: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** Stacks the actions under a full-width title on phones. */
  stackOnMobile?: boolean;
  className?: string;
}) {
  const { title, subtitle, actions, stackOnMobile = false, className } = props;
  return (
    <header
      className={cx(
        "flex flex-wrap gap-[var(--space-4)]",
        stackOnMobile ? "flex-col items-stretch sm:flex-row sm:items-end" : "items-end",
        className,
      )}
    >
      <div className="min-w-[min(18rem,100%)] flex-1">
        <Typography as="h1" variant="page-title" className="m-0">
          {title}
        </Typography>
        {subtitle ? (
          <Typography variant="body" tone="secondary" className="mt-[var(--space-1)] mb-0">
            {subtitle}
          </Typography>
        ) : null}
      </div>
      {actions ? (
        <div className="flex max-w-full shrink-0 flex-wrap gap-[var(--space-2)]">{actions}</div>
      ) : null}
    </header>
  );
}
