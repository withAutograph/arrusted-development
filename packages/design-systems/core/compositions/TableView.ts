import {
  assertUniqueValues,
  rejectUnknownKeys,
  requireArray,
  requireObject,
  requireString,
} from "../../../engines/format/spec-primitives";
import type { DataTableFilter, DataTableSort } from "./DataTable";
import {
  validateFilterMatch,
  validateStandaloneFilters,
  type FilterMatch,
} from "./filters/filter-contract";

export type TableViewState = {
  filters: DataTableFilter[];
  filterMatch?: FilterMatch;
  sort: DataTableSort | null;
  visibleColumnIds: string[];
};

export type SavedTableView = {
  id: string;
  name: string;
  state: TableViewState;
};

export type TableViewAdapter = {
  list: () => Promise<SavedTableView[]>;
  save: (view: SavedTableView) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  delete: (id: string) => Promise<void>;
};

export type TableViewPreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export class TableViewPreferenceStorageError extends Error {
  override name = "TableViewPreferenceStorageError";
}

const MAX_SAVED_VIEWS = 100;
const MAX_STORED_BYTES = 100_000;

export function validateTableViewState(value: unknown): TableViewState {
  const object = requireObject(value, "table_view.state");
  rejectUnknownKeys(
    object,
    ["filters", "filterMatch", "sort", "visibleColumnIds"],
    "table_view.state",
  );
  const filters = validateStandaloneFilters(object.filters, "table_view.state.filters");
  const visibleColumnIds = requireArray(
    object.visibleColumnIds,
    "table_view.state.visibleColumnIds",
    (item, index) => requireString(item, `table_view.state.visibleColumnIds[${index}]`),
  );
  assertUniqueValues(visibleColumnIds, "table_view.state.visibleColumnIds");
  return {
    filters,
    ...(object.filterMatch === undefined
      ? {}
      : { filterMatch: validateFilterMatch(object.filterMatch) }),
    sort: object.sort === null ? null : validateSort(object.sort),
    visibleColumnIds,
  };
}

export function validateSavedTableView(value: unknown): SavedTableView {
  const object = requireObject(value, "table_view");
  rejectUnknownKeys(object, ["id", "name", "state"], "table_view");
  return {
    id: requireString(object.id, "table_view.id"),
    name: requireViewName(object.name),
    state: validateTableViewState(object.state),
  };
}

/**
 * Stores scoped UI preferences in browser storage on one device. This adapter
 * does not persist canonical data or imply shared server persistence.
 */
export function createBrowserTableViewAdapter(options: {
  storage: TableViewPreferenceStorage;
  appScope: string;
  userScope: string;
  tableId: string;
}): TableViewAdapter {
  const appScope = requireString(options.appScope, "table_view.appScope");
  const userScope = requireString(options.userScope, "table_view.userScope");
  const tableId = requireString(options.tableId, "table_view.tableId");
  const key = [
    "table-view-preferences:v1",
    encodeURIComponent(appScope),
    encodeURIComponent(userScope),
    encodeURIComponent(tableId),
  ].join(":");

  const read = (): SavedTableView[] => {
    try {
      const value = options.storage.getItem(key);
      if (value === null) return [];
      if (value.length > MAX_STORED_BYTES) {
        throw new Error(`table_views exceeds ${MAX_STORED_BYTES} stored bytes`);
      }
      const parsed: unknown = JSON.parse(value);
      const views = requireArray(parsed, "table_views", (item) => validateSavedTableView(item));
      if (views.length > MAX_SAVED_VIEWS) {
        throw new Error(`table_views must contain at most ${MAX_SAVED_VIEWS} items`);
      }
      assertUniqueValues(
        views.map((view) => view.id),
        "table_views ids",
      );
      return views;
    } catch (error) {
      throw preferenceStorageError("load", error);
    }
  };

  const write = (views: SavedTableView[]) => {
    try {
      const serialized = JSON.stringify(views);
      if (serialized.length > MAX_STORED_BYTES) {
        throw new Error(`table_views exceeds ${MAX_STORED_BYTES} stored bytes`);
      }
      options.storage.setItem(key, serialized);
    } catch (error) {
      throw preferenceStorageError("save", error);
    }
  };

  return {
    async list() {
      return read();
    },
    async save(value) {
      const view = validateSavedTableView(value);
      const views = read();
      if (views.some((existing) => existing.id === view.id)) {
        throw new Error(`table_view.id already exists: ${view.id}`);
      }
      if (views.length >= MAX_SAVED_VIEWS) {
        throw new Error(`table_views must contain at most ${MAX_SAVED_VIEWS} items`);
      }
      write([...views, view]);
    },
    async rename(idValue, nameValue) {
      const id = requireString(idValue, "table_view.id");
      const name = requireViewName(nameValue);
      const views = read();
      const index = views.findIndex((view) => view.id === id);
      if (index < 0) throw new Error(`table_view.id does not exist: ${id}`);
      write(views.map((view) => (view.id === id ? { ...view, name } : view)));
    },
    async delete(idValue) {
      const id = requireString(idValue, "table_view.id");
      const views = read();
      if (!views.some((view) => view.id === id)) {
        throw new Error(`table_view.id does not exist: ${id}`);
      }
      write(views.filter((view) => view.id !== id));
    },
  };
}

function requireViewName(value: unknown): string {
  const name = requireString(value, "table_view.name").trim();
  if (name.length === 0) {
    throw new Error("table_view.name must not be blank");
  }
  return name;
}

function validateSort(value: unknown): DataTableSort {
  const object = requireObject(value, "table_view.state.sort");
  rejectUnknownKeys(object, ["columnId", "direction"], "table_view.state.sort");
  if (object.direction !== "ascending" && object.direction !== "descending") {
    throw new Error("table_view.state.sort.direction is unsupported");
  }
  return {
    columnId: requireString(object.columnId, "table_view.state.sort.columnId"),
    direction: object.direction,
  };
}

function preferenceStorageError(operation: string, error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  return new TableViewPreferenceStorageError(
    `Browser UI preferences could not ${operation} saved table views: ${detail}`,
  );
}
