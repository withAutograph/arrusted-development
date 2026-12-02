// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AppWorkspace } from "../AppWorkspace";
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
  });
});
