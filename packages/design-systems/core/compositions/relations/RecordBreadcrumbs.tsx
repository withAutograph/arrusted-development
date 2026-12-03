// RecordBreadcrumbs: the chain of records the user followed, root first.
//
// Thin composition wrapper around the core `Breadcrumbs` primitive configured
// for button-driven record paths with chevron separators, `aria-current="location"`,
// and middle-crumb overflow collapse.

import { Breadcrumbs, type BreadcrumbEntry } from "../../components/Breadcrumbs";

export type RecordCrumb = {
  id: string;
  title: string;
  /** The kind of record. Shown in the collapsed menu, where context is thin. */
  type?: string;
};

export type RecordBreadcrumbsProps = {
  entries: RecordCrumb[];
  /** Called with the index of the chosen crumb. The host truncates the path. */
  onSelect: (index: number) => void;
  /** The most crumbs to show before the middle collapses. At least 3. */
  maxVisible?: number;
  ariaLabel?: string;
  className?: string;
};

export function RecordBreadcrumbs(props: RecordBreadcrumbsProps) {
  const { entries, onSelect, maxVisible = 4, ariaLabel = "Record path", className } = props;
  const breadcrumbEntries: BreadcrumbEntry[] = entries.map((entry) => ({
    id: entry.id,
    label: entry.title,
    secondaryLabel: entry.type,
  }));

  return (
    <Breadcrumbs
      entries={breadcrumbEntries}
      onSelect={(index) => onSelect(index)}
      maxVisible={maxVisible}
      hiddenLabel={(count) => `Show ${count} hidden ${count === 1 ? "record" : "records"}`}
      separator="chevron"
      currentAria="location"
      showSingle
      truncate
      ariaLabel={ariaLabel}
      className={className}
    />
  );
}
