import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CommandSurface,
  type CommandSurfaceItem,
  type CommandSurfaceQueryResult,
} from "../CommandSurface";

afterEach(cleanup);

function makeItems(onSelect: (id: string) => void): CommandSurfaceItem[] {
  return [
    {
      id: "caleb",
      label: "Caleb Demir",
      subtitle: "VP of Engineering",
      group: "People",
      keywords: ["eng", "leadership"],
      preview: <div>Preview: Caleb Demir — San Francisco</div>,
      onSelect: () => onSelect("caleb"),
    },
    {
      id: "maya",
      label: "Maya Lin",
      subtitle: "Staff Product Designer",
      group: "People",
      preview: () => <div>Preview: Maya Lin — New York</div>,
      onSelect: () => onSelect("maya"),
    },
    {
      id: "locked",
      label: "Archived Workspace",
      group: "Views",
      disabled: true,
      onSelect: () => onSelect("locked"),
    },
    {
      id: "new-record",
      label: "New project",
      group: "Actions",
      shortcut: "N P",
      onSelect: () => onSelect("new-record"),
    },
  ];
}

function Harness(props: {
  initialOpen?: boolean;
  onSelect?: (id: string) => void;
  onSubmitQuery?: (
    query: string,
  ) => Promise<CommandSurfaceQueryResult | null> | CommandSurfaceQueryResult | null;
}) {
  const [open, setOpen] = useState(props.initialOpen ?? false);
  const items = makeItems(props.onSelect ?? (() => {}));
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open command menu
      </button>
      <div contentEditable suppressContentEditableWarning data-testid="rich-editor">
        Editable note
      </div>
      <CommandSurface
        open={open}
        onOpenChange={setOpen}
        items={items}
        onSubmitQuery={props.onSubmitQuery}
      />
    </div>
  );
}

describe("CommandSurface", () => {
  it("toggles via Cmd+K and ignores Cmd+K inside contentEditable", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();

    await user.keyboard("{Meta>}k{/Meta}");
    expect(screen.getByRole("dialog", { name: "Command menu" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();

    const richEditor = screen.getByTestId("rich-editor");
    richEditor.focus();
    await user.keyboard("{Meta>}k{/Meta}");
    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
  });

  it("filters items, skips disabled rows on arrow navigation, updates inline preview, and selects on Enter", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness initialOpen onSelect={onSelect} />);

    // First item is active by default and renders its inline preview.
    expect(screen.getByText("Preview: Caleb Demir — San Francisco")).toBeInTheDocument();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByText("Preview: Maya Lin — New York")).toBeInTheDocument();

    // Next ArrowDown skips the disabled "Archived Workspace" item and lands on "New project".
    await user.keyboard("{ArrowDown}");
    const newProject = screen.getByRole("option", { name: /New project/ });
    expect(newProject).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("new-record");
    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
  });

  it("filters by keywords and subtitle", async () => {
    const user = userEvent.setup();
    render(<Harness initialOpen />);

    const input = screen.getByRole("combobox");
    await user.type(input, "leadership");

    expect(screen.getByRole("option", { name: /Caleb Demir/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Maya Lin/ })).not.toBeInTheDocument();
  });

  it("resolves optional dynamic query results, runs primaryAction on Enter, and returns to search on Escape", async () => {
    const user = userEvent.setup();
    const onPrimary = vi.fn();
    const onSubmitQuery = vi.fn(async (query: string) => ({
      title: `Dynamic view: ${query}`,
      content: <div>Synthesized structured result for {query}</div>,
      primaryAction: { label: "Open full view", onSelect: onPrimary },
    }));

    render(<Harness initialOpen onSubmitQuery={onSubmitQuery} />);

    const input = screen.getByRole("combobox");
    await user.type(input, "delayed projects");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(
        screen.getByText("Synthesized structured result for delayed projects"),
      ).toBeInTheDocument();
    });
    expect(onSubmitQuery).toHaveBeenCalledWith("delayed projects");

    // Escape returns to search instead of immediately closing the dialog.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Command menu" })).toBeInTheDocument();
    expect(
      screen.queryByText("Synthesized structured result for delayed projects"),
    ).not.toBeInTheDocument();

    // Run again and confirm Enter invokes primaryAction and closes.
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(
        screen.getByText("Synthesized structured result for delayed projects"),
      ).toBeInTheDocument();
    });
    await user.keyboard("{Enter}");
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
  });
});
