import type { DataTableFilter, DataTableSort } from "./DataTable";
import { requireArray, requireObject, requireString } from "./spec";

export type TableViewState = {
  filters: DataTableFilter[];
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
const MAX_FILTERS = 50;
const MAX_VISIBLE_COLUMNS = 200;
const MAX_ID_LENGTH = 200;
const MAX_NAME_LENGTH = 120;
const MAX_FILTER_TEXT_LENGTH = 1_000;
const MAX_FILTER_VALUES = 500;
const MAX_STORED_BYTES = 100_000;

export function validateTableViewState(value: unknown): TableViewState {
  const object = requireExactObject(value, "table_view.state", [
    "filters",
    "sort",
    "visibleColumnIds",
  ]);
  const filters = requireArray(object.filters, "table_view.state.filters", validateFilter);
  requireMaximumLength(filters, MAX_FILTERS, "table_view.state.filters");
  // Preserve condition order and repeated fields. Consumers combine them with AND.
  const visibleColumnIds = requireArray(
    object.visibleColumnIds,
    "table_view.state.visibleColumnIds",
    (item, index) =>
      requireBoundedString(item, `table_view.state.visibleColumnIds[${index}]`, MAX_ID_LENGTH),
  );
  requireMaximumLength(visibleColumnIds, MAX_VISIBLE_COLUMNS, "table_view.state.visibleColumnIds");
  assertUnique(visibleColumnIds, "table_view.state.visibleColumnIds");
  return {
    filters,
    sort: object.sort === null ? null : validateSort(object.sort),
    visibleColumnIds,
  };
}

export function validateSavedTableView(value: unknown): SavedTableView {
  const object = requireExactObject(value, "table_view", ["id", "name", "state"]);
  const name = requireBoundedString(object.name, "table_view.name", MAX_NAME_LENGTH).trim();
  if (name.length === 0) {
    throw new Error("table_view.name must not be blank");
  }
  return {
    id: requireBoundedString(object.id, "table_view.id", MAX_ID_LENGTH),
    name,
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
  const appScope = requireBoundedString(options.appScope, "table_view.appScope", MAX_ID_LENGTH);
  const userScope = requireBoundedString(options.userScope, "table_view.userScope", MAX_ID_LENGTH);
  const tableId = requireBoundedString(options.tableId, "table_view.tableId", MAX_ID_LENGTH);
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
      requireMaximumLength(views, MAX_SAVED_VIEWS, "table_views");
      assertUnique(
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
      const id = requireBoundedString(idValue, "table_view.id", MAX_ID_LENGTH);
      const name = requireBoundedString(nameValue, "table_view.name", MAX_NAME_LENGTH);
      const views = read();
      const index = views.findIndex((view) => view.id === id);
      if (index < 0) throw new Error(`table_view.id does not exist: ${id}`);
      write(views.map((view) => (view.id === id ? { ...view, name } : view)));
    },
    async delete(idValue) {
      const id = requireBoundedString(idValue, "table_view.id", MAX_ID_LENGTH);
      const views = read();
      if (!views.some((view) => view.id === id)) {
        throw new Error(`table_view.id does not exist: ${id}`);
      }
      write(views.filter((view) => view.id !== id));
    },
  };
}

function validateFilter(value: unknown, index: number): DataTableFilter {
  const path = `table_view.state.filters[${index}]`;
  const object = requireExactObject(value, path, ["columnId", "operator", "value"]);
  const columnId = requireBoundedString(object.columnId, `${path}.columnId`, MAX_ID_LENGTH);
  if (object.operator === "in") {
    if (!Array.isArray(object.value)) throw new Error(`${path}.value must be an array`);
    requireMaximumLength(object.value, MAX_FILTER_VALUES, `${path}.value`);
    if (object.value.length === 0) throw new Error(`${path}.value must contain at least one item`);
    const values = Array.from(object.value, (item, valueIndex) =>
      validateMembershipValue(item, `${path}.value[${valueIndex}]`),
    );
    const valueType = typeof values[0];
    if (values.some((item) => typeof item !== valueType)) {
      throw new Error(`${path}.value must contain one primitive type`);
    }
    assertUniquePrimitive(values, `${path}.value`);
    return { columnId, operator: "in", value: values };
  }
  if (typeof object.value === "string") {
    if (object.value.trim().length === 0) {
      throw new Error(`${path}.value must be non-empty`);
    }
    if (object.value.length > MAX_FILTER_TEXT_LENGTH) {
      throw new Error(`${path}.value must contain at most ${MAX_FILTER_TEXT_LENGTH} characters`);
    }
    if (object.operator !== "contains" && object.operator !== "equals") {
      throw new Error(`${path}.operator is unsupported for a text filter`);
    }
    return { columnId, operator: object.operator, value: object.value };
  }
  if (typeof object.value === "number" && Number.isFinite(object.value)) {
    if (
      object.operator !== "equals" &&
      object.operator !== "greater_than" &&
      object.operator !== "less_than"
    ) {
      throw new Error(`${path}.operator is unsupported for a number filter`);
    }
    return { columnId, operator: object.operator, value: object.value };
  }
  if (typeof object.value === "boolean" && object.operator === "equals") {
    return { columnId, operator: "equals", value: object.value };
  }
  throw new Error(`${path}.value must be a string, finite number, or boolean`);
}

function validateMembershipValue(value: unknown, path: string): string | number | boolean {
  if (typeof value === "string") {
    if (value.trim().length === 0) throw new Error(`${path} must be non-empty`);
    if (value.length > MAX_FILTER_TEXT_LENGTH) {
      throw new Error(`${path} must contain at most ${MAX_FILTER_TEXT_LENGTH} characters`);
    }
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  throw new Error(`${path} must be a string, finite number, or boolean`);
}

function validateSort(value: unknown): DataTableSort {
  const object = requireExactObject(value, "table_view.state.sort", ["columnId", "direction"]);
  if (object.direction !== "ascending" && object.direction !== "descending") {
    throw new Error("table_view.state.sort.direction is unsupported");
  }
  return {
    columnId: requireBoundedString(
      object.columnId,
      "table_view.state.sort.columnId",
      MAX_ID_LENGTH,
    ),
    direction: object.direction,
  };
}

function requireExactObject(value: unknown, path: string, keys: readonly string[]) {
  const object = requireObject(value, path);
  const allowed = new Set(keys);
  const unknown = Object.keys(object).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${path}.${unknown} is not supported`);
  return object;
}

function assertUnique(values: readonly string[], path: string) {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`${path} must be unique: ${value}`);
    seen.add(value);
  }
}

function assertUniquePrimitive(values: readonly (string | number | boolean)[], path: string) {
  const seen = new Set<string | number | boolean>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`${path} must be unique: ${String(value)}`);
    seen.add(value);
  }
}

function requireBoundedString(value: unknown, path: string, maximumLength: number) {
  const result = requireString(value, path);
  if (result.length > maximumLength) {
    throw new Error(`${path} must contain at most ${maximumLength} characters`);
  }
  return result;
}

function requireMaximumLength(value: readonly unknown[], maximumLength: number, path: string) {
  if (value.length > maximumLength) {
    throw new Error(`${path} must contain at most ${maximumLength} items`);
  }
}

function preferenceStorageError(operation: string, error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  return new TableViewPreferenceStorageError(
    `Browser UI preferences could not ${operation} saved table views: ${detail}`,
  );
}
