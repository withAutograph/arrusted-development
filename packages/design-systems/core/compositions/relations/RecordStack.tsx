// RecordStack: stacked record panels, root first, the open record last.
//
// Non-obvious behaviors:
//   - The stack does not own the path. It renders `panels` and asks the host
//     to cut the path with `onReturn(index)`. The navigator stores the path,
//     and a host can keep it in the URL.
//   - Layout follows the stack's own width through container queries, so a
//     stack inside a narrow column behaves like a stack on a phone:
//       wide    the parent panel stays open beside the top panel; older
//               panels become spines.
//       medium  every earlier panel is a spine.
//       narrow  only the top panel shows. Pass breadcrumbs in `header`.
//   - Focus follows the path. A new top panel moves focus to its heading. A
//     shorter path moves focus back to the control that opened the closed
//     panel: the element with `data-record-link=<closed panel id>` inside the
//     new top panel. Without one, focus goes to the top panel heading.
//   - Escape anywhere inside the stack closes the top panel. A child that
//     handles Escape itself should stop propagation.
//   - A new panel slides in over `--duration-medium`. The slide runs only
//     under `prefers-reduced-motion: no-preference`.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cx, focusRing } from "../../components/utils";
import { Close } from "../../icons";

export type RecordStackPanel = {
  /** The record id. Unique inside the stack. */
  id: string;
  title: string;
  /** The kind of record, such as "Level". */
  type?: string;
  subtitle?: string;
  /** Trusted controls for the panel header, such as an edit button. */
  actions?: ReactNode;
  children: ReactNode;
};

export type RecordStackProps = {
  panels: RecordStackPanel[];
  /** Asks the host to make `panels[index]` the top panel. */
  onReturn: (index: number) => void;
  /** Content above the panels. Pass `RecordBreadcrumbs` here. */
  header?: ReactNode;
  ariaLabel?: string;
  className?: string;
};

type Announcement = { text: string; serial: number };

export function RecordStack(props: RecordStackProps) {
  const { panels, onReturn, header, ariaLabel = "Related records", className } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const previousIds = useRef<string[] | null>(null);
  const [announcement, setAnnouncement] = useState<Announcement>({ text: "", serial: 0 });
  const baseId = useId();
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const idsKey = panels.map((panel) => panel.id).join("\u0000");
  const topIndex = panels.length - 1;

  useEffect(() => {
    const current = panelsRef.current;
    const ids = current.map((panel) => panel.id);
    const top = current[current.length - 1];
    const previous = previousIds.current;
    previousIds.current = ids;
    if (previous === null || !top || !rootRef.current) return;
    if (previous.join("\u0000") === idsKey) return;

    const topPanel = rootRef.current.querySelector<HTMLElement>("[data-record-stack-top]");
    const heading = topPanel?.querySelector<HTMLElement>("[data-record-stack-heading]");
    const returned =
      ids.length < previous.length && ids.every((id, index) => previous[index] === id);
    if (returned) {
      const closedId = previous[ids.length];
      const opener = Array.from(
        topPanel?.querySelectorAll<HTMLElement>("[data-record-link]") ?? [],
      ).find((element) => element.getAttribute("data-record-link") === closedId);
      (opener ?? heading)?.focus();
    } else {
      heading?.focus();
    }
    setAnnouncement((last) => ({
      text: `${returned ? "Returned to" : "Opened"} ${top.title}`,
      serial: last.serial + 1,
    }));
  }, [idsKey]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || event.defaultPrevented || panels.length < 2) return;
    event.preventDefault();
    onReturn(panels.length - 2);
  }

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={ariaLabel}
      data-record-stack
      onKeyDown={onKeyDown}
      className={cx(
        "@container flex min-h-0 min-w-0 flex-col rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)]",
        className,
      )}
    >
      {header ? (
        // The header does not clip, so a breadcrumb menu can open over the panels.
        <div className="relative z-[1] shrink-0 rounded-t-[var(--radius-panel)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-4)] py-[var(--space-2)]">
          {header}
        </div>
      ) : null}
      <div
        className={cx(
          "flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-b-[var(--radius-panel)]",
          !header && "rounded-t-[var(--radius-panel)]",
        )}
      >
        {panels.map((panel, index) => {
          const key = `${index}:${panel.id}`;
          const headingId = `${baseId}-panel-${index}`;
          if (index === topIndex) {
            return (
              <StackPanel
                key={key}
                panel={panel}
                headingId={headingId}
                top
                animate={index > 0}
                onClose={index > 0 ? () => onReturn(index - 1) : undefined}
              />
            );
          }
          const isParent = index === topIndex - 1;
          return (
            <StackEarlier
              key={key}
              panel={panel}
              headingId={headingId}
              isParent={isParent}
              onReturn={() => onReturn(index)}
            />
          );
        })}
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        <span key={announcement.serial}>{announcement.text}</span>
      </p>
    </div>
  );
}

/*
 * An earlier panel is a spine at medium width. The parent of the top panel
 * also renders in full at wide width, so the user can pick a sibling without
 * stepping back first.
 */
function StackEarlier(props: {
  panel: RecordStackPanel;
  headingId: string;
  isParent: boolean;
  onReturn: () => void;
}) {
  const { panel, headingId, isParent, onReturn } = props;
  return (
    <>
      <Spine
        panel={panel}
        onReturn={onReturn}
        className={isParent ? "hidden @2xl:flex @4xl:hidden" : "hidden @2xl:flex"}
      />
      {isParent ? (
        <StackPanel
          panel={panel}
          headingId={headingId}
          top={false}
          animate={false}
          className="hidden w-[var(--size-record-stack-panel)] shrink-0 @4xl:flex"
        />
      ) : null}
    </>
  );
}

function Spine(props: { panel: RecordStackPanel; onReturn: () => void; className: string }) {
  const { panel, onReturn, className } = props;
  const label = `Return to ${panel.title}`;
  return (
    <button
      type="button"
      data-record-stack-spine={panel.id}
      aria-label={label}
      title={label}
      onClick={onReturn}
      className={cx(
        "group w-[var(--size-record-stack-spine)] shrink-0 flex-col items-center gap-[var(--space-2)] overflow-hidden border-r border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] py-[var(--space-3)] text-left transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-hover)]",
        focusRing,
        "focus-visible:ring-inset",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="min-h-0 truncate text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] leading-[var(--leading-body)] text-[var(--color-text-secondary)] [writing-mode:vertical-rl] group-hover:text-[var(--color-text-primary)]"
      >
        {panel.title}
      </span>
      {panel.type ? (
        <span
          aria-hidden="true"
          className="mt-auto shrink-0 truncate text-[length:var(--text-micro)] uppercase leading-[var(--leading-micro)] tracking-[var(--tracking-micro)] text-[var(--color-text-muted)] [writing-mode:vertical-rl]"
        >
          {panel.type}
        </span>
      ) : null}
    </button>
  );
}

function StackPanel(props: {
  panel: RecordStackPanel;
  headingId: string;
  top: boolean;
  animate: boolean;
  onClose?: () => void;
  className?: string;
}) {
  const { panel, headingId, top, animate, onClose, className } = props;
  return (
    <section
      aria-labelledby={headingId}
      data-record-stack-panel={panel.id}
      data-record-stack-top={top || undefined}
      className={cx(
        "min-h-0 min-w-0 flex-col border-r border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] last:border-r-0",
        top && "flex flex-1",
        top &&
          animate &&
          "motion-safe:transition-[translate,opacity] motion-safe:duration-[var(--duration-medium)] motion-safe:ease-[var(--ease-standard)] motion-safe:starting:translate-x-[var(--space-6)] motion-safe:starting:opacity-0",
        className,
      )}
    >
      <header className="flex shrink-0 items-start justify-between gap-[var(--space-3)] border-b border-[var(--color-border-subtle)] px-[var(--space-4)] py-[var(--space-3)]">
        <div className="grid min-w-0 gap-[var(--space-0-5)]">
          {panel.type ? (
            <p className="m-0 text-[length:var(--text-micro)] font-[var(--font-weight-medium)] uppercase leading-[var(--leading-micro)] tracking-[var(--tracking-micro)] text-[var(--color-text-muted)]">
              {panel.type}
            </p>
          ) : null}
          <h2
            id={headingId}
            tabIndex={-1}
            data-record-stack-heading
            className={cx(
              "m-0 break-words rounded-[var(--radius-ui-xs)] text-[length:var(--text-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]",
              focusRing,
            )}
          >
            {panel.title}
          </h2>
          {panel.subtitle ? (
            <p className="m-0 text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
              {panel.subtitle}
            </p>
          ) : null}
        </div>
        {panel.actions || onClose ? (
          <div className="flex shrink-0 items-center gap-[var(--space-1)]">
            {panel.actions}
            {onClose ? (
              <button
                type="button"
                aria-label={`Close ${panel.title}`}
                title={`Close ${panel.title}`}
                onClick={onClose}
                className={cx(
                  "inline-flex size-[var(--size-control-sm)] select-none items-center justify-center rounded-[var(--radius-control)] border border-transparent bg-transparent text-[var(--color-text-secondary)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] [&>svg]:size-[var(--size-icon-md)]",
                  focusRing,
                )}
              >
                <Close aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-[var(--space-4)] py-[var(--space-4)]">
        {panel.children}
      </div>
    </section>
  );
}
