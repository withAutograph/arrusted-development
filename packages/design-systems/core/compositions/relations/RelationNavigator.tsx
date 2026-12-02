// RelationNavigator: follow links between records through stacked panels.
//
// Non-obvious behaviors:
//   - The path is a list of record ids from the root to the open record. Pass
//     `path` and `onPathChange` to control it, for example from the URL. Leave
//     both out and the navigator keeps its own path from `defaultPath`.
//   - A path from outside is cleaned before render: it starts at the root, each
//     step must follow a relation of the step before, and the walk stops at the
//     first unknown, unrelated or repeated record. A stale URL shows the part
//     that still holds.
//   - Opening a record that is already on the path cuts the path back to it.
//     A to B to A returns to A instead of growing a loop.
//   - Opening a record from an earlier panel replaces everything after that
//     panel, like Miller columns.

import { useMemo, useState, type ReactNode } from "react";

import { DescriptionList } from "../../components/DescriptionList";
import type { CompositionSpec } from "../spec";
import type { RelatedRecordGroup } from "./RelatedRecords";
import { RelatedRecords } from "./RelatedRecords";
import { RecordBreadcrumbs } from "./RecordBreadcrumbs";
import { RecordStack, type RecordStackPanel } from "./RecordStack";
import type { RelationNavigatorSpec } from "./RelationNavigator.validation";

export type RelationRecord = {
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  fields?: Array<{ id: string; label: ReactNode; value: ReactNode }>;
  relations?: Array<{ name: string; recordIds: string[] }>;
};

export type RelationNavigatorProps = {
  records: RelationRecord[];
  rootId: string;
  /** Controlled path from the root to the open record. */
  path?: string[];
  /** Starting path when the navigator owns its path. */
  defaultPath?: string[];
  onPathChange?: (path: string[]) => void;
  /** Trusted controls for a record's panel header. */
  renderActions?: (record: RelationRecord) => ReactNode;
  /** Trusted content under a record's fields, such as a chart. */
  renderExtra?: (record: RelationRecord) => ReactNode;
  /** How many links a relation group shows before "Show all". */
  relationLimit?: number;
  /** Crumbs shown before the middle of the path collapses. */
  maxBreadcrumbs?: number;
  ariaLabel?: string;
  /** Replaces the default height. Give the navigator a height so panels scroll. */
  className?: string;
};

type RecordIndex = Map<string, RelationRecord>;

function isRelated(from: RelationRecord | undefined, toId: string) {
  return Boolean(from?.relations?.some((group) => group.recordIds.includes(toId)));
}

/** Cleans a path so it starts at the root and only follows real relations. */
export function resolveRelationPath(
  path: readonly string[] | undefined,
  rootId: string,
  records: RecordIndex,
): string[] {
  if (!records.has(rootId)) return [];
  const resolved = [rootId];
  if (!path || path[0] !== rootId) return resolved;
  for (const id of path.slice(1)) {
    const previous = records.get(resolved[resolved.length - 1] as string);
    if (!records.has(id) || resolved.includes(id) || !isRelated(previous, id)) break;
    resolved.push(id);
  }
  return resolved;
}

/**
 * The path after opening `recordId` from the panel at `fromIndex`. Everything
 * after that panel closes. A record already on the kept path becomes the top.
 */
export function openRelation(path: readonly string[], fromIndex: number, recordId: string) {
  const kept = path.slice(0, fromIndex + 1);
  const existing = kept.indexOf(recordId);
  if (existing >= 0) return kept.slice(0, existing + 1);
  return [...kept, recordId];
}

export function RelationNavigator(props: RelationNavigatorProps) {
  const {
    records,
    rootId,
    path: controlledPath,
    defaultPath,
    onPathChange,
    renderActions,
    renderExtra,
    relationLimit,
    maxBreadcrumbs,
    ariaLabel,
    className,
  } = props;
  const index = useMemo<RecordIndex>(
    () => new Map(records.map((record) => [record.id, record])),
    [records],
  );
  const [ownPath, setOwnPath] = useState<string[]>(() =>
    resolveRelationPath(defaultPath, rootId, index),
  );
  const rawPath = controlledPath ?? ownPath;
  const path = useMemo(() => resolveRelationPath(rawPath, rootId, index), [rawPath, rootId, index]);

  function commit(next: string[]) {
    if (next.join("\u0000") === path.join("\u0000")) return;
    if (controlledPath === undefined) setOwnPath(next);
    onPathChange?.(next);
  }

  const panels: RecordStackPanel[] = path.map((id, position) => {
    const record = index.get(id) as RelationRecord;
    const groups: RelatedRecordGroup[] = (record.relations ?? []).map((group) => ({
      name: group.name,
      records: group.recordIds.flatMap((targetId) => {
        const target = index.get(targetId);
        return target
          ? [{ id: target.id, title: target.title, type: target.type, subtitle: target.subtitle }]
          : [];
      }),
    }));
    const fields = record.fields ?? [];
    const extra = renderExtra?.(record);
    return {
      id: record.id,
      title: record.title,
      type: record.type,
      subtitle: record.subtitle,
      actions: renderActions?.(record),
      children: (
        <div className="grid gap-[var(--space-6)]">
          {fields.length > 0 ? <DescriptionList items={fields} layout="inline" /> : null}
          {extra}
          <RelatedRecords
            groups={groups}
            activeId={path[position + 1]}
            limit={relationLimit}
            onOpen={(recordId) => commit(openRelation(path, position, recordId))}
          />
        </div>
      ),
    };
  });

  if (panels.length === 0) return null;

  return (
    <RecordStack
      ariaLabel={ariaLabel}
      className={className ?? "h-[var(--size-record-stack-height)]"}
      panels={panels}
      onReturn={(position) => commit(path.slice(0, position + 1))}
      header={
        <RecordBreadcrumbs
          entries={panels.map((panel) => ({ id: panel.id, title: panel.title, type: panel.type }))}
          maxVisible={maxBreadcrumbs}
          onSelect={(position) => commit(path.slice(0, position + 1))}
        />
      }
    />
  );
}

/*
 * The registry renderer. The spec carries display-ready text, so the
 * composition owns its path. Hosts that need the path in the URL render
 * `RelationNavigator` with `path` and `onPathChange` instead.
 */
export function RelationNavigatorComposition(props: {
  spec: CompositionSpec<"relation_navigator", RelationNavigatorSpec>;
  className?: string;
}) {
  const { spec, className } = props;
  return (
    <RelationNavigator
      records={spec.config.records}
      rootId={spec.config.rootId}
      defaultPath={spec.config.initialPath}
      ariaLabel={spec.title}
      className={className}
    />
  );
}
