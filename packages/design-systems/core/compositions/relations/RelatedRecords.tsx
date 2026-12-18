// RelatedRecords: the links from one record to others, grouped by relation.
//
// Non-obvious behaviors:
//   - Each link carries `data-record-link=<record id>`. `RecordStack` uses the
//     attribute to put focus back on the link when the panel it opened closes.
//   - The link to the record open in the next panel is marked with
//     `aria-current="true"`, so a reader can see which branch they followed.
//   - A group longer than `limit` collapses behind "Show all". A group never
//     hides the active link: the active record stays visible when collapsed.

import { useId, useState, type ReactNode } from "react";

import { Badge } from "../../components/Display";
import { cx, focusRing } from "../../components/utils";
import { ChevronRight } from "../../icons";

export type RelatedRecordLink = {
  id: string;
  title: string;
  /** The kind of record, such as "Level". Screen readers hear it after the title. */
  type: string;
  subtitle?: string;
};

export type RelatedRecordGroup = {
  /** The relation name, such as "Levels". Unique inside one record. */
  name: string;
  records: RelatedRecordLink[];
};

export type RelatedRecordsProps = {
  groups: RelatedRecordGroup[];
  /** Called with the record id and the link element that the user activated. */
  onOpen: (recordId: string, trigger: HTMLElement) => void;
  /** The record open in the next panel, if any. */
  activeId?: string;
  /** How many links a group shows before "Show all". */
  limit?: number;
  /** Text for a group with no links. */
  emptyLabel?: string;
  /** Heading level for group names. Use one level below the panel heading. */
  headingLevel?: 3 | 4;
  className?: string;
};

export function RelatedRecords(props: RelatedRecordsProps) {
  const {
    groups,
    onOpen,
    activeId,
    limit = 5,
    emptyLabel = "None linked",
    headingLevel = 3,
    className,
  } = props;
  if (groups.length === 0) return null;
  return (
    <div data-related-records className={cx("grid gap-[var(--space-5)]", className)}>
      {groups.map((group) => (
        <RelatedGroup
          key={group.name}
          group={group}
          onOpen={onOpen}
          activeId={activeId}
          limit={limit}
          emptyLabel={emptyLabel}
          headingLevel={headingLevel}
        />
      ))}
    </div>
  );
}

function RelatedGroup(props: {
  group: RelatedRecordGroup;
  onOpen: RelatedRecordsProps["onOpen"];
  activeId?: string;
  limit: number;
  emptyLabel: string;
  headingLevel: 3 | 4;
}) {
  const { group, onOpen, activeId, limit, emptyLabel, headingLevel } = props;
  const [expanded, setExpanded] = useState(false);
  const headingId = useId();
  const listId = useId();
  const Heading = headingLevel === 3 ? "h3" : "h4";
  const total = group.records.length;
  const overflow = total > limit;

  let visible = expanded || !overflow ? group.records : group.records.slice(0, limit);
  const activeIndex = group.records.findIndex((record) => record.id === activeId);
  if (!expanded && overflow && activeIndex >= limit) {
    visible = [...visible, group.records[activeIndex] as RelatedRecordLink];
  }

  return (
    <section aria-labelledby={headingId} className="grid gap-[var(--space-2)]">
      <div className="flex items-center justify-between gap-[var(--space-2)]">
        <Heading
          id={headingId}
          className="m-0 flex items-center gap-[var(--space-1-5)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase leading-[var(--leading-caption)] tracking-[var(--tracking-label)] text-[var(--color-text-secondary)]"
        >
          {group.name}
          <span className="sr-only">,</span>
          <Badge size="xs">{total}</Badge>
        </Heading>
        {overflow ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-label={`${expanded ? "Show fewer" : `Show all ${total}`} ${group.name}`}
            onClick={() => setExpanded((value) => !value)}
            className={cx(
              "rounded-[var(--radius-control)] px-[var(--space-1-5)] py-[var(--space-0-5)] text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] text-[var(--color-link)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-link-hover)]",
              focusRing,
            )}
          >
            {expanded ? "Show fewer" : `Show all ${total}`}
          </button>
        ) : null}
      </div>
      {total === 0 ? (
        <p className="m-0 text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-muted)]">
          {emptyLabel}
        </p>
      ) : (
        <ul
          id={listId}
          className="m-0 grid list-none overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] p-0"
        >
          {visible.map((record) => (
            <li
              key={record.id}
              className="border-b border-[var(--color-border-subtle)] last:border-b-0"
            >
              <RecordLinkButton record={record} active={record.id === activeId} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RecordLinkButton(props: {
  record: RelatedRecordLink;
  active: boolean;
  onOpen: RelatedRecordsProps["onOpen"];
}): ReactNode {
  const { record, active, onOpen } = props;
  return (
    <button
      type="button"
      data-record-link={record.id}
      // The name starts with the visible title, then adds the type and subtitle
      // that the eye reads from the badge and the second line.
      aria-label={[record.title, record.type, record.subtitle].filter(Boolean).join(", ")}
      aria-current={active ? "true" : undefined}
      onClick={(event) => onOpen(record.id, event.currentTarget)}
      className={cx(
        "group flex w-full min-w-0 items-center gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-2)] text-left transition-colors duration-[var(--duration-fast)]",
        active
          ? "bg-[var(--color-bg-selected)]"
          : "bg-[var(--color-bg-surface)] hover:bg-[var(--color-bg-hover)]",
        focusRing,
        "focus-visible:ring-inset",
      )}
    >
      <span className="grid min-w-0 flex-1 gap-[var(--space-0-5)]">
        <span className="truncate text-[length:var(--text-body)] font-[var(--font-weight-medium)] leading-[var(--leading-body)] text-[var(--color-text-primary)]">
          {record.title}
        </span>
        {record.subtitle ? (
          <span className="truncate text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
            {record.subtitle}
          </span>
        ) : null}
      </span>
      <Badge size="xs" className="shrink-0">
        {record.type}
      </Badge>
      <ChevronRight
        aria-hidden="true"
        className={cx(
          "size-[var(--size-icon-sm)] shrink-0 transition-colors",
          active
            ? "text-[var(--color-action-primary)]"
            : "text-[var(--color-text-muted)] group-hover:text-[var(--color-text-secondary)]",
        )}
      />
    </button>
  );
}
