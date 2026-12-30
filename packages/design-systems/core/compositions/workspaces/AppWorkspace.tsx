import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ChevronDown, Refresh } from "../../icons";

import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { PageHeader } from "../../components/PageHeader";
import { Sheet } from "../../components/sheet";
import { Skeleton, SkeletonText } from "../../components/Skeleton";
import { Surface } from "../../components/Surface";
import { cx } from "../../components/utils";

export type AppWorkspaceNavigationItem = {
  id: string;
  label: ReactNode;
  href: string;
  current?: boolean;
};

export type AppWorkspaceLinkProps = {
  href: string;
  className: string;
  children: ReactNode;
  "aria-current"?: "page" | undefined;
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
  renderLink?: (props: AppWorkspaceLinkProps) => ReactNode;
  navigationStart?: ReactNode;
  navigationEnd?: ReactNode;
  /**
   * App-wide scope, such as the as-of date and the owners in view. It sits
   * between the navigation and `navigationEnd`. Below the `lg` breakpoint it
   * collapses to a button that opens the controls in a sheet, which mounts
   * them again, so keep their values in the app.
   */
  context?: ReactNode;
  /** The button text on small screens, such as "2 owners · Q3 2025". Defaults to `contextLabel`. */
  contextSummary?: ReactNode;
  /** Names the context controls and titles their sheet. Defaults to "View settings". */
  contextLabel?: string;
  /** Draws a line between the navigation and the context. */
  contextDivider?: boolean;
  resourceState?: AppWorkspaceResourceState;
  children?: ReactNode;
  className?: string;
  contentClassName?: string;
};

/**
 * The root element sets `--app-workspace-header-height` to the measured height
 * of the navigation header, or `0px` without one. Use it to place sticky
 * toolbars and other content below the header.
 */
export function AppWorkspace(props: AppWorkspaceProps) {
  const {
    title,
    description,
    eyebrow,
    actions,
    navigation,
    navigationLabel = "Workspace navigation",
    renderLink,
    navigationStart,
    navigationEnd,
    context,
    contextSummary,
    contextLabel = "View settings",
    contextDivider = false,
    resourceState = { status: "ready" },
    children,
    className,
    contentClassName,
  } = props;

  const rootRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const hasContext = context != null;
  const hasHeader = Boolean(
    navigation?.length || navigationStart != null || navigationEnd != null || hasContext,
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const header = headerRef.current;
    const measure = () => {
      const height = header?.getBoundingClientRect().height ?? 0;
      root.style.setProperty("--app-workspace-header-height", `${height}px`);
    };
    measure();
    if (!header || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [hasHeader]);

  return (
    <main
      ref={rootRef}
      className={cx(
        "min-w-0 bg-[var(--color-bg-page)] text-[var(--color-text-primary)]",
        className,
      )}
    >
      {hasHeader ? (
        <nav
          ref={headerRef}
          aria-label={navigationLabel}
          className="border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]"
        >
          <div
            className={cx(
              "mx-auto flex w-full max-w-[1440px] items-center gap-[var(--space-3)] px-[var(--space-4)] sm:px-[var(--space-6)] lg:px-[var(--space-8)]",
              // Wrapping keeps the links readable when the context needs the room.
              hasContext && "flex-wrap gap-y-0",
            )}
          >
            {navigationStart != null ? <div className="shrink-0">{navigationStart}</div> : null}
            {navigation?.length ? (
              <ul
                className={cx(
                  "m-0 flex flex-1 list-none gap-[var(--space-1)] overflow-x-auto p-0",
                  hasContext ? "min-w-[min(12rem,100%)]" : "min-w-0",
                )}
              >
                {navigation.map((item) => {
                  const linkProps: AppWorkspaceLinkProps = {
                    href: item.href,
                    "aria-current": item.current ? "page" : undefined,
                    className: cx(
                      "block border-b-2 px-[var(--space-3)] py-[var(--space-3)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] no-underline",
                      item.current
                        ? "border-[var(--color-action-primary)] text-[var(--color-text-primary)]"
                        : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]",
                    ),
                    children: item.label,
                  };
                  return (
                    <li key={item.id}>
                      {renderLink ? renderLink(linkProps) : <a {...linkProps} />}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {hasContext ? (
              <AppWorkspaceContext
                label={contextLabel}
                summary={contextSummary}
                divider={contextDivider}
              >
                {context}
              </AppWorkspaceContext>
            ) : null}
            {navigationEnd != null ? <div className="ms-auto shrink-0">{navigationEnd}</div> : null}
          </div>
        </nav>
      ) : null}

      <div className="mx-auto grid w-full max-w-[1440px] gap-[var(--space-6)] px-[var(--space-4)] py-[var(--space-6)] sm:px-[var(--space-6)] lg:px-[var(--space-8)]">
        <div className="grid gap-[var(--space-2)]">
          {eyebrow ? (
            <div className="text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
              {eyebrow}
            </div>
          ) : null}
          <PageHeader title={title} subtitle={description} actions={actions} stackOnMobile />
        </div>
        <div className={cx("min-w-0", contentClassName)}>
          <AppWorkspaceContent state={resourceState}>{children}</AppWorkspaceContent>
        </div>
      </div>
    </main>
  );
}

function AppWorkspaceContext(props: {
  label: string;
  summary: ReactNode;
  divider: boolean;
  children: ReactNode;
}) {
  const { label, summary, divider, children } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <div
        role="group"
        aria-label={label}
        className={cx(
          "hidden max-w-full flex-wrap items-center gap-[var(--space-2)] py-[var(--space-2)] lg:flex",
          divider && "border-s border-[var(--color-border-subtle)] ps-[var(--space-3)]",
        )}
      >
        {/* The sheet holds the only copy while it is open, so ids stay unique. */}
        {open ? null : children}
      </div>
      <div className="min-w-0 max-w-full py-[var(--space-2)] lg:hidden">
        <Button
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={open}
          className="max-w-full [&>span]:truncate"
          trailing={<ChevronDown aria-hidden="true" />}
          onClick={() => setOpen(true)}
        >
          {summary != null ? (
            <>
              <span className="sr-only">{label}:</span> {summary}
            </>
          ) : (
            label
          )}
        </Button>
      </div>
      <Sheet open={open} title={label} backdrop onClose={() => setOpen(false)}>
        <div className="flex flex-col items-start gap-[var(--space-4)]">{children}</div>
      </Sheet>
    </>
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
