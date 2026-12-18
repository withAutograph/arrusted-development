// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Sheet } from "../../components/sheet";
import { compositionRegistry } from "../registry";
import { RecordDetailPanel, type RecordDetailSpec } from "../RecordDetailPanel";
import { validateRecordDetailSpec } from "../RecordDetailPanel.validation";

afterEach(cleanup);

const spec = {
  title: "Item Alpha",
  status: { label: "Enabled", tone: "success" },
  sections: [
    {
      id: "overview",
      title: "Overview",
      items: [
        {
          type: "field",
          id: "name",
          label: "Name",
          value: "Item Alpha",
          control: "text",
          required: true,
        },
        { type: "field", id: "count", label: "Count", value: 2, control: "number" },
        {
          type: "field",
          id: "enabled",
          label: "Enabled",
          value: true,
          control: "checkbox",
          required: true,
        },
        {
          type: "table",
          id: "related",
          ariaLabel: "Related values",
          columns: [{ id: "label", label: "Label", align: "center" }],
          rows: [{ label: "Item Beta" }],
        },
      ],
    },
  ],
} satisfies RecordDetailSpec;

describe("RecordDetailPanel", () => {
  it("separates long primary labels from values without changing vertical spacing", () => {
    render(
      <RecordDetailPanel
        title="Result"
        labelEmphasis="primary"
        sections={[
          {
            id: "result",
            title: "Calculation",
            items: [
              {
                type: "field",
                id: "quantity",
                label: "Modeled replenishment quantity",
                value: "72 units",
              },
            ],
          },
        ]}
      />,
    );
    const label = screen.getByText("Modeled replenishment quantity");
    expect(label.closest("dt")?.parentElement).toHaveClass(
      "gap-[var(--space-1)]",
      "@sm/record-detail:gap-x-[var(--space-4)]",
      "@sm/record-detail:gap-y-[var(--space-0)]",
    );
    expect(screen.getByText("72 units")).toBeInTheDocument();
  });

  it("preserves field selection and values with primary label emphasis", () => {
    const onFieldSelect = vi.fn();
    const { rerender } = render(
      <RecordDetailPanel {...spec} labelEmphasis="primary" onFieldSelect={onFieldSelect} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Count" }));
    expect(screen.getByRole("button", { name: "Count" }).closest("dt")).toHaveClass(
      "text-[length:var(--text-body)]",
      "leading-[var(--leading-body)]",
      "text-[var(--color-text-primary)]",
    );
    expect(onFieldSelect).toHaveBeenCalledWith("count");
    expect(screen.getByText("2", { exact: true })).toBeInTheDocument();
    rerender(<RecordDetailPanel {...spec} labelEmphasis="secondary" />);
    expect(screen.getByText("Count", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Count", { exact: true }).closest("dt")).toHaveClass(
      "text-[length:var(--text-control-sm)]",
      "font-[var(--font-weight-normal)]",
      "leading-[var(--leading-caption)]",
      "text-[var(--color-text-muted)]",
    );
    expect(screen.getByText("2", { exact: true })).toBeInTheDocument();
  });

  it("renders the canonical flat-section surface", () => {
    const { container } = render(<RecordDetailPanel {...spec} />);
    expect(container.querySelector('[data-appearance="flat"]')).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Item Alpha" })).toBeInTheDocument();
    expect(screen.getByText("Overview")).toBeInTheDocument();
  });

  it("keeps contextual notes out of landmarks and makes the scroll body keyboard-focusable", () => {
    const noteSpec: RecordDetailSpec = {
      ...spec,
      sections: [
        ...spec.sections,
        {
          id: "context",
          title: "Context",
          collapsible: false,
          items: [{ type: "note", id: "note", body: "Check this value.", tone: "info" }],
        },
      ],
    };
    render(
      <aside aria-label="Selected record">
        <RecordDetailPanel {...noteSpec} />
      </aside>,
    );

    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    const scrollBody = screen.getByRole("region", { name: "Item Alpha" });
    expect(scrollBody).toHaveClass("overflow-y-auto");
    expect(scrollBody).toHaveClass("focus-visible:ring-inset");
    scrollBody.focus();
    expect(scrollBody).toHaveFocus();
  });

  it("keeps actions in the default footer and supports a single header action group", () => {
    const onAction = vi.fn();
    const { container, rerender } = render(
      <RecordDetailPanel
        {...spec}
        actions={[{ id: "save", label: "Save", intent: "primary" }]}
        onAction={onAction}
      />,
    );

    expect(container.querySelector("footer")).toBeInTheDocument();

    rerender(
      <RecordDetailPanel
        {...spec}
        actionsPlacement="header"
        actions={[{ id: "save", label: "Save", intent: "primary" }]}
        onAction={onAction}
      />,
    );
    expect(container.querySelector("footer")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Save" }).parentElement).toHaveClass(
      "mt-[var(--space-2)]",
      "justify-end",
    );
    expect(container.querySelector("header")).toHaveClass(
      "px-[var(--space-6)]",
      "py-[var(--space-4)]",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onAction).toHaveBeenCalledWith("save");
  });

  it("uses readable label typography for read-only detail fields", () => {
    render(<RecordDetailPanel {...spec} />);
    expect(screen.getByText("Name").closest("dt")).toHaveClass(
      "text-[length:var(--text-control-sm)]",
      "font-[var(--font-weight-normal)]",
      "text-[var(--color-text-muted)]",
    );
  });

  it("keeps read-only fields inline by default and supports stacked full-width values", () => {
    render(
      <RecordDetailPanel
        title="Item Alpha"
        sections={[
          {
            id: "overview",
            title: "Overview",
            items: [
              { type: "field", id: "short", label: "Short", value: "Short value" },
              {
                type: "field",
                id: "explanation",
                label: "Explanation",
                value: "A long explanatory value uses the full available width.",
                layout: "stacked",
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByText("Short").closest("dt")?.parentElement).toHaveClass(
      "@sm/record-detail:grid-cols-[var(--size-record-detail-label-column)_minmax(var(--size-detail-value-column),1fr)]",
    );
    expect(screen.getByText("Explanation").closest("dt")?.parentElement).toHaveClass(
      "@sm/record-detail:grid-cols-1",
    );
    expect(screen.getByText("Explanation").closest("dt")?.parentElement).not.toHaveClass(
      "@sm/record-detail:gap-y-[var(--space-0)]",
    );

    const defaultLayout = validateRecordDetailSpec({
      title: "Item",
      sections: [{ id: "one", title: "One", items: [{ type: "field", id: "x", label: "X" }] }],
    });
    const stackedLayout = validateRecordDetailSpec({
      title: "Item",
      sections: [
        {
          id: "one",
          title: "One",
          items: [{ type: "field", id: "x", label: "X", layout: "stacked" }],
        },
      ],
    });
    if (!defaultLayout.sections || !stackedLayout.sections) {
      throw new Error("section specs must validate as section layouts");
    }
    expect(defaultLayout.sections[0]?.items[0]).not.toHaveProperty("layout");
    expect(stackedLayout.sections[0]?.items[0]).toMatchObject({ layout: "stacked" });
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [{ type: "field", id: "x", label: "X", layout: "wide" }],
          },
        ],
      }),
    ).toThrow("record_detail.sections[0].items[0].layout must be inline or stacked");
  });

  it("renders controlled content-owning tabs and emits opaque tab ids", () => {
    const onTabChange = vi.fn();
    const tabs = [
      { id: "summary", label: "Summary", content: <p>Summary content</p> },
      { id: "activity", label: "Activity", content: <p>Activity content</p> },
    ];
    const { rerender } = render(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="summary"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByRole("tablist", { name: "Record detail views" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Summary", selected: true })).toHaveAttribute(
      "aria-controls",
    );
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Summary");
    for (const tab of screen.getAllByRole("tab")) {
      expect(document.getElementById(tab.getAttribute("aria-controls") ?? "")).toHaveAttribute(
        "role",
        "tabpanel",
      );
    }
    expect(screen.getAllByRole("tabpanel", { hidden: true })).toHaveLength(2);
    expect(screen.getByText("Summary content")).toBeVisible();
    expect(screen.queryByText("Activity content")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    expect(onTabChange).toHaveBeenCalledWith("activity");
    rerender(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="activity"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Activity");
    expect(screen.queryByText("Summary content")).not.toBeInTheDocument();
    expect(screen.getByText("Activity content")).toBeVisible();
    for (const tab of screen.getAllByRole("tab")) {
      expect(document.getElementById(tab.getAttribute("aria-controls") ?? "")).toHaveAttribute(
        "role",
        "tabpanel",
      );
    }
  });

  it("uses roving focus and automatic keyboard activation for tabs only after controlled confirmation", () => {
    const onTabChange = vi.fn();
    const tabs = [
      { id: "summary", label: "Summary", content: <p>Summary</p> },
      { id: "activity", label: "Activity", content: <p>Activity</p> },
      { id: "history", label: "History", content: <p>History</p> },
    ];
    const { rerender } = render(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="summary"
        onTabChange={onTabChange}
      />,
    );
    const summary = screen.getByRole("tab", { name: "Summary" });
    const activity = screen.getByRole("tab", { name: "Activity" });
    expect(summary).toHaveAttribute("tabindex", "0");
    expect(activity).toHaveAttribute("tabindex", "-1");

    summary.focus();
    fireEvent.keyDown(summary, { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenLastCalledWith("activity");
    // Until the host updates activeTabId, focus remains on the selected tab.
    expect(summary).toHaveFocus();

    rerender(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="activity"
        onTabChange={onTabChange}
      />,
    );
    expect(activity).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "Activity" }), { key: "End" });
    expect(onTabChange).toHaveBeenLastCalledWith("history");
    rerender(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="history"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByRole("tab", { name: "History" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "History" }), { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenLastCalledWith("summary");
    rerender(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="summary"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByRole("tab", { name: "Summary" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "Summary" }), { key: "ArrowLeft" });
    expect(onTabChange).toHaveBeenLastCalledWith("history");
    rerender(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="history"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByRole("tab", { name: "History" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "History" }), { key: "Home" });
    expect(onTabChange).toHaveBeenLastCalledWith("summary");
    rerender(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="summary"
        onTabChange={onTabChange}
      />,
    );
    expect(screen.getByRole("tab", { name: "Summary" })).toHaveFocus();
  });

  it("preserves tab-to-panel ARIA association when tab IDs contain whitespace", () => {
    render(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={[
          {
            id: "account details",
            label: "Account details",
            contentType: "sections",
            sections: spec.sections,
          },
          {
            id: "audit log",
            label: "Audit log",
            content: <p>No audit events yet.</p>,
          },
        ]}
        activeTabId="account details"
        onTabChange={vi.fn()}
      />,
    );

    const activeTab = screen.getByRole("tab", { name: "Account details" });
    const panel = screen.getByRole("tabpanel", { name: "Account details" });
    expect(activeTab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.id).not.toMatch(/\s/);
    expect(activeTab.id).not.toMatch(/\s/);
  });

  it("keeps edit context and field revert behavior inside a sections tab", () => {
    const onValueChange = vi.fn();
    const onRevertField = vi.fn();
    render(
      <RecordDetailPanel
        title="Item Alpha"
        mode="edit"
        tabs={[
          {
            id: "details",
            label: "Details",
            contentType: "sections",
            sections: spec.sections,
          },
          { id: "custom", label: "Custom", content: <p>Custom content</p> },
        ]}
        activeTabId="details"
        onTabChange={() => {}}
        values={{ name: "Item Beta" }}
        originalValues={{ name: "Item Alpha" }}
        onValueChange={onValueChange}
        onRevertField={onRevertField}
      />,
    );

    fireEvent.change(screen.getByDisplayValue("Item Beta"), { target: { value: "Item Gamma" } });
    expect(onValueChange).toHaveBeenCalledWith("name", "Item Gamma");
    fireEvent.click(screen.getByRole("button", { name: "Revert Name" }));
    expect(onRevertField).toHaveBeenCalledWith("name", "Item Alpha");
  });

  it("uses a single scroll/focus region for sections tabs and drops it when embedded", () => {
    const tabs = [
      {
        id: "details",
        label: "Details",
        contentType: "sections" as const,
        sections: spec.sections,
      },
      { id: "custom", label: "Custom", content: <p>Custom content</p> },
    ];
    const { rerender } = render(
      <RecordDetailPanel
        title="Item Alpha"
        tabs={tabs}
        activeTabId="details"
        onTabChange={() => {}}
      />,
    );

    const standalonePanel = screen.getByRole("tabpanel", { name: "Details" });
    expect(standalonePanel).toHaveAttribute("tabindex", "0");
    expect(standalonePanel).toHaveClass("overflow-y-auto");
    expect(screen.queryByRole("region")).toBeNull();

    rerender(
      <RecordDetailPanel
        embedded
        title="Item Alpha"
        tabs={tabs}
        activeTabId="details"
        onTabChange={() => {}}
      />,
    );
    const embeddedPanel = screen.getByRole("tabpanel", { name: "Details" });
    expect(embeddedPanel).not.toHaveAttribute("tabindex");
    expect(embeddedPanel).not.toHaveClass("overflow-y-auto");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("renders labeled values and collapsible sections without app semantics", () => {
    render(<RecordDetailPanel {...spec} />);
    expect(screen.getByRole("heading", { name: "Item Alpha" })).toBeVisible();
    expect(screen.getByText("Overview")).toBeVisible();
    expect(screen.getByText("Count")).toBeVisible();
    expect(screen.getByText("2")).toBeVisible();
    expect(screen.getByText("Yes")).toBeVisible();
    expect(screen.getByRole("table", { name: "Related values" })).toBeVisible();
    expect(screen.queryByText("Related values")).not.toBeInTheDocument();
    const nameTerm = screen.getByText("Name").closest("dt");
    expect(nameTerm?.parentElement?.querySelector("dd")).toHaveTextContent("Item Alpha");
  });

  it("emits each collapsible section's open state", () => {
    const onOpenChange = vi.fn();
    render(
      <RecordDetailPanel
        title="Item Alpha"
        sections={[
          {
            id: "overview",
            title: "Overview",
            defaultOpen: false,
            onOpenChange,
            items: [],
          },
        ]}
      />,
    );

    const details = screen.getByText("Overview").closest("details");
    expect(details).not.toBeNull();
    details!.open = true;
    fireEvent(details!, new Event("toggle", { bubbles: true }));
    details!.open = false;
    fireEvent(details!, new Event("toggle", { bubbles: true }));

    expect(onOpenChange).toHaveBeenNthCalledWith(1, true);
    expect(onOpenChange).toHaveBeenNthCalledWith(2, false);
  });

  it("emits opaque field ids from selectable read labels", () => {
    const onFieldSelect = vi.fn();
    render(<RecordDetailPanel {...spec} onFieldSelect={onFieldSelect} />);

    fireEvent.click(screen.getByRole("button", { name: "Name" }));

    expect(onFieldSelect).toHaveBeenCalledWith("name");
  });

  it("keeps intrinsically wide tables inside a local horizontal scroll region", () => {
    render(<RecordDetailPanel {...spec} />);
    const table = screen.getByRole("table", { name: "Related values" });
    expect(table).toHaveClass("min-w-max");
    expect(table.parentElement).toHaveClass("overflow-x-auto");
  });

  it("applies each column alignment to both its header and body cells", () => {
    render(<RecordDetailPanel {...spec} />);
    expect(screen.getByRole("columnheader", { name: "Label" })).toHaveStyle({
      textAlign: "center",
    });
    expect(screen.getByRole("cell", { name: "Item Beta" })).toHaveStyle({ textAlign: "center" });
  });

  it("emits controlled field values and action ids", () => {
    const onValueChange = vi.fn();
    const onAction = vi.fn();
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        errors={{ name: "Name is required" }}
        onValueChange={onValueChange}
        actions={[{ id: "save", label: "Save", intent: "primary" }]}
        onAction={onAction}
      />,
    );

    fireEvent.change(screen.getByDisplayValue("Item Alpha"), { target: { value: "Item Beta" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Count" }), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onValueChange).toHaveBeenCalledWith("name", "Item Beta");
    expect(onValueChange).toHaveBeenCalledWith("count", 4);
    expect(onValueChange).toHaveBeenCalledWith("enabled", false);
    expect(onAction).toHaveBeenCalledWith("save");
    expect(screen.getByRole("textbox", { name: /Name/ })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("textbox", { name: /Name/ })).toBeRequired();
    expect(screen.getByRole("checkbox", { name: /Enabled/ })).toBeRequired();
    expect(screen.getByText("Name is required")).toHaveAttribute("id");
  });

  it("renders an opt-in strong primary detail action", () => {
    render(
      <RecordDetailPanel
        {...spec}
        actions={[{ id: "save", label: "Save", intent: "primary-strong" }]}
        onAction={() => {}}
      />,
    );

    expect(screen.getByRole("button", { name: "Save" })).toHaveClass(
      "bg-[var(--color-action-primary-ink)]",
    );
  });

  it("emits optional header edit and close actions", () => {
    const onEdit = vi.fn();
    const onClose = vi.fn();
    render(<RecordDetailPanel {...spec} onEdit={onEdit} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));

    expect(onEdit).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows and emits field-level revert controls for changed draft values", () => {
    const onRevertField = vi.fn();
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        values={{ name: "Item Beta", count: 3 }}
        originalValues={{ name: "Item Alpha", count: 2 }}
        onValueChange={() => {}}
        onRevertField={onRevertField}
      />,
    );

    expect(screen.getByRole("button", { name: "Revert Name" }).parentElement).toHaveTextContent(
      "was Item Alpha",
    );
    expect(screen.getByRole("button", { name: "Revert Name" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Revert Count" })).toBeVisible();
    const dirtyDescriptionId = screen
      .getByRole("textbox", { name: /Name/ })
      .getAttribute("aria-describedby");
    expect(document.getElementById(dirtyDescriptionId ?? "")).toHaveTextContent("was Item Alpha");
    fireEvent.click(screen.getByRole("button", { name: "Revert Name" }));
    expect(onRevertField).toHaveBeenCalledWith("name", "Item Alpha");
  });

  it("keeps dirty and revert affordances around host-rendered editors", () => {
    const onRevertField = vi.fn();
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        values={{ name: "Item Beta" }}
        originalValues={{ name: "Item Alpha" }}
        onValueChange={() => {}}
        onRevertField={onRevertField}
        renderEditor={({ field }) =>
          field.id === "name" ? <div role="textbox">Custom editor</div> : undefined
        }
      />,
    );

    expect(screen.getByText("Custom editor")).toBeVisible();
    expect(screen.getByRole("button", { name: "Revert Name" }).parentElement).toHaveTextContent(
      "was Item Alpha",
    );
    fireEvent.click(screen.getByRole("button", { name: "Revert Name" }));
    expect(onRevertField).toHaveBeenCalledWith("name", "Item Alpha");
  });

  it("tells host-rendered editors when changes cannot be emitted", () => {
    const disabledStates: boolean[] = [];
    const renderEditor = ({ disabled }: { disabled: boolean }) => {
      disabledStates.push(disabled);
      return <div role="textbox">Custom editor</div>;
    };
    const { rerender } = render(
      <RecordDetailPanel {...spec} mode="edit" renderEditor={renderEditor} />,
    );
    expect(disabledStates).toContain(true);
    rerender(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        onValueChange={() => {}}
        renderEditor={renderEditor}
      />,
    );
    expect(disabledStates).toContain(false);
  });

  it("supports host renderers without adding them to the serializable spec", () => {
    render(
      <RecordDetailPanel
        {...spec}
        renderValue={(field, value) =>
          field.id === "name" ? <a href="/records/item-alpha">{String(value)}</a> : undefined
        }
      />,
    );
    expect(screen.getByRole("link", { name: "Item Alpha" })).toHaveAttribute(
      "href",
      "/records/item-alpha",
    );
  });

  it("lets a host renderer intentionally suppress a read value with null", () => {
    render(
      <RecordDetailPanel
        {...spec}
        renderValue={(field) => (field.id === "name" ? null : undefined)}
      />,
    );
    const nameTerm = screen.getByText("Name").closest("dt");
    expect(nameTerm?.parentElement?.querySelector("dd")).toBeEmptyDOMElement();
  });

  it("disables built-in editors when no change callback can receive edits", () => {
    render(<RecordDetailPanel {...spec} mode="edit" />);
    expect(screen.getByRole("textbox", { name: /Name/ })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Count" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Enabled/ })).toBeDisabled();
  });

  it("preserves an intentional controlled null instead of restoring the spec value", () => {
    render(<RecordDetailPanel {...spec} mode="edit" values={{ name: null }} />);
    expect(screen.getByRole("textbox", { name: /Name/ })).toHaveValue("");
    expect(screen.queryByRole("button", { name: /Revert Name/ })).not.toBeInTheDocument();
  });

  it("does not infer dirty state for fields omitted from a partial original snapshot", () => {
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        values={{ name: "Item Beta" }}
        originalValues={{}}
        onValueChange={() => {}}
        onRevertField={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: /Revert Name/ })).not.toBeInTheDocument();
  });

  it("uses the shared searchable listbox while preserving optional and required empty values", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const selectSpec: RecordDetailSpec = {
      title: "Selects",
      sections: [
        {
          id: "fields",
          title: "Fields",
          items: [
            {
              type: "field",
              id: "optional-choice",
              label: "Optional choice",
              value: "one",
              control: "select",
              options: [
                { value: "one", label: "One" },
                { value: "two", label: "Two" },
              ],
            },
            {
              type: "field",
              id: "required-choice",
              label: "Required choice",
              value: null,
              control: "select",
              required: true,
              options: [{ value: "one", label: "One" }],
            },
          ],
        },
      ],
    };
    render(
      <RecordDetailPanel
        {...selectSpec}
        mode="edit"
        emptyValueLabel="Choose one"
        onValueChange={onValueChange}
      />,
    );

    const optionalChoice = screen.getByRole("combobox", { name: "Optional choice" });
    expect(optionalChoice.tagName).toBe("INPUT");
    await user.click(optionalChoice);
    expect(screen.getByRole("option", { name: "Two" })).toBeVisible();
    await user.click(screen.getByRole("option", { name: "Choose one" }));
    expect(onValueChange).toHaveBeenCalledWith("optional-choice", null);

    const requiredChoice = screen.getByRole("combobox", { name: /Required choice/ });
    await user.click(requiredChoice);
    expect(screen.getByRole("option", { name: "Choose one" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.type(requiredChoice, "unmatched search");
    expect(requiredChoice).toBeInvalid();
  });

  it("restores the controlled select label when a search is abandoned", async () => {
    const user = userEvent.setup();
    const selectSpec: RecordDetailSpec = {
      title: "Select",
      sections: [
        {
          id: "fields",
          title: "Fields",
          items: [
            {
              type: "field",
              id: "choice",
              label: "Choice",
              value: "one",
              control: "select",
              options: [
                { value: "one", label: "One" },
                { value: "two", label: "Two" },
              ],
            },
          ],
        },
      ],
    };
    render(<RecordDetailPanel {...selectSpec} mode="edit" onValueChange={() => {}} />);

    const choice = screen.getByRole("combobox", { name: "Choice" });
    await user.clear(choice);
    await user.type(choice, "unselected text");
    await user.tab();

    expect(choice).toHaveValue("One");

    await user.click(choice);
    await user.clear(choice);
    await user.type(choice, "another draft");
    await user.keyboard("{Escape}");

    expect(choice).toHaveValue("One");
  });

  it("waits for a controlled value update before displaying a selected option", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const selectSpec: RecordDetailSpec = {
      title: "Select",
      sections: [
        {
          id: "fields",
          title: "Fields",
          items: [
            {
              type: "field",
              id: "choice",
              label: "Choice",
              value: "one",
              control: "select",
              options: [
                { value: "one", label: "One" },
                { value: "two", label: "Two" },
              ],
            },
          ],
        },
      ],
    };
    const { rerender } = render(
      <RecordDetailPanel {...selectSpec} mode="edit" onValueChange={onValueChange} />,
    );
    const choice = screen.getByRole("combobox", { name: "Choice" });

    await user.click(choice);
    await user.click(screen.getByRole("option", { name: "Two" }));
    expect(onValueChange).toHaveBeenCalledWith("choice", "two");
    expect(choice).toHaveValue("One");

    rerender(
      <RecordDetailPanel
        {...selectSpec}
        mode="edit"
        values={{ choice: "two" }}
        onValueChange={onValueChange}
      />,
    );
    expect(choice).toHaveValue("Two");
  });

  it("resyncs the select query when the controlled value changes without changing the label", async () => {
    const user = userEvent.setup();
    const selectSpec: RecordDetailSpec = {
      title: "Select",
      sections: [
        {
          id: "fields",
          title: "Fields",
          items: [
            {
              type: "field",
              id: "choice",
              label: "Choice",
              value: "first",
              control: "select",
              options: [
                { value: "first", label: "Shared" },
                { value: "second", label: "Shared" },
              ],
            },
          ],
        },
      ],
    };
    const { rerender } = render(
      <RecordDetailPanel
        {...selectSpec}
        mode="edit"
        values={{ choice: "first" }}
        onValueChange={() => {}}
      />,
    );
    const choice = screen.getByRole("combobox", { name: "Choice" });
    await user.clear(choice);
    await user.type(choice, "stale filter");

    rerender(
      <RecordDetailPanel
        {...selectSpec}
        mode="edit"
        values={{ choice: "second" }}
        onValueChange={() => {}}
      />,
    );
    expect(choice).toHaveValue("Shared");
  });

  it("consumes Escape when dismissing or abandoning a select inside Sheet without closing the Sheet", async () => {
    const user = userEvent.setup();
    const onSheetClose = vi.fn();
    const selectSpec: RecordDetailSpec = {
      title: "Select",
      sections: [
        {
          id: "fields",
          title: "Fields",
          items: [
            {
              type: "field",
              id: "choice",
              label: "Choice",
              value: "one",
              control: "select",
              options: [
                { value: "one", label: "One" },
                { value: "two", label: "Two" },
              ],
            },
          ],
        },
      ],
    };
    render(
      <Sheet open title="Inspect record" onClose={onSheetClose}>
        <RecordDetailPanel {...selectSpec} mode="edit" onValueChange={() => {}} />
      </Sheet>,
    );

    const choice = screen.getByRole("combobox", { name: "Choice" });
    await user.click(choice);
    expect(choice).toHaveAttribute("aria-expanded", "true");
    await user.clear(choice);
    await user.type(choice, "tw");
    await user.keyboard("{Escape}");

    expect(onSheetClose).not.toHaveBeenCalled();
    expect(choice).toHaveAttribute("aria-expanded", "false");
    expect(choice).toHaveValue("One");

    // Re-opening without typing and pressing Escape closes only the popup, not Sheet.
    await user.click(choice);
    expect(choice).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(onSheetClose).not.toHaveBeenCalled();
    expect(choice).toHaveAttribute("aria-expanded", "false");

    // Re-opening and Tabbing to the Clear search button still closes only the popup on Escape.
    await user.click(choice);
    expect(choice).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(screen.getByRole("button", { name: "Clear search" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onSheetClose).not.toHaveBeenCalled();
    expect(choice).toHaveAttribute("aria-expanded", "false");

    // A subsequent Escape while popup and search are already idle closes Sheet.
    await user.keyboard("{Escape}");
    expect(onSheetClose).toHaveBeenCalledWith("escape");
  });

  it("treats an empty string controlled value as invalid for required selects", () => {
    const requiredSelectSpec: RecordDetailSpec = {
      title: "Select",
      sections: [
        {
          id: "fields",
          title: "Fields",
          items: [
            {
              type: "field",
              id: "choice",
              label: "Choice",
              value: "",
              control: "select",
              required: true,
              options: [
                { value: "one", label: "One" },
                { value: "two", label: "Two" },
              ],
            },
          ],
        },
      ],
    };
    render(<RecordDetailPanel {...requiredSelectSpec} mode="edit" onValueChange={() => {}} />);
    const choice = screen.getByRole("combobox", { name: "Choice" });
    expect(choice).toHaveAttribute("aria-required", "true");
    expect(choice).toBeInvalid();
  });

  it("preserves invalid number drafts and emits only empty or valid parsed values", () => {
    const onValueChange = vi.fn();
    render(<RecordDetailPanel {...spec} mode="edit" onValueChange={onValueChange} />);
    const count = screen.getByRole("textbox", { name: "Count" });

    fireEvent.change(count, { target: { value: "1e" } });
    expect(count).toHaveValue("1e");
    expect(onValueChange).not.toHaveBeenCalledWith("count", expect.anything());
    fireEvent.change(count, { target: { value: "1.5" } });
    expect(onValueChange).toHaveBeenCalledWith("count", 1.5);
    fireEvent.change(count, { target: { value: "" } });
    expect(onValueChange).toHaveBeenCalledWith("count", null);
  });

  it("uses the configured empty label for previous null values", () => {
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        emptyValueLabel="—"
        values={{ name: "Item Beta" }}
        originalValues={{ name: null }}
        onValueChange={() => {}}
        onRevertField={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Revert Name" }).parentElement).toHaveTextContent(
      "was —",
    );
  });
});

describe("RecordDetailPanel read-mode change cues", () => {
  it("shows what a changed value was, and nothing for unchanged or unlisted fields", () => {
    render(
      <RecordDetailPanel
        {...spec}
        mode="read"
        values={{ name: "Item Beta", count: 2 }}
        originalValues={{ name: "Item Alpha", count: 2 }}
      />,
    );
    const name = document.querySelector("[data-field-id='name']")!;
    expect(name).toHaveTextContent("Item Betawas Item Alpha");
    expect(name.querySelector("[data-previous-value]")).toHaveTextContent("was Item Alpha");
    expect(document.querySelector("[data-field-id='count'] [data-previous-value]")).toBeNull();
    expect(document.querySelector("[data-field-id='enabled'] [data-previous-value]")).toBeNull();
  });

  it("labels the previous value with the host's formatter and shows host field notes", () => {
    render(
      <RecordDetailPanel
        {...spec}
        mode="read"
        values={{ name: "Item Beta" }}
        originalValues={{ name: null }}
        emptyValueLabel="—"
        fieldNotes={{ name: <span data-note>by Group A</span>, count: "in Segment 1" }}
        previousValueLabel={(field, value) => `${field.label}: ${value ?? "empty"}`}
      />,
    );
    expect(document.querySelector("[data-field-id='name']")).toHaveTextContent(
      "Item Betaby Group Awas Name: empty",
    );
    // A note alone, with no change.
    const count = document.querySelector("[data-field-id='count']")!;
    expect(count).toHaveTextContent("2in Segment 1");
    expect(count.querySelector("[data-previous-value]")).toBeNull();
  });

  it("compares by value, so an equal rebuilt value shows no change", () => {
    // Hosts may hand structured values through at runtime; the same value in a
    // new object, with keys in another order, is not a change.
    const amount = { amount: "10", currency: "EUR" } as unknown as string;
    const same = { currency: "EUR", amount: "10" } as unknown as string;
    const other = { amount: "12", currency: "EUR" } as unknown as string;
    render(
      <RecordDetailPanel
        {...spec}
        mode="read"
        values={{ name: amount, count: other }}
        originalValues={{ name: same, count: amount }}
        renderValue={() => "value"}
        previousValueLabel={() => "before"}
      />,
    );
    expect(document.querySelector("[data-field-id='name'] [data-previous-value]")).toBeNull();
    expect(
      document.querySelector("[data-field-id='count'] [data-previous-value]"),
    ).toHaveTextContent("was before");
  });

  it("keeps edit mode's previous-value notice instead of the read cue", () => {
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        values={{ name: "Item Beta" }}
        originalValues={{ name: "Item Alpha" }}
        onValueChange={vi.fn()}
        onRevertField={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Revert Name" }).parentElement).toHaveTextContent(
      "was Item Alpha",
    );
    expect(document.querySelector("[data-previous-value]")).toBeNull();
  });

  it("does not mark an edit field dirty when a rebuilt value equals its original", () => {
    render(
      <RecordDetailPanel
        {...spec}
        mode="edit"
        values={{ name: "Item Alpha", count: { amount: "2" } as never }}
        originalValues={{ name: "Item Alpha", count: { amount: "2" } as never }}
        onValueChange={vi.fn()}
        onRevertField={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Revert/ })).toBeNull();
  });
});

describe("record_detail composition spec", () => {
  it("validates bounded agent-safe tab content and requires the active id to match", () => {
    const validated = validateRecordDetailSpec({
      title: spec.title,
      tabs: [
        { id: "summary", label: "Summary" },
        { id: "activity", label: "Activity" },
      ],
      tabSections: spec.sections.map((section) => ({ ...section, tabId: "summary" })),
      activeTabId: "activity",
    });
    expect(validated.activeTabId).toBe("activity");
    expect(() =>
      validateRecordDetailSpec({
        title: spec.title,
        tabs: [{ id: "summary", label: "Summary" }],
        tabSections: [],
        activeTabId: "missing",
      }),
    ).toThrow("activeTabId must match a configured tab");
  });

  it("lets a serialized tab composition switch locally without executable actions", () => {
    render(
      compositionRegistry.render(
        {
          type: "record_detail",
          config: {
            title: "Item Alpha",
            tabs: [
              { id: "summary", label: "Summary" },
              { id: "activity", label: "Activity" },
            ],
            tabSections: [
              ...spec.sections.map((section) => ({ ...section, tabId: "summary" })),
              {
                tabId: "activity",
                id: "activity-section",
                title: "Recent activity",
                items: [{ type: "note", id: "activity-note", body: "A value changed." }],
              },
            ],
          },
        },
        "agent",
      ),
    );
    expect(screen.getByText("Overview")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    expect(screen.queryByText("Overview")).not.toBeInTheDocument();
    expect(screen.getByText("Recent activity")).toBeVisible();
  });

  it("keeps a useful serialized tabbed field spec within the depth-eight agent limit", () => {
    expect(() =>
      compositionRegistry.render(
        {
          type: "record_detail",
          config: {
            title: "Item Alpha",
            tabs: [{ id: "details", label: "Details" }],
            tabSections: [
              {
                tabId: "details",
                id: "overview",
                title: "Overview",
                items: [
                  {
                    type: "field",
                    id: "category",
                    label: "Category",
                    control: "select",
                    value: "group-a",
                    options: [{ value: "group-a", label: "Group A" }],
                  },
                ],
              },
            ],
          },
        },
        "agent",
      ),
    ).not.toThrow();
  });

  it("rejects mixed, empty, excessive, and unsupported tab shapes", () => {
    const tab = {
      id: "summary",
      label: "Summary",
    };
    expect(() => validateRecordDetailSpec({ ...spec, tabs: [tab], tabSections: [] })).toThrow(
      "must define sections or tabs, not both",
    );
    expect(() => validateRecordDetailSpec({ title: "Item", tabs: [], tabSections: [] })).toThrow(
      "tabs must not be empty",
    );
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: Array.from({ length: 9 }, (_, index) => ({ ...tab, id: `tab-${index}` })),
        tabSections: [],
      }),
    ).toThrow("tabs must contain at most 8 tabs");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [{ ...tab, content: "unsafe" }],
        tabSections: [],
      }),
    ).toThrow("content is not supported");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [tab],
        tabSections: [{ tabId: "missing", id: "one", title: "One", items: [] }],
      }),
    ).toThrow("tabId must match a configured tab");
  });

  it("caps aggregate sections, items, and table cells across tabs", () => {
    const makeTab = (id = "tab") => ({ id, label: id });
    const assignTab = (sections: unknown[], tabId: string) =>
      sections.map((section) => ({ ...(section as object), tabId }));
    const makeSection = (id: string, items: unknown[] = []) => ({ id, title: id, items });
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [makeTab("first"), makeTab("second")],
        tabSections: [
          ...assignTab(
            Array.from({ length: 17 }, (_, index) => makeSection(`first-section-${index}`)),
            "first",
          ),
          ...assignTab(
            Array.from({ length: 16 }, (_, index) => makeSection(`second-section-${index}`)),
            "second",
          ),
        ],
      }),
    ).toThrow("at most 32 sections in aggregate");

    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [makeTab("first"), makeTab("second")],
        tabSections: [
          ...assignTab(
            [
              makeSection(
                "first-items",
                Array.from({ length: 101 }, (_, index) => ({
                  type: "note",
                  id: `first-note-${index}`,
                  body: "Note",
                })),
              ),
            ],
            "first",
          ),
          ...assignTab(
            [
              makeSection(
                "second-items",
                Array.from({ length: 100 }, (_, index) => ({
                  type: "note",
                  id: `second-note-${index}`,
                  body: "Note",
                })),
              ),
            ],
            "second",
          ),
        ],
      }),
    ).toThrow("at most 200 section items in aggregate");

    const makeTable = (id: string, rowCount: number) => ({
      type: "table",
      id,
      columns: Array.from({ length: 100 }, (_, index) => ({
        id: `column-${index}`,
        label: `Column ${index}`,
      })),
      rows: Array.from({ length: rowCount }, () => ({})),
    });
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [makeTab("first"), makeTab("second")],
        tabSections: [
          ...assignTab(
            [makeSection("first-table-section", [makeTable("first-table", 51)])],
            "first",
          ),
          ...assignTab(
            [makeSection("second-table-section", [makeTable("second-table", 50)])],
            "second",
          ),
        ],
      }),
    ).toThrow("at most 10000 cells in aggregate");
  });

  it("scopes section ids to their tab", () => {
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [
          { id: "summary", label: "Summary" },
          { id: "activity", label: "Activity" },
        ],
        tabSections: [
          { tabId: "summary", id: "overview", title: "Overview", items: [] },
          { tabId: "activity", id: "overview", title: "Overview", items: [] },
        ],
      }),
    ).not.toThrow();

    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        tabs: [{ id: "summary", label: "Summary" }],
        tabSections: [
          { tabId: "summary", id: "overview", title: "Overview", items: [] },
          { tabId: "summary", id: "overview", title: "Overview", items: [] },
        ],
      }),
    ).toThrow("record_detail.tabSections for tab summary ids must be unique");
  });

  it("validates and renders the supported agent-safe vocabulary", () => {
    const validated = validateRecordDetailSpec({
      ...spec,
      sections: [
        ...spec.sections,
        {
          id: "related",
          title: "Related",
          items: [
            {
              type: "table",
              id: "table",
              columns: [{ id: "label", label: "Label" }],
              rows: [{ label: "Item Beta" }],
            },
            { type: "note", id: "note", body: "Check this value.", tone: "info" },
          ],
        },
      ],
    });
    expect(validated.sections).toHaveLength(2);
    expect(() =>
      compositionRegistry.render({ type: "record_detail", config: validated }, "agent"),
    ).not.toThrow();
  });

  it("rejects unknown blocks, non-serializable values, and invalid select options", () => {
    expect(() => validateRecordDetailSpec({ ...spec, emptyValueLable: "—" })).toThrow(
      "record_detail.config.emptyValueLable is not supported",
    );
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [{ id: "one", title: "One", items: [{ type: "custom", id: "x" }] }],
      }),
    ).toThrow("type must be field, table, or note");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [{ type: "field", id: "x", label: "X", value: { unsafe: true } }],
          },
        ],
      }),
    ).toThrow("finite serializable value");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [{ type: "field", id: "x", label: "X", control: "select", options: [] }],
          },
        ],
      }),
    ).toThrow("options must not be empty");
  });

  it("rejects section subtitles and visual table titles", () => {
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [{ id: "one", title: "One", description: "Subtitle", items: [] }],
      }),
    ).toThrow("record_detail.sections[0].description is not supported");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [{ id: "one", title: "One", onOpenChange: vi.fn(), items: [] }],
      }),
    ).toThrow("record_detail.sections[0].onOpenChange is not supported");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [{ type: "table", id: "table", label: "Title", columns: [], rows: [] }],
          },
        ],
      }),
    ).toThrow("record_detail.sections[0].items[0].label is not supported");
  });

  it("rejects values that do not match their declared controls", () => {
    const withField = (field: Record<string, unknown>) => ({
      title: "Item",
      sections: [
        {
          id: "one",
          title: "One",
          items: [{ type: "field", id: "x", label: "X", ...field }],
        },
      ],
    });
    expect(() =>
      validateRecordDetailSpec(withField({ control: "checkbox", value: "false" })),
    ).toThrow("must be a boolean for a checkbox control");
    expect(() => validateRecordDetailSpec(withField({ control: "number", value: "12" }))).toThrow(
      "must be a number for a number control",
    );
    expect(() =>
      validateRecordDetailSpec(
        withField({
          control: "select",
          value: "missing",
          options: [{ value: "present", label: "Present" }],
        }),
      ),
    ).toThrow("must match an option for a select control");
  });

  it("rejects present invalid optional values instead of applying defaults", () => {
    expect(() =>
      validateRecordDetailSpec({ title: "Item", emptyValueLabel: false, sections: [] }),
    ).toThrow("record_detail.emptyValueLabel must be a non-empty string");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [{ id: "one", title: "One", collapsible: "false", items: [] }],
      }),
    ).toThrow("record_detail.sections[0].collapsible must be a boolean");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [{ type: "field", id: "x", label: "X", disabled: "true" }],
          },
        ],
      }),
    ).toThrow("record_detail.sections[0].items[0].disabled must be a boolean");
  });

  it("rejects repeated section and item identities", () => {
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          { id: "duplicate", title: "One", items: [] },
          { id: "duplicate", title: "Two", items: [] },
        ],
      }),
    ).toThrow("record_detail.sections ids must be unique: duplicate");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [{ type: "field", id: "duplicate", label: "One" }],
          },
          {
            id: "two",
            title: "Two",
            items: [{ type: "field", id: "duplicate", label: "Two" }],
          },
        ],
      }),
    ).toThrow("record_detail section items ids must be unique: duplicate");
  });

  it("rejects duplicate identities in nested select and table vocabularies", () => {
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [
              {
                type: "field",
                id: "choice",
                label: "Choice",
                control: "select",
                options: [
                  { value: "same", label: "One" },
                  { value: "same", label: "Two" },
                ],
              },
            ],
          },
        ],
      }),
    ).toThrow("options values must be unique: same");
    expect(() =>
      validateRecordDetailSpec({
        title: "Item",
        sections: [
          {
            id: "one",
            title: "One",
            items: [
              {
                type: "table",
                id: "table",
                columns: [
                  { id: "same", label: "One" },
                  { id: "same", label: "Two" },
                ],
                rows: [],
              },
            ],
          },
        ],
      }),
    ).toThrow("data_table.columns ids must be unique: same");
  });
});

describe("RecordDetailPanel embedded", () => {
  const sections = [
    {
      id: "details",
      title: "Details",
      collapsible: false,
      hideTitle: true,
      items: [{ type: "field" as const, id: "budget", label: "Budget" }],
    },
  ];

  it("renders only its fields inside a host that names the record", () => {
    render(
      <RecordDetailPanel
        embedded
        title="Customer portal"
        sections={sections}
        values={{ budget: "95,000" }}
        originalValues={{ budget: "145,000" }}
        fieldNotes={{ budget: <span data-note>agent</span> }}
        onClose={() => {}}
      />,
    );
    const panel = screen.getByRole("article", { name: "Customer portal" });
    expect(panel.querySelector("h2, h3, header")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close panel" })).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
    const budget = panel.querySelector("[data-field-id='budget']")!;
    expect(budget.textContent).toMatch(/95,000.*agent.*was 145,000/u);
  });

  it("keeps its header and section headings when not embedded", () => {
    render(
      <RecordDetailPanel
        title="Customer portal"
        sections={sections.map(({ hideTitle: _hidden, ...section }) => section)}
        values={{ budget: "95,000" }}
      />,
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Customer portal");
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Details");
  });
});
