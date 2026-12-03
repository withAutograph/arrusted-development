// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ColumnVisibilityControl, TableControls } from "../TableControls";

afterEach(cleanup);

const columns = [
  { id: "name", label: "Name", description: "Record title" },
  { id: "owner", label: "Owner", description: "Assigned person" },
  { id: "status", label: "Status" },
];

function ColumnHarness() {
  const [visible, setVisible] = useState(["name", "owner"]);
  return (
    <>
      <ColumnVisibilityControl
        columns={columns}
        visibleColumnIds={visible}
        onVisibleColumnIdsChange={setVisible}
        requiredColumnIds={["name"]}
      />
      <output data-testid="visible">{visible.join(",")}</output>
    </>
  );
}

describe("ColumnVisibilityControl", () => {
  it("searches columns, keeps a required column, and updates controlled visibility", async () => {
    const user = userEvent.setup();
    render(<ColumnHarness />);
    const trigger = screen.getByRole("button", { name: "Columns 2/3" });
    await user.click(trigger);
    const panel = screen.getByRole("dialog", { name: "Columns" });
    expect(within(panel).getByRole("searchbox", { name: "Search columns" })).toHaveFocus();
    expect(within(panel).getByRole("checkbox", { name: "Name" })).toBeDisabled();

    await user.type(within(panel).getByRole("searchbox", { name: "Search columns" }), "assigned");
    expect(within(panel).getByRole("checkbox", { name: "Owner" })).toBeChecked();
    expect(within(panel).queryByRole("checkbox", { name: "Status" })).not.toBeInTheDocument();
    await user.click(within(panel).getByRole("checkbox", { name: "Owner" }));
    expect(screen.getByTestId("visible")).toHaveTextContent("name");
    expect(screen.getByRole("button", { name: "Columns 1/3" })).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "Show all columns" }));
    expect(screen.getByTestId("visible")).toHaveTextContent("name,owner,status");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Columns" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Columns 3/3" })).toHaveFocus());
  });

  it("prevents a host from hiding the last visible column", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [visible, setVisible] = useState(["name"]);
      return (
        <ColumnVisibilityControl
          columns={columns}
          visibleColumnIds={visible}
          onVisibleColumnIdsChange={setVisible}
        />
      );
    }
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Columns 1/3" }));
    expect(screen.getByRole("checkbox", { name: "Name" })).toBeDisabled();
  });
});

describe("TableControls", () => {
  it("exposes host-owned search and action slots", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    render(
      <TableControls
        ariaLabel="Controls for vendors"
        fields={[]}
        filters={[]}
        onFiltersChange={vi.fn()}
        columns={columns}
        visibleColumnIds={["name", "owner"]}
        onVisibleColumnIdsChange={vi.fn()}
        search={{ value: "", onChange: onSearch, placeholder: "Search vendors" }}
        viewSlot={<span>Saved view</span>}
        actionSlot={<button type="button">Export</button>}
      />,
    );
    const controls = screen.getByRole("group", { name: "Controls for vendors" });
    expect(within(controls).getByText("Saved view")).toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "Export" })).toBeInTheDocument();
    await user.type(within(controls).getByRole("searchbox", { name: "Search table" }), "acme");
    expect(onSearch).toHaveBeenLastCalledWith("e");
  });
});
