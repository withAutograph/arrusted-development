import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { Avatar, AvatarGroup, avatarInitials, avatarTone } from "../Avatar";
import { Button, IconButton } from "../Button";
import { DescriptionList } from "../DescriptionList";
import { Badge, TabPanel, Tabs } from "../Display";
import { EmptyState } from "../EmptyState";
import { InlineBanner } from "../InlineBanner";
import { ProgressBar } from "../ProgressBar";
import { Skeleton, SkeletonText } from "../Skeleton";
import { Refresh } from "../../icons";

describe("InlineBanner", () => {
  it("announces politely by default and assertively for danger", () => {
    const { rerender } = render(<InlineBanner title="Sync finished" />);
    expect(screen.getByRole("status")).toHaveTextContent("Sync finished");

    rerender(<InlineBanner tone="danger" title="Sync failed" />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-tone", "danger");
  });

  it("calls the host when the reader dismisses it", () => {
    const onDismiss = vi.fn();
    render(<InlineBanner title="Heads up" onDismiss={onDismiss} dismissLabel="Dismiss notice" />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("EmptyState", () => {
  it("renders the title at the requested heading level with actions", () => {
    render(
      <EmptyState
        title="No items yet"
        description="Items appear after the first import."
        headingLevel={3}
        actions={<Button>Import</Button>}
      />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "No items yet" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Import" })).toBeVisible();
  });

  it("exposes an alert role for a failed region", () => {
    render(<EmptyState tone="danger" role="alert" title="Region unavailable" />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-tone", "danger");
  });
});

describe("Skeleton", () => {
  it("hides placeholders from assistive technology", () => {
    const { container } = render(
      <div>
        <Skeleton shape="circle" />
        <SkeletonText lines={3} />
      </div>,
    );
    expect(container.querySelectorAll("[data-skeleton]")).toHaveLength(4);
    for (const node of container.querySelectorAll("[data-skeleton]")) {
      expect(node.closest("[aria-hidden='true']")).not.toBeNull();
    }
  });
});

describe("ProgressBar", () => {
  it("clamps the value and exposes progressbar semantics", () => {
    render(<ProgressBar label="Import" value={140} max={100} />);
    const bar = screen.getByRole("progressbar", { name: "Import" });
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByText("100%")).toBeVisible();
  });

  it("renders a meter and an indeterminate bar", () => {
    const { rerender } = render(<ProgressBar kind="meter" label="Capacity" value={3} max={4} />);
    expect(screen.getByRole("meter", { name: "Capacity" })).toHaveAttribute("aria-valuemax", "4");

    rerender(<ProgressBar label="Preparing" />);
    expect(screen.getByRole("progressbar", { name: "Preparing" })).not.toHaveAttribute(
      "aria-valuenow",
    );

    if (false) {
      // @ts-expect-error meter requires a numeric current value
      render(<ProgressBar kind="meter" label="Capacity" />);
    }
  });

  it("computes percentage against the normalized range when max is non-positive", () => {
    const { container } = render(<ProgressBar label="Quota" value={50} max={0} />);
    const bar = screen.getByRole("progressbar", { name: "Quota" });
    expect(bar).toHaveAttribute("aria-valuenow", "50");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(screen.getByText("50%")).toBeVisible();
    expect(container.querySelector("[data-progress-fill]")).toHaveStyle({ width: "50%" });
  });
});

describe("Avatar", () => {
  it("derives initials and a stable tone from the name", () => {
    expect(avatarInitials("Item Alpha")).toBe("IA");
    expect(avatarInitials("  acme  ")).toBe("A");
    expect(avatarInitials("")).toBe("?");
    expect(avatarTone("Acme")).toBe(avatarTone("acme"));
    render(<Avatar name="Beta Corp" />);
    expect(screen.getByRole("img", { name: "Beta Corp" })).toHaveTextContent("BC");
  });

  it("collapses overflow into a chip that names the hidden people", () => {
    render(
      <AvatarGroup
        label="Reviewers"
        max={2}
        people={[
          { id: "a", name: "Acme" },
          { id: "b", name: "Beta Corp" },
          { id: "c", name: "Group A" },
        ]}
      />,
    );
    expect(screen.getByRole("group", { name: "Reviewers" })).toBeVisible();
    expect(screen.getByRole("img", { name: "1 more: Group A" })).toHaveTextContent("+1");
  });
});

describe("DescriptionList", () => {
  it("pairs labels with values and marks blank values", () => {
    render(
      <DescriptionList
        items={[
          { id: "owner", label: "Owner", value: "Group A" },
          { id: "region", label: "Region", value: "" },
        ]}
      />,
    );
    const terms = screen.getAllByRole("term");
    const definitions = screen.getAllByRole("definition");
    expect(terms.map((node) => node.textContent)).toEqual(["Owner", "Region"]);
    expect(definitions[1]).toHaveTextContent("Not set");
  });
});

describe("Button refinements", () => {
  it("keeps the label while loading and marks the button busy", () => {
    render(<Button loading>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });

  it("names an icon-only button from its label", () => {
    const onClick = vi.fn();
    render(<IconButton label="Refresh data" icon={<Refresh />} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("Badge", () => {
  it("records its tone and variant for styling hooks", () => {
    render(
      <Badge tone="success" variant="outline">
        enabled
      </Badge>,
    );
    const badge = screen.getByText("enabled").closest("[data-badge]");
    expect(badge).toHaveAttribute("data-tone", "success");
    expect(badge).toHaveAttribute("data-badge", "outline");
  });
});

describe("Tabs", () => {
  it("links tabs to their panels and keeps inactive content hidden", () => {
    const items = [
      { id: "site details", label: "Details" },
      { id: "history", label: "History" },
    ];
    const view = (active: string) => (
      <>
        <Tabs idPrefix="site" items={items} value={active} onValueChange={() => {}} />
        {items.map(({ id, label }) => (
          <TabPanel key={id} idPrefix="site" tabId={id} activeTabId={active}>
            {label} content
          </TabPanel>
        ))}
      </>
    );
    const { rerender } = render(view("site details"));
    const panel = screen.getByRole("tabpanel", { name: "Details" });
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-controls", panel.id);
    rerender(view("history"));
    expect(panel).not.toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "History" })).toBeVisible();
  });

  it("moves the selection with arrow keys and wraps at the ends", () => {
    const onChange = vi.fn();
    render(
      <Tabs
        ariaLabel="Sections"
        value="one"
        onValueChange={onChange}
        items={[
          { id: "one", label: "One" },
          { id: "two", label: "Two" },
        ]}
      />,
    );
    expect(screen.getByRole("tablist", { name: "Sections" })).toHaveAttribute(
      "aria-orientation",
      "horizontal",
    );
    const first = screen.getByRole("tab", { name: "One" });
    expect(first).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("two");
    fireEvent.keyDown(first, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("two");
  });

  it("moves focus only after controlled value confirmation and skips disabled tabs", () => {
    const onChange = vi.fn();
    const items = [
      { id: "one", label: "One" },
      { id: "disabled", label: "Disabled", disabled: true },
      { id: "two", label: "Two" },
    ];
    const { rerender } = render(
      <Tabs
        variant="full"
        ariaLabel="Sections"
        idPrefix="sections"
        value="one"
        onValueChange={onChange}
        items={items}
      />,
    );
    const one = screen.getByRole("tab", { name: "One" });
    const two = screen.getByRole("tab", { name: "Two" });
    expect(one).toHaveAttribute("aria-controls", "sections-panel-one");
    one.focus();

    fireEvent.keyDown(one, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("two");
    expect(one).toHaveFocus();

    rerender(
      <Tabs
        variant="full"
        ariaLabel="Sections"
        idPrefix="sections"
        value="two"
        onValueChange={onChange}
        items={items}
      />,
    );
    expect(two).toHaveFocus();
  });

  it("navigates relative to the focused tab when controlled value lags and encodes non-URI tab IDs safely", () => {
    const onChange = vi.fn();
    render(
      <Tabs
        ariaLabel="Sections"
        idPrefix="sections"
        value="one"
        onValueChange={onChange}
        items={[
          { id: "one", label: "One" },
          { id: "bad\ud800id", label: "Two" },
          { id: "three", label: "Three" },
        ]}
      />,
    );

    const one = screen.getByRole("tab", { name: "One" });
    const two = screen.getByRole("tab", { name: "Two" });
    const three = screen.getByRole("tab", { name: "Three" });
    expect(two.getAttribute("aria-controls")).toBe("sections-panel-bad~d800_id");
    three.focus();
    fireEvent.keyDown(three, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("bad\ud800id");

    three.focus();
    fireEvent.keyDown(three, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("one");
    expect(document.activeElement).toBe(one);
  });
});
