// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { TableViewManager } from "../TableViewManager";
import type { SavedTableView, TableViewAdapter, TableViewState } from "../TableView";

afterEach(cleanup);

const emptyState = { filters: [], sort: null, visibleColumnIds: ["name"] };
const filteredState: TableViewState = {
  filters: [{ columnId: "name", operator: "contains", value: "Ada" }],
  sort: null,
  visibleColumnIds: ["name"],
};

function adapterWithViews(initial: SavedTableView[]) {
  let views = initial;
  const adapter: TableViewAdapter = {
    list: vi.fn(async () => views),
    save: vi.fn(async (view) => {
      views = [...views, view];
    }),
    rename: vi.fn(async (id, name) => {
      views = views.map((view) => (view.id === id ? { ...view, name } : view));
    }),
    delete: vi.fn(async (id) => {
      views = views.filter((view) => view.id !== id);
    }),
  };
  return adapter;
}

async function selectView(user: ReturnType<typeof userEvent.setup>, name: string) {
  const combobox = screen.getByRole("combobox", { name: "Saved view" });
  await user.click(combobox);
  await user.click(screen.getByRole("option", { name }));
}

describe("TableViewManager", () => {
  it("loads a selected view from the searchable listbox", async () => {
    const onStateChange = vi.fn();
    const adapter = adapterWithViews([{ id: "view-1", name: "Named view", state: filteredState }]);
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={onStateChange}
        createId={() => "new-view"}
      />,
    );

    const combobox = await screen.findByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    expect(combobox).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Load" })).not.toBeInTheDocument();

    await selectView(user, "Named view");

    expect(onStateChange).toHaveBeenCalledWith(filteredState);
    expect(await screen.findByRole("status")).toHaveTextContent("View loaded.");
    expect(combobox).toHaveValue("Named view");
    expect(screen.getByRole("button", { name: "Manage view" })).toBeVisible();
  });

  it("shows state application failures", async () => {
    const adapter = adapterWithViews([{ id: "view-1", name: "Named view", state: emptyState }]);
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {
          throw new Error("View could not be applied");
        }}
        createId={() => "new-view"}
      />,
    );

    const combobox = await screen.findByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    await selectView(user, "Named view");

    expect(await screen.findByRole("alert")).toHaveTextContent("View could not be applied");
    expect(combobox).toHaveValue("");
  });

  it("marks a selected view when the current table state changes", async () => {
    const adapter = adapterWithViews([{ id: "view-1", name: "Named view", state: emptyState }]);
    const user = userEvent.setup();
    const { rerender } = render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    const combobox = await screen.findByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    await selectView(user, "Named view");
    expect(screen.queryByText("Modified")).not.toBeInTheDocument();

    rerender(
      <TableViewManager
        adapter={adapter}
        state={filteredState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );

    expect(screen.getByText("Modified")).toBeVisible();
  });

  it("keeps the save form hidden until requested and restores focus after cancel", async () => {
    const adapter = adapterWithViews([]);
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );

    const trigger = await screen.findByRole("button", { name: "Save view" });
    await waitFor(() => expect(trigger).toBeEnabled());
    expect(screen.queryByRole("dialog", { name: "Save view" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("View name")).not.toBeInTheDocument();

    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Save view" });
    expect(within(dialog).getByLabelText("View name")).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Save view" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("guides users to save the first view and reports unmatched searches", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TableViewManager
        adapter={adapterWithViews([])}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );

    const combobox = screen.getByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    expect(screen.getByText("No saved views yet. Use Save view to create one.")).toBeVisible();

    rerender(
      <TableViewManager
        adapter={adapterWithViews([{ id: "view-1", name: "Named view", state: emptyState }])}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    await waitFor(() => expect(combobox).toBeEnabled());
    await user.type(combobox, "missing");
    expect(screen.getByRole("option")).toHaveTextContent("No saved views match your search.");
  });

  it("captures the current table state when the save form submits", async () => {
    const adapter = adapterWithViews([]);
    const user = userEvent.setup();
    const { rerender } = render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    const trigger = await screen.findByRole("button", { name: "Save view" });
    await waitFor(() => expect(trigger).toBeEnabled());
    await user.click(trigger);
    await user.type(screen.getByLabelText("View name"), "Current view");

    rerender(
      <TableViewManager
        adapter={adapter}
        state={filteredState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(adapter.save).toHaveBeenCalledWith({
        id: "new-view",
        name: "Current view",
        state: filteredState,
      }),
    );
    expect(screen.queryByRole("dialog", { name: "Save view" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("View saved.");
  });

  it("preserves the save draft after a failure", async () => {
    const adapter = adapterWithViews([]);
    vi.mocked(adapter.save).mockRejectedValueOnce(new Error("Save unavailable"));
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    const trigger = await screen.findByRole("button", { name: "Save view" });
    await waitFor(() => expect(trigger).toBeEnabled());
    await user.click(trigger);
    await user.type(screen.getByLabelText("View name"), "Keep this name");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Save unavailable");
    expect(screen.getByRole("dialog", { name: "Save view" })).toBeInTheDocument();
    expect(screen.getByLabelText("View name")).toHaveValue("Keep this name");
  });

  it("prevents duplicate saves while the adapter operation is pending", async () => {
    let resolveSave = () => {};
    const adapter = adapterWithViews([]);
    vi.mocked(adapter.save).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    const trigger = await screen.findByRole("button", { name: "Save view" });
    await waitFor(() => expect(trigger).toBeEnabled());
    await user.click(trigger);
    await user.type(screen.getByLabelText("View name"), "New view");
    const saveButton = screen.getByRole("button", { name: "Save" });

    await user.dblClick(saveButton);

    expect(adapter.save).toHaveBeenCalledTimes(1);
    expect(saveButton).toBeDisabled();
    resolveSave();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Save view" })).toBeNull());
  });

  it("renames and explicitly confirms deletion from the manage form", async () => {
    const adapter = adapterWithViews([{ id: "view-1", name: "Original", state: emptyState }]);
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    const combobox = await screen.findByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    await selectView(user, "Original");
    const manageTrigger = await screen.findByRole("button", { name: "Manage view" });
    await user.click(manageTrigger);

    const manageDialog = screen.getByRole("dialog", { name: "Manage view" });
    const name = within(manageDialog).getByLabelText("View name");
    await user.clear(name);
    await user.type(name, "Renamed");
    await user.click(within(manageDialog).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(adapter.rename).toHaveBeenCalledWith("view-1", "Renamed"));
    expect(combobox).toHaveValue("Renamed");
    expect(manageTrigger).toHaveFocus();

    await user.click(manageTrigger);
    const reopenedDialog = screen.getByRole("dialog", { name: "Manage view" });
    await user.click(within(reopenedDialog).getByRole("button", { name: "Delete" }));
    expect(adapter.delete).not.toHaveBeenCalled();
    await user.click(within(reopenedDialog).getByRole("button", { name: /Confirm delete/u }));

    await waitFor(() => expect(adapter.delete).toHaveBeenCalledWith("view-1"));
    expect(screen.queryByRole("button", { name: "Manage view" })).not.toBeInTheDocument();
    expect(combobox).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save view" })).toHaveFocus();
  });

  it("clears stale views and popup state when the adapter scope changes", async () => {
    let resolveFirst = (_views: SavedTableView[]) => {};
    const first: TableViewAdapter = {
      list: () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      save: async () => {},
      rename: async () => {},
      delete: async () => {},
    };
    const second = adapterWithViews([{ id: "second", name: "Second scope", state: emptyState }]);
    const user = userEvent.setup();
    const { rerender } = render(
      <TableViewManager
        adapter={first}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    rerender(
      <TableViewManager
        adapter={second}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    const combobox = screen.getByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    await selectView(user, "Second scope");
    expect(combobox).toHaveValue("Second scope");
    await user.click(screen.getByRole("button", { name: "Save view" }));
    await user.type(screen.getByLabelText("View name"), "Old draft");

    rerender(
      <TableViewManager
        adapter={first}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    expect(screen.queryByRole("dialog", { name: "Save view" })).not.toBeInTheDocument();
    expect(combobox).toHaveValue("");
    act(() => resolveFirst([{ id: "first", name: "First scope", state: emptyState }]));
    await waitFor(() => expect(combobox).toBeEnabled());
    await user.click(combobox);
    expect(screen.getByRole("option", { name: "First scope" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Second scope" })).not.toBeInTheDocument();
  });

  it("shows host adapter list failures", async () => {
    const user = userEvent.setup();
    const adapter: TableViewAdapter = {
      list: async () => {
        throw new Error("Preferences unavailable");
      },
      save: async () => {},
      rename: async () => {},
      delete: async () => {},
    };
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Preferences unavailable");
    expect(screen.queryByText("No saved views yet. Use Save view to create one.")).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "Saved view" }));
    expect(screen.getByRole("option")).toHaveTextContent("Unable to load saved views.");
  });

  it("keeps load failure state until a successful operation refreshes the views", async () => {
    const views: SavedTableView[] = [];
    const adapter: TableViewAdapter = {
      list: vi
        .fn<() => Promise<SavedTableView[]>>()
        .mockRejectedValueOnce(new Error("Preferences unavailable"))
        .mockImplementation(async () => views),
      save: vi.fn(async (view) => {
        views.push(view);
      }),
      rename: async () => {},
      delete: async () => {},
    };
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "new-view"}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Preferences unavailable");
    await user.click(screen.getByRole("button", { name: "Save view" }));
    expect(screen.queryByText("No saved views yet. Use Save view to create one.")).toBeNull();
    await user.type(screen.getByLabelText("View name"), "Recovered view");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("status")).toHaveTextContent("View saved.");
    await user.click(screen.getByRole("combobox", { name: "Saved view" }));
    expect(screen.getByRole("option", { name: "Recovered view" })).toBeVisible();
    expect(screen.queryByText("Unable to load saved views.")).toBeNull();
  });

  it("closes Save and offers read-only refresh retry when post-save list fails", async () => {
    const views: SavedTableView[] = [];
    const createId = vi.fn(() => "view-1");
    const adapter: TableViewAdapter = {
      list: vi
        .fn<() => Promise<SavedTableView[]>>()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("Refresh offline"))
        .mockImplementation(async () => [...views]),
      save: vi.fn(async (view) => {
        views.push(view);
      }),
      rename: async () => {},
      delete: async () => {},
    };
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={createId}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Save view" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Save view" }));
    await user.type(screen.getByLabelText("View name"), "Saved once");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("status")).toHaveTextContent("View saved.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved views could not be refreshed: Refresh offline",
    );
    expect(screen.queryByRole("dialog", { name: "Save view" })).not.toBeInTheDocument();
    expect(adapter.save).toHaveBeenCalledTimes(1);
    expect(createId).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Refresh views" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(adapter.save).toHaveBeenCalledTimes(1);
    expect(createId).toHaveBeenCalledTimes(1);
    expect(adapter.list).toHaveBeenCalledTimes(3);

    await user.click(screen.getByRole("combobox", { name: "Saved view" }));
    expect(screen.getByRole("option", { name: "Saved once" })).toBeVisible();
  });

  it("clears stale selection and offers read-only refresh retry when post-delete list fails", async () => {
    const initial: SavedTableView = { id: "view-del", name: "To delete", state: emptyState };
    let views: SavedTableView[] = [initial];
    const adapter: TableViewAdapter = {
      list: vi
        .fn<() => Promise<SavedTableView[]>>()
        .mockResolvedValueOnce([initial])
        .mockRejectedValueOnce(new Error("Refresh offline"))
        .mockImplementation(async () => [...views]),
      save: async () => {},
      rename: async () => {},
      delete: vi.fn(async (id) => {
        views = views.filter((view) => view.id !== id);
      }),
    };
    const user = userEvent.setup();
    render(
      <TableViewManager
        adapter={adapter}
        state={emptyState}
        onStateChange={() => {}}
        createId={() => "unused"}
      />,
    );

    const combobox = screen.getByRole("combobox", { name: "Saved view" });
    await waitFor(() => expect(combobox).toBeEnabled());
    await user.click(combobox);
    await user.click(screen.getByRole("option", { name: "To delete" }));
    await user.click(screen.getByRole("button", { name: "Manage view" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: /Confirm delete\?/ }));

    expect(await screen.findByRole("status")).toHaveTextContent("View deleted.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved views could not be refreshed: Refresh offline",
    );
    expect(screen.queryByRole("dialog", { name: "Manage view" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manage view" })).not.toBeInTheDocument();
    expect(adapter.delete).toHaveBeenCalledTimes(1);

    // Deleted view must be removed from cached options even before refresh succeeds.
    await user.click(combobox);
    expect(screen.queryByRole("option", { name: "To delete" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Refresh views" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(adapter.delete).toHaveBeenCalledTimes(1);
    expect(adapter.list).toHaveBeenCalledTimes(3);
  });
});
