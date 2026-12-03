// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { RecordBreadcrumbs } from "../RecordBreadcrumbs";
import { RelatedRecords } from "../RelatedRecords";
import {
  openRelation,
  RelationNavigator,
  RelationNavigatorComposition,
  resolveRelationPath,
  type RelationRecord,
} from "../RelationNavigator";
import { graph } from "./fixtures";

afterEach(cleanup);

const records: RelationRecord[] = graph.records;
const index = new Map(records.map((record) => [record.id, record]));

function topPanel() {
  const panel = document.querySelector<HTMLElement>("[data-record-stack-top]");
  if (!panel) throw new Error("no top panel");
  return panel;
}

function openLink(name: RegExp) {
  return within(topPanel()).getByRole("button", { name });
}

function crumbTitles() {
  const nav = screen.getByRole("navigation", { name: "Record path" });
  return within(nav)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

describe("path helpers", () => {
  it("cuts the path back when a record is already on it", () => {
    expect(openRelation(["a", "b"], 1, "c")).toEqual(["a", "b", "c"]);
    expect(openRelation(["a", "b"], 1, "a")).toEqual(["a"]);
    expect(openRelation(["a", "b", "c"], 0, "d")).toEqual(["a", "d"]);
  });

  it("keeps only the valid start of an outside path", () => {
    expect(resolveRelationPath(undefined, "group-a", index)).toEqual(["group-a"]);
    expect(resolveRelationPath(["item-alpha"], "group-a", index)).toEqual(["group-a"]);
    expect(
      resolveRelationPath(["group-a", "item-alpha", "missing", "tier-1"], "group-a", index),
    ).toEqual(["group-a", "item-alpha"]);
    expect(resolveRelationPath(["group-a", "tier-1"], "group-a", index)).toEqual(["group-a"]);
    expect(resolveRelationPath(["group-a", "item-alpha", "group-a"], "group-a", index)).toEqual([
      "group-a",
      "item-alpha",
    ]);
  });
});

describe("RelationNavigator", () => {
  it("opens a related record, moves focus to its heading and announces it", async () => {
    const user = userEvent.setup();
    render(<RelationNavigator records={records} rootId="group-a" />);
    expect(screen.getByRole("heading", { level: 2, name: "Group A" })).toBeInTheDocument();

    await user.click(openLink(/Item Alpha/));
    const heading = screen.getByRole("heading", { level: 2, name: "Item Alpha" });
    expect(heading).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Opened Item Alpha");
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha"]);
    // The link to the open record is marked in the parent panel.
    const parent = document.querySelector<HTMLElement>('[data-record-stack-panel="group-a"]');
    expect(
      within(parent as HTMLElement).getByRole("button", { name: /Item Alpha/ }),
    ).toHaveAttribute("aria-current", "true");
  });

  it("closes the top panel with Escape and returns focus to the opening link", async () => {
    const user = userEvent.setup();
    render(<RelationNavigator records={records} rootId="group-a" />);
    await user.click(openLink(/Item Alpha/));
    await user.click(openLink(/Tier 1/));
    expect(screen.getByRole("heading", { level: 2, name: "Tier 1" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("heading", { level: 2, name: "Tier 1" })).not.toBeInTheDocument();
    expect(openLink(/Tier 1/)).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Returned to Item Alpha");

    await user.keyboard("{Escape}");
    expect(openLink(/Item Alpha/)).toHaveFocus();
    // The root panel stays open.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("heading", { level: 2, name: "Group A" })).toBeInTheDocument();
  });

  it("returns through a spine, a crumb and the close button", async () => {
    const user = userEvent.setup();
    render(<RelationNavigator records={records} rootId="group-a" />);
    await user.click(openLink(/Item Alpha/));
    await user.click(openLink(/Tier 1/));
    await user.click(openLink(/Item Beta/));
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha", "Tier 1", "Item Beta"]);

    await user.click(screen.getByRole("button", { name: "Return to Item Alpha" }));
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha"]);
    expect(openLink(/Tier 1/)).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Close Item Alpha" }));
    expect(crumbTitles()).toEqual(["Group A"]);

    await user.click(openLink(/Item Alpha/));
    await user.click(openLink(/Tier 1/));
    const nav = screen.getByRole("navigation", { name: "Record path" });
    await user.click(within(nav).getByRole("button", { name: "Group A" }));
    expect(crumbTitles()).toEqual(["Group A"]);
  });

  it("guards against cycles by returning to the record already open", async () => {
    const user = userEvent.setup();
    render(<RelationNavigator records={records} rootId="group-a" />);
    await user.click(openLink(/Item Alpha/));
    // Item Alpha links back to Group A.
    await user.click(openLink(/Group A/));
    expect(crumbTitles()).toEqual(["Group A"]);
    expect(openLink(/Item Alpha/)).toHaveFocus();

    // A to Alpha to Tier 1 to Alpha returns to Alpha.
    await user.click(openLink(/Item Alpha/));
    await user.click(openLink(/Tier 1/));
    await user.click(openLink(/Item Alpha/));
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha"]);
  });

  it("replaces later panels when the user opens a sibling from the parent", async () => {
    const user = userEvent.setup();
    render(<RelationNavigator records={records} rootId="group-a" />);
    await user.click(openLink(/Item Alpha/));
    const parent = document.querySelector<HTMLElement>('[data-record-stack-panel="group-a"]');
    await user.click(within(parent as HTMLElement).getByRole("button", { name: /Item Beta/ }));
    expect(crumbTitles()).toEqual(["Group A", "Item Beta"]);
    expect(screen.getByRole("heading", { level: 2, name: "Item Beta" })).toHaveFocus();
  });

  it("follows a controlled path and reports changes without applying them", async () => {
    const user = userEvent.setup();
    const onPathChange = vi.fn();
    const { rerender } = render(
      <RelationNavigator
        records={records}
        rootId="group-a"
        path={["group-a", "item-alpha"]}
        onPathChange={onPathChange}
      />,
    );
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha"]);
    await user.click(openLink(/Tier 1/));
    expect(onPathChange).toHaveBeenCalledWith(["group-a", "item-alpha", "tier-1"]);
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha"]);

    rerender(
      <RelationNavigator
        records={records}
        rootId="group-a"
        path={["group-a", "item-alpha", "tier-1"]}
        onPathChange={onPathChange}
      />,
    );
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha", "Tier 1"]);
    expect(screen.getByRole("heading", { level: 2, name: "Tier 1" })).toHaveFocus();
  });

  it("round-trips a controlled path through host state", async () => {
    const user = userEvent.setup();
    const seen: string[][] = [];
    function Host() {
      const [path, setPath] = useState(["group-a"]);
      return (
        <RelationNavigator
          records={records}
          rootId="group-a"
          path={path}
          onPathChange={(next) => {
            seen.push(next);
            setPath(next);
          }}
        />
      );
    }
    render(<Host />);
    await user.click(openLink(/Item Alpha/));
    await user.keyboard("{Escape}");
    expect(seen).toEqual([["group-a", "item-alpha"], ["group-a"]]);
  });

  it("renders the composition from a validated spec with an initial path", () => {
    render(
      <RelationNavigatorComposition
        spec={{
          type: "relation_navigator",
          title: "Groups",
          config: { ...graph, initialPath: ["group-a", "item-alpha", "tier-1"] },
        }}
      />,
    );
    expect(screen.getByRole("region", { name: "Groups" })).toBeInTheDocument();
    expect(crumbTitles()).toEqual(["Group A", "Item Alpha", "Tier 1"]);
    expect(within(topPanel()).getByText("Rank")).toBeInTheDocument();
  });
});

describe("RelatedRecords", () => {
  const links = Array.from({ length: 7 }, (_, n) => ({
    id: `item-${n}`,
    title: `Item ${n}`,
    type: "Item",
  }));

  it("shows counts, collapses long groups and keeps the active link visible", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <RelatedRecords
        groups={[
          { name: "Items", records: links },
          { name: "Tiers", records: [] },
        ]}
        activeId="item-6"
        limit={3}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByRole("heading", { name: /Items.*7/ })).toBeInTheDocument();
    expect(screen.getByText("None linked")).toBeInTheDocument();
    // Three plus the active link.
    expect(screen.getAllByRole("button", { name: /^Item \d, Item$/ })).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Item 6, Item" })).toHaveAttribute(
      "aria-current",
      "true",
    );

    const toggle = screen.getByRole("button", { name: "Show all 7 Items" });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("button", { name: /^Item \d, Item$/ })).toHaveLength(7);

    await user.click(screen.getByRole("button", { name: "Item 2, Item" }));
    expect(onOpen).toHaveBeenCalledWith("item-2", expect.any(HTMLButtonElement));
  });
});

describe("RecordBreadcrumbs", () => {
  const entries = ["Group A", "Item Alpha", "Tier 1", "Item Beta", "Level 1"].map((title, n) => ({
    id: `r${n}`,
    title,
    type: "Item",
  }));

  it("collapses the middle into a menu that closes on Escape without bubbling", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onOuterKey = vi.fn();
    render(
      <div onKeyDown={(event) => onOuterKey(event.key)}>
        <RecordBreadcrumbs entries={entries} onSelect={onSelect} maxVisible={4} />
      </div>,
    );
    expect(screen.getByText("Level 1")).toHaveAttribute("aria-current", "location");
    expect(screen.queryByRole("button", { name: "Item Alpha" })).not.toBeInTheDocument();

    const trigger = screen.getByRole("button", { name: "Show 2 hidden records" });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const first = screen.getByRole("button", { name: /Item Alpha/ });
    expect(first).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(onOuterKey).not.toHaveBeenCalledWith("Escape");

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: /Tier 1/ }));
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("button", { name: "Group A" }));
    expect(onSelect).toHaveBeenCalledWith(0);
  });
});
