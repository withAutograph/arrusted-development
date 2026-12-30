import { describe, expect, it } from "vite-plus/test";
import {
  TableViewPreferenceStorageError,
  createBrowserTableViewAdapter,
  validateTableViewState,
  type TableViewPreferenceStorage,
} from "../TableView";

const state = {
  filters: [{ columnId: "active", operator: "equals" as const, value: true }],
  sort: { columnId: "name", direction: "ascending" as const },
  visibleColumnIds: ["name", "active"],
};

function memoryStorage(): TableViewPreferenceStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe("table view validation", () => {
  it("accepts typed filters and rejects unknown or duplicate state", () => {
    expect(validateTableViewState(state)).toEqual(state);
    expect(() => validateTableViewState({ ...state, callback: () => {} })).toThrow(
      "table_view.state.callback is not supported",
    );
    expect(() => validateTableViewState({ ...state, visibleColumnIds: ["name", "name"] })).toThrow(
      "table_view.state.visibleColumnIds must be unique: name",
    );
    expect(() =>
      validateTableViewState({
        ...state,
        filters: Array.from({ length: 51 }, (_, index) => ({
          columnId: `column-${index}`,
          operator: "equals",
          value: true,
        })),
      }),
    ).toThrow("table_view.state.filters must contain at most 50 items");
  });

  it("accepts homogeneous membership filters and rejects malformed arrays", () => {
    const membership = {
      ...state,
      filters: [{ columnId: "owner", operator: "in", value: ["Casey", "Morgan"] }],
    };
    expect(validateTableViewState(JSON.parse(JSON.stringify(membership)))).toEqual(membership);
    expect(() =>
      validateTableViewState({
        ...membership,
        filters: [{ columnId: "owner", operator: "in", value: ["Casey", true] }],
      }),
    ).toThrow("must contain one primitive type");
    expect(() =>
      validateTableViewState({
        ...membership,
        filters: [{ columnId: "owner", operator: "in", value: [] }],
      }),
    ).toThrow("must contain at least one item");
    expect(() =>
      validateTableViewState({
        ...membership,
        filters: [{ columnId: "owner", operator: "in", value: Array(1) }],
      }),
    ).toThrow("table_view.state.filters[0].value[0] must be a string, finite number, or boolean");
  });

  it("rejects empty and whitespace-only text filters on save and load", async () => {
    for (const blank of ["", "   "]) {
      expect(() =>
        validateTableViewState({
          ...state,
          filters: [{ columnId: "name", operator: "contains", value: blank }],
        }),
      ).toThrow("table_view.state.filters[0].value must be non-empty");
    }

    const storage = memoryStorage();
    const options = { storage, appScope: "app", userScope: "user", tableId: "items" };
    const adapter = createBrowserTableViewAdapter(options);
    await expect(
      adapter.save({
        id: "blank",
        name: "Blank",
        state: {
          ...state,
          filters: [{ columnId: "name", operator: "equals", value: "   " }],
        },
      }),
    ).rejects.toThrow("table_view.state.filters[0].value must be non-empty");

    storage.setItem(
      "table-view-preferences:v1:app:user:items",
      JSON.stringify([
        {
          id: "blank-stored",
          name: "Blank stored",
          state: {
            ...state,
            filters: [{ columnId: "name", operator: "contains", value: "" }],
          },
        },
      ]),
    );
    await expect(adapter.list()).rejects.toBeInstanceOf(TableViewPreferenceStorageError);
  });

  it("trims and rejects blank names when renaming via browser adapter", async () => {
    const storage = memoryStorage();
    const adapter = createBrowserTableViewAdapter({
      storage,
      appScope: "app",
      userScope: "user",
      tableId: "items",
    });
    await adapter.save({ id: "v1", name: "Initial", state });
    await expect(adapter.rename("v1", "   ")).rejects.toThrow("table_view.name must not be blank");
    await adapter.rename("v1", "  Updated  ");
    expect((await adapter.list())[0]?.name).toBe("Updated");
  });
});

describe("browser table view adapter", () => {
  it("reloads membership filters and existing v1 scalar data", async () => {
    const storage = memoryStorage();
    const options = { storage, appScope: "app", userScope: "user", tableId: "items" };
    const adapter = createBrowserTableViewAdapter(options);
    const membership = {
      ...state,
      filters: [{ columnId: "owner", operator: "in" as const, value: ["Casey", "Morgan"] }],
    };
    await adapter.save({ id: "owners", name: "Owners", state: membership });
    await adapter.save({ id: "legacy", name: "Legacy", state });
    expect(await createBrowserTableViewAdapter(options).list()).toEqual([
      { id: "owners", name: "Owners", state: membership },
      { id: "legacy", name: "Legacy", state },
    ]);
  });

  it("reloads multiple conditions on one field without a storage migration", async () => {
    const storage = memoryStorage();
    const options = { storage, appScope: "app", userScope: "user", tableId: "items" };
    const range = {
      ...state,
      filters: [
        { columnId: "value", operator: "greater_than" as const, value: 10 },
        { columnId: "value", operator: "less_than" as const, value: 100 },
        { columnId: "amount", operator: "greater_than" as const, value: "9007199254740992.001" },
      ],
    };
    await createBrowserTableViewAdapter(options).save({ id: "range", name: "Range", state: range });
    expect((await createBrowserTableViewAdapter(options).list())[0]?.state).toEqual(range);
  });

  it("reloads saved UI preferences within the explicit app, user, and table scope", async () => {
    const storage = memoryStorage();
    const options = { storage, appScope: "app", userScope: "user-1", tableId: "items" };
    const first = createBrowserTableViewAdapter(options);
    await first.save({ id: "active-items", name: "Active items", state });

    const reloaded = createBrowserTableViewAdapter(options);
    expect(await reloaded.list()).toEqual([{ id: "active-items", name: "Active items", state }]);
    expect(await createBrowserTableViewAdapter({ ...options, userScope: "user-2" }).list()).toEqual(
      [],
    );
  });

  it("validates save, rename, delete, and unique identifiers", async () => {
    const adapter = createBrowserTableViewAdapter({
      storage: memoryStorage(),
      appScope: "app",
      userScope: "user-1",
      tableId: "items",
    });
    await adapter.save({ id: "one", name: "One", state });
    await expect(adapter.save({ id: "one", name: "Duplicate", state })).rejects.toThrow(
      "table_view.id already exists: one",
    );
    await adapter.rename("one", "Renamed");
    expect((await adapter.list())[0]?.name).toBe("Renamed");
    await adapter.delete("one");
    expect(await adapter.list()).toEqual([]);
    await expect(adapter.rename("missing", "Name")).rejects.toThrow(
      "table_view.id does not exist: missing",
    );
  });

  it("rejects corrupt or unavailable browser preference storage", async () => {
    const corrupt = createBrowserTableViewAdapter({
      storage: { getItem: () => "not json", setItem: () => {} },
      appScope: "app",
      userScope: "user-1",
      tableId: "items",
    });
    await expect(corrupt.list()).rejects.toBeInstanceOf(TableViewPreferenceStorageError);

    const unavailable = createBrowserTableViewAdapter({
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota exceeded");
        },
      },
      appScope: "app",
      userScope: "user-1",
      tableId: "items",
    });
    await expect(unavailable.save({ id: "one", name: "One", state })).rejects.toThrow(
      "Browser UI preferences could not save saved table views: quota exceeded",
    );
  });

  it("rejects oversized writes before replacing prior preferences", async () => {
    let stored: string | null = null;
    const adapter = createBrowserTableViewAdapter({
      storage: {
        getItem: () => stored,
        setItem: (_key, value) => {
          stored = value;
        },
      },
      appScope: "app",
      userScope: "user-1",
      tableId: "items",
    });
    const largeState = {
      filters: Array.from({ length: 50 }, (_, index) => ({
        columnId: `filter-${index}`,
        operator: "equals" as const,
        value: "x".repeat(1_000),
      })),
      sort: null,
      visibleColumnIds: Array.from(
        { length: 200 },
        (_, index) => `column-${index}-${"x".repeat(180)}`,
      ),
    };
    await adapter.save({ id: "large-one", name: "Large one", state: largeState });
    const prior = stored;

    await expect(
      adapter.save({ id: "large-two", name: "Large two", state: largeState }),
    ).rejects.toThrow("Browser UI preferences could not save saved table views");
    expect(stored).toBe(prior);
    expect(await adapter.list()).toEqual([
      { id: "large-one", name: "Large one", state: largeState },
    ]);
  });
});
