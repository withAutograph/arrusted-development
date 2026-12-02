import type { ReactNode } from "react";

import { DataTableComposition, type DataTableSpec } from "../DataTable";
import type { CompositionSpec } from "../spec";
import { AppWorkspace, type AppWorkspaceNavigationItem } from "./AppWorkspace";

export type WorkspaceEmptyStateSpec = {
  title: string;
  description?: string;
};

export type ListWorkspaceSpec = {
  title: string;
  description?: string;
  table: DataTableSpec;
  emptyState?: WorkspaceEmptyStateSpec;
};

type ListWorkspaceSharedProps = Omit<ListWorkspaceSpec, "table"> & {
  actions?: ReactNode;
  navigation?: readonly AppWorkspaceNavigationItem[];
  navigationLabel?: string;
  empty?: boolean;
  className?: string;
};

export type ListWorkspaceProps = ListWorkspaceSharedProps &
  (
    | { table: DataTableSpec; tableSlot?: ReactNode }
    | {
        table?: DataTableSpec;
        /** Trusted hosts can supply a controlled interactive table. */
        tableSlot: ReactNode;
      }
  );

export function ListWorkspace(props: ListWorkspaceProps) {
  const { table, tableSlot, emptyState, empty, ...workspace } = props;
  const isEmpty = empty ?? (!tableSlot && (!table || table.rows.length === 0));
  return (
    <AppWorkspace
      {...workspace}
      resourceState={
        isEmpty && emptyState
          ? { status: "empty", title: emptyState.title, description: emptyState.description }
          : { status: "ready" }
      }
    >
      {tableSlot ??
        (table ? <DataTableComposition spec={{ type: "data_table", config: table }} /> : null)}
    </AppWorkspace>
  );
}

export function ListWorkspaceComposition(props: {
  spec: CompositionSpec<"list_workspace", ListWorkspaceSpec>;
}) {
  return <ListWorkspace {...props.spec.config} />;
}
