import type { ReactNode } from "react";

import { Refresh } from "../../icons";

import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { PageHeader } from "../../components/PageHeader";
import { Skeleton, SkeletonText } from "../../components/Skeleton";
import { Surface } from "../../components/Surface";
import { cx } from "../../components/utils";

export type AppWorkspaceNavigationItem = {
  id: string;
  label: ReactNode;
  href: string;
  current?: boolean;
};

export type AppWorkspaceResourceState =
  | { status: "ready" }
  | { status: "loading"; title?: ReactNode; description?: ReactNode }
  | { status: "empty"; title: ReactNode; description?: ReactNode; action?: ReactNode }
  | {
      status: "error";
      title?: ReactNode;
      description?: ReactNode;
      retryLabel?: ReactNode;
      onRetry?: () => void;
    };

export type AppWorkspaceProps = {
  title: ReactNode;
  description?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  navigation?: readonly AppWorkspaceNavigationItem[];
  navigationLabel?: string;
  resourceState?: AppWorkspaceResourceState;
  children?: ReactNode;
  className?: string;
  contentClassName?: string;
};

export function AppWorkspace(props: AppWorkspaceProps) {
  const {
    title,
    description,
    eyebrow,
    actions,
    navigation,
    navigationLabel = "Workspace navigation",
    resourceState = { status: "ready" },
    children,
    className,
    contentClassName,
  } = props;

  return (
    <main
      className={cx(
        "min-w-0 bg-[var(--color-bg-page)] text-[var(--color-text-primary)]",
        className,
      )}
    >
      {navigation?.length ? (
        <nav
          aria-label={navigationLabel}
          className="border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]"
        >
          <ul className="mx-auto my-0 flex w-full max-w-[1440px] list-none gap-[var(--space-1)] overflow-x-auto px-[var(--space-4)] py-0 sm:px-[var(--space-6)] lg:px-[var(--space-8)]">
            {navigation.map((item) => (
              <li key={item.id}>
                <a
                  href={item.href}
                  aria-current={item.current ? "page" : undefined}
                  className={cx(
                    "block border-b-2 px-[var(--space-3)] py-[var(--space-3)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] no-underline",
                    item.current
                      ? "border-[var(--color-action-primary)] text-[var(--color-text-primary)]"
                      : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]",
                  )}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      <div className="mx-auto grid w-full max-w-[1440px] gap-[var(--space-6)] px-[var(--space-4)] py-[var(--space-6)] sm:px-[var(--space-6)] lg:px-[var(--space-8)]">
        <div className="grid gap-[var(--space-2)]">
          {eyebrow ? (
            <div className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
              {eyebrow}
            </div>
          ) : null}
          <PageHeader
            title={title}
            subtitle={description}
            actions={actions}
            className="flex-col items-stretch sm:flex-row sm:items-end"
          />
        </div>
        <div className={cx("min-w-0", contentClassName)}>
          <AppWorkspaceContent state={resourceState}>{children}</AppWorkspaceContent>
        </div>
      </div>
    </main>
  );
}

function AppWorkspaceContent(props: { state: AppWorkspaceResourceState; children: ReactNode }) {
  const { state, children } = props;
  if (state.status === "ready") return children;

  if (state.status === "loading") {
    return (
      <Surface
        as="section"
        appearance="outlined"
        aria-busy="true"
        aria-live="polite"
        className="grid min-h-[240px] content-start gap-[var(--space-5)] p-[var(--space-6)]"
      >
        <div className="grid gap-[var(--space-1)]">
          <h2 className="m-0 text-[length:var(--text-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)]">
            {state.title ?? "Loading workspace"}
          </h2>
          <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
            {state.description ?? "The latest information will appear here."}
          </p>
        </div>
        <div className="grid gap-[var(--space-4)] sm:grid-cols-3">
          <Skeleton shape="block" height="72px" />
          <Skeleton shape="block" height="72px" />
          <Skeleton shape="block" height="72px" />
        </div>
        <SkeletonText lines={4} />
      </Surface>
    );
  }

  if (state.status === "error") {
    return (
      <EmptyState
        role="alert"
        tone="danger"
        title={state.title ?? "Workspace unavailable"}
        description={state.description}
        actions={
          state.onRetry ? (
            <Button size="sm" intent="secondary" leading={<Refresh />} onClick={state.onRetry}>
              {state.retryLabel ?? "Try again"}
            </Button>
          ) : null
        }
      />
    );
  }

  return <EmptyState title={state.title} description={state.description} actions={state.action} />;
}
