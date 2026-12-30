// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AsOfDatePill } from "../../../components/as-of-date-pill";
import { AppWorkspace } from "../AppWorkspace";
import { DashboardWorkspace } from "../DashboardWorkspace";
import { ListWorkspace, ListWorkspaceComposition } from "../ListWorkspace";
import { ReviewWorkspace, ReviewWorkspaceComposition } from "../ReviewWorkspace";
import {
  validateDashboardWorkspaceSpec,
  validateListWorkspaceSpec,
  validateReviewWorkspaceSpec,
} from "../workspaces.validation";

afterEach(cleanup);

const detail = {
  title: "Item Alpha",
  sections: [
    {
      id: "summary",
      title: "Summary",
      items: [{ type: "field" as const, id: "owner", label: "Owner", value: "Casey" }],
    },
  ],
};

describe("workspace templates", () => {
  it("renders accessible workspace navigation and resource states", () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <AppWorkspace
        title="Plans"
        navigation={[{ id: "plans", label: "Plans", href: "#plans", current: true }]}
        resourceState={{ status: "loading" }}
      />,
    );
    expect(screen.getByRole("navigation", { name: "Workspace navigation" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Plans" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "Plans" }).closest("header")).toHaveClass(
      "flex-col",
      "items-stretch",
      "sm:flex-row",
      "sm:items-end",
    );
    expect(screen.getByRole("heading", { name: "Plans" }).closest("header")).not.toHaveClass(
      "items-end",
    );
    expect(screen.getByText("Loading workspace").closest("section")).toHaveAttribute(
      "aria-busy",
      "true",
    );

    rerender(
      <AppWorkspace
        title="Plans"
        resourceState={{ status: "error", description: "Try once more.", onRetry }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("lets an app route workspace links and add navigation slots", () => {
    const { rerender } = render(
      <AppWorkspace
        title="Open plans"
        navigationLabel="Planning"
        navigation={[
          { id: "open", href: "/plans/open", label: "Open", current: true },
          { id: "closed", href: "/plans/closed", label: "Closed" },
        ]}
        renderLink={(props) => <a {...props} data-router-link="" />}
        navigationStart={<strong>Plans</strong>}
        navigationEnd={<button type="button">Account</button>}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "Planning" });
    const open = screen.getByRole("link", { name: "Open" });
    const closed = screen.getByRole("link", { name: "Closed" });
    expect(open).toHaveAttribute("data-router-link");
    expect(open).toHaveAttribute("href", "/plans/open");
    expect(open).toHaveAttribute("aria-current", "page");
    expect(open).toHaveClass("border-[var(--color-action-primary)]");
    expect(closed).toHaveAttribute("href", "/plans/closed");
    expect(closed).not.toHaveAttribute("aria-current");
    expect(nav).toHaveTextContent("PlansOpenClosedAccount");
    expect(nav).toContainElement(screen.getByRole("button", { name: "Account" }));

    rerender(<AppWorkspace title="Open plans" navigationEnd={<a href="/account">Account</a>} />);
    expect(screen.getByRole("navigation")).toContainElement(
      screen.getByRole("link", { name: "Account" }),
    );
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("puts app context between the navigation and end slot, and in a sheet on small screens", async () => {
    // jsdom applies no CSS, so both the inline controls and the summary button are present.
    const user = userEvent.setup();
    function App() {
      const [asOf, setAsOf] = useState("2025-11-10");
      return (
        <AppWorkspace
          title="Holdings"
          navigation={[{ id: "holdings", label: "Holdings", href: "#holdings", current: true }]}
          context={
            <AsOfDatePill
              value={asOf}
              onValueChange={setAsOf}
              today={() => "2025-11-10"}
              granularity="quarter"
              stepping
            />
          }
          contextLabel="Reporting context"
          contextSummary={`2 owners · ${asOf}`}
          navigationEnd={<button type="button">Account</button>}
        />
      );
    }
    render(<App />);
    const group = screen.getByRole("group", { name: "Reporting context" });
    const chip = screen.getByRole("button", { name: "Reporting context: 2 owners · 2025-11-10" });
    await user.tab();
    expect(screen.getByRole("link", { name: "Holdings" })).toHaveFocus();
    await user.tab();
    expect(group).toContainElement(document.activeElement as HTMLElement);
    chip.focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Account" })).toHaveFocus();

    chip.focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("dialog", { name: "Reporting context" });
    expect(group).toBeEmptyDOMElement();
    expect(sheet).toContainElement(screen.getByRole("button", { name: "Previous quarter" }));
    await user.click(screen.getByRole("button", { name: "Previous quarter" }));
    expect(chip).toHaveAccessibleName("Reporting context: 2 owners · 2025-09-30");

    // Escape closes the date popover first, then the sheet.
    await user.click(screen.getByRole("button", { name: "As of: Q3 2025" }));
    expect(screen.getByRole("dialog", { name: "As of date" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "As of date" })).not.toBeInTheDocument();
    expect(sheet).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(sheet).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
    expect(group).toContainElement(screen.getByRole("button", { name: "As of: Q3 2025" }));
  });

  it("publishes the measured header height", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height: 49,
    } as DOMRect);
    const { rerender } = render(<AppWorkspace title="Plans" context={<span>Owners</span>} />);
    const root = screen.getByRole("main");
    expect(root.style.getPropertyValue("--app-workspace-header-height")).toBe("49px");
    rerender(<AppWorkspace title="Plans" />);
    expect(root.style.getPropertyValue("--app-workspace-header-height")).toBe("0px");
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  it("emits controlled review queue selection", () => {
    const onSelectedItemChange = vi.fn();
    render(
      <ReviewWorkspace
        title="Review"
        queue={[
          { id: "alpha", label: "Item Alpha" },
          { id: "beta", label: "Item Beta", status: { label: "Ready", tone: "success" } },
        ]}
        selectedItemId="alpha"
        onSelectedItemChange={onSelectedItemChange}
        detail={detail}
      />,
    );
    expect(screen.getByRole("button", { name: "Item Alpha" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: /Item Beta/ }));
    expect(onSelectedItemChange).toHaveBeenCalledWith("beta");
  });

  it("uses the existing data table composition for serialized lists", () => {
    render(
      <ListWorkspaceComposition
        spec={{
          type: "list_workspace",
          config: {
            title: "Plans",
            table: {
              ariaLabel: "Plans table",
              columns: [{ id: "name", label: "Name" }],
              rows: [{ name: "Item Alpha" }],
            },
          },
        }}
      />,
    );
    expect(screen.getByRole("table", { name: "Plans table" })).toBeVisible();
  });

  it("accepts a trusted controlled table slot without a serialized table", () => {
    render(
      <ListWorkspace
        title="Plans"
        table={{ columns: [{ id: "name", label: "Name" }], rows: [] }}
        tableSlot={<button type="button">Filter plans</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Filter plans" })).toBeVisible();
  });

  it("renders a serialized review queue without inert controls", () => {
    render(
      <ReviewWorkspaceComposition
        spec={{
          type: "review_workspace",
          config: {
            title: "Review",
            queue: [{ id: "alpha", label: "Item Alpha" }],
            selectedItemId: "alpha",
            detail,
          },
        }}
      />,
    );
    expect(screen.queryByRole("button", { name: "Item Alpha" })).not.toBeInTheDocument();
    expect(screen.getByText("Item Alpha", { selector: "nav span" })).toBeVisible();
  });

  it("composes RecordListDetailLayout in ReviewWorkspace for constrained Back navigation", () => {
    render(
      <ReviewWorkspace
        title="Review"
        queueLabel="Review queue"
        queue={[
          { id: "alpha", label: "Item Alpha" },
          { id: "beta", label: "Item Beta" },
        ]}
        selectedItemId="alpha"
        onSelectedItemChange={() => undefined}
        detail={detail}
      />,
    );
    const back = screen.getByRole("button", { name: "Review queue" });
    expect(back.parentElement).toHaveClass("@3xl/record-list-detail:hidden");
    fireEvent.click(back);
    expect(screen.getByRole("button", { name: "Item Alpha" })).toHaveFocus();
  });

  it("renders DashboardWorkspace through shared PageSections including explicit sections", () => {
    render(
      <DashboardWorkspace
        title="Overview"
        kpis={{ items: [{ id: "active", label: "Active", value: "24" }] }}
        sections={[
          {
            id: "notice",
            span: "half",
            type: "banner",
            config: { tone: "info", title: "Numbers include pending items" },
          },
          {
            id: "facts",
            span: "half",
            type: "description_list",
            title: "Summary",
            config: {
              layout: "stacked",
              columns: 1,
              items: [{ id: "owner", label: "Owner", value: "Group A" }],
            },
          },
        ]}
      />,
    );
    expect(document.querySelector("[data-page-sections]")).not.toBeNull();
    expect(screen.getByText("Numbers include pending items")).toBeVisible();
    expect(screen.getByText("Group A")).toBeVisible();
  });

  it("retains unbucketed items in Needs you when a review queue mixes bucketed and unbucketed items", () => {
    render(
      <ReviewWorkspace
        title="Decision Inbox"
        queue={[
          { id: "a", label: "Unbucketed item" },
          { id: "b", label: "Explicit needs you", bucket: "needs_you" },
          { id: "c", label: "Closed item", bucket: "closed" },
        ]}
        selectedItemId="a"
        onSelectedItemChange={() => {}}
        detail={detail}
      />,
    );

    expect(screen.getByRole("button", { name: /Unbucketed item/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /Explicit needs you/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Closed item/ })).toBeNull();
    expect(screen.getByRole("tab", { name: /Needs you/ }).textContent).toContain("2");
  });

  it("initializes and syncs the uncontrolled bucket to match selectedItemId", () => {
    const queue = [
      { id: "a", label: "Pending item", bucket: "needs_you" as const },
      { id: "b", label: "In progress item", bucket: "in_progress" as const },
      { id: "c", label: "Closed item", bucket: "closed" as const },
    ];
    const { rerender } = render(
      <ReviewWorkspace
        title="Decision Inbox"
        queue={queue}
        selectedItemId="c"
        onSelectedItemChange={() => {}}
        detail={detail}
      />,
    );

    expect(screen.getByRole("tab", { name: /Closed/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: /Closed item/ })).toBeVisible();

    rerender(
      <ReviewWorkspace
        title="Decision Inbox"
        queue={queue}
        selectedItemId="b"
        onSelectedItemChange={() => {}}
        detail={detail}
      />,
    );

    expect(screen.getByRole("tab", { name: /In progress/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("button", { name: /In progress item/ })).toBeVisible();

    // Selecting an unbucketed item in a mixed queue switches back to Needs you
    const mixedQueue = [
      { id: "u", label: "Unbucketed item" },
      { id: "c", label: "Closed item", bucket: "closed" as const },
    ];
    rerender(
      <ReviewWorkspace
        title="Decision Inbox"
        queue={mixedQueue}
        selectedItemId="c"
        onSelectedItemChange={() => {}}
        detail={detail}
      />,
    );
    expect(screen.getByRole("tab", { name: /Closed/ })).toHaveAttribute("aria-selected", "true");

    rerender(
      <ReviewWorkspace
        title="Decision Inbox"
        queue={mixedQueue}
        selectedItemId="u"
        onSelectedItemChange={() => {}}
        detail={detail}
      />,
    );
    expect(screen.getByRole("tab", { name: /Needs you/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: /Unbucketed item/ })).toBeVisible();
  });
});

describe("workspace spec validation", () => {
  it("delegates nested list and detail validation", () => {
    expect(
      validateListWorkspaceSpec({
        title: "Plans",
        table: { columns: [{ id: "name", label: "Name" }], rows: [] },
      }).table.emptyLabel,
    ).toBe("No rows.");

    expect(
      validateReviewWorkspaceSpec({
        title: "Review",
        queue: [{ id: "alpha", label: "Item Alpha" }],
        selectedItemId: "alpha",
        detail,
      }).detail.title,
    ).toBe("Item Alpha");
  });

  it("rejects invalid controlled selection and invalid nested charts", () => {
    expect(() =>
      validateReviewWorkspaceSpec({
        title: "Review",
        queue: [{ id: "alpha", label: "Item Alpha" }],
        selectedItemId: "missing",
        detail,
      }),
    ).toThrow("must match a queue item");

    expect(() =>
      validateDashboardWorkspaceSpec({
        title: "Overview",
        charts: [{ id: "coverage", chart: { family: "unknown", data: [] } }],
      }),
    ).toThrow("chart.family is unsupported");

    expect(() =>
      validateDashboardWorkspaceSpec({
        title: "Overview",
        charts: [
          { id: "dup", chart: { family: "breakdown", data: [{ id: "a", label: "A", value: 1 }] } },
          { id: "dup", chart: { family: "breakdown", data: [{ id: "b", label: "B", value: 2 }] } },
        ],
      }),
    ).toThrow("dashboard_workspace.charts ids must be unique: dup");
  });
});
