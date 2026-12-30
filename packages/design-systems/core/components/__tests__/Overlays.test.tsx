// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { DateField } from "../DateField";
import { Disclosure } from "../Disclosure";
import { TabPanel } from "../Display";
import { DropdownMenu, ExplainedValue, Modal, Popover } from "../Overlays";
import { Sheet } from "../sheet/sheet";

afterEach(cleanup);

describe("Popover alignment", () => {
  it("lines up with the trigger's start edge unless asked for the end", () => {
    const { rerender } = render(
      <Popover open trigger={<button type="button">Trigger</button>}>
        Panel
      </Popover>,
    );
    expect(screen.getByText("Panel")).toHaveClass("left-0");
    rerender(
      <Popover open align="end" trigger={<button type="button">Trigger</button>}>
        Panel
      </Popover>,
    );
    expect(screen.getByText("Panel")).toHaveClass("right-0");
    expect(screen.getByText("Panel")).not.toHaveClass("left-0");
    expect(screen.getByText("Panel")).toHaveAttribute("data-origin", "top-right");
    rerender(
      <DropdownMenu
        open
        align="end"
        trigger={<button type="button">Trigger</button>}
        items={[{ id: "a", label: "Archive" }]}
      />,
    );
    expect(screen.getByRole("button", { name: "Archive" }).closest("[data-origin]")).toHaveClass(
      "right-0",
    );
  });
});

describe("Popover dismissal", () => {
  it("requests controlled dismissal only for Escape and outside pointerdown", () => {
    const onOpenChange = vi.fn();
    const renderPopover = (open: boolean, dismiss: boolean) => (
      <>
        <Popover
          trigger={<button type="button">Trigger</button>}
          open={open}
          onOpenChange={dismiss ? onOpenChange : undefined}
        >
          <button type="button">Panel action</button>
        </Popover>
        <button type="button">Outside</button>
      </>
    );
    const { rerender } = render(renderPopover(true, false));
    const outside = screen.getByRole("button", { name: "Outside" });
    fireEvent.pointerDown(outside);
    expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(true);
    expect(screen.getByRole("button", { name: "Panel action" })).toBeVisible();

    rerender(renderPopover(true, true));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Trigger" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Panel action" }));
    fireEvent.keyDown(document, { key: "Enter" });
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.pointerDown(outside);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange.mock.calls).toEqual([[false], [false]]);
    expect(screen.getByRole("button", { name: "Panel action" })).toBeVisible();

    rerender(renderPopover(false, true));
    fireEvent.pointerDown(outside);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it.each(["inline", "portaled"])(
    "dismisses an interactive explanation before its %s parent",
    async (parent) => {
      const user = userEvent.setup();
      const onAction = vi.fn();
      const explanation = (
        <ExplainedValue
          label="Why?"
          content={
            <button type="button" onClick={onAction}>
              Source
            </button>
          }
        >
          Value
        </ExplainedValue>
      );
      function NestedPopover() {
        const [open, setOpen] = useState(false);
        if (parent === "portaled") {
          return (
            <ExplainedValue label="Details panel" content={explanation}>
              Details
            </ExplainedValue>
          );
        }
        return (
          <Popover
            trigger={
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(true)}
              >
                Details
              </button>
            }
            open={open}
            onOpenChange={setOpen}
          >
            {explanation}
          </Popover>
        );
      }
      render(<NestedPopover />);
      const trigger = screen.getByRole("button", { name: "Details" });
      await user.click(trigger);
      const value = screen.getByRole("button", { name: "Value" });
      await user.click(value);
      await user.click(screen.getByRole("button", { name: "Source" }));
      expect(onAction).toHaveBeenCalledOnce();

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "Why?" })).not.toBeInTheDocument();
      expect(value).toHaveFocus();

      await user.keyboard("{Escape}");
      expect(value).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    },
  );
});

it("does not leave Sheet Escape to a date field in an inactive tab", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const view = (activeTabId: string) => (
    <Sheet open title="Details" onClose={onClose}>
      <TabPanel idPrefix="site" tabId="edit" activeTabId={activeTabId}>
        <DateField ariaLabel="Start date" value="2026-09-01" onChange={vi.fn()} />
      </TabPanel>
      <TabPanel idPrefix="site" tabId="history" activeTabId={activeTabId}>
        <button type="button">History action</button>
      </TabPanel>
    </Sheet>
  );
  const { rerender } = render(view("edit"));
  const trigger = screen.getByRole("button", { name: "Start date" });
  await user.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  rerender(view("history"));
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  screen.getByRole("button", { name: "History action" }).focus();

  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledWith("escape");
});

it("keeps modal focus on visible controls when a later panel is inactive", async () => {
  const user = userEvent.setup();
  render(
    <Modal open title="Details" onClose={vi.fn()}>
      <TabPanel idPrefix="site" tabId="edit" activeTabId="edit">
        <button type="button">Apply</button>
      </TabPanel>
      <TabPanel idPrefix="site" tabId="more" activeTabId="edit">
        <button type="button">Hidden</button>
      </TabPanel>
    </Modal>,
  );
  const close = screen.getByRole("button", { name: "Close" });
  const apply = screen.getByRole("button", { name: "Apply" });
  close.focus();
  await user.tab({ shift: true });
  expect(apply).toHaveFocus();
  await user.tab();
  expect(close).toHaveFocus();
});

it("can reach a trailing closed disclosure without focusing its hidden link", async () => {
  const user = userEvent.setup();
  render(
    <Modal open title="Details" onClose={vi.fn()}>
      <button type="button">Apply</button>
      <Disclosure summary="Source">
        <a href="#more">Evidence</a>
      </Disclosure>
    </Modal>,
  );
  const close = screen.getByRole("button", { name: "Close" });
  close.focus();
  await user.tab({ shift: true });
  expect(screen.getByText("Source")).toHaveFocus();
  await user.tab();
  expect(close).toHaveFocus();
});

describe("ExplainedValue", () => {
  it("reaches a source link in a modal without letting Tab escape to the page", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(
      <Modal open title="Details" onClose={close}>
        <ExplainedValue label="Why?" content={<a href="#source">Source</a>}>
          42
        </ExplainedValue>
      </Modal>,
    );
    const trigger = screen.getByRole("button", { name: "42" });
    await user.click(trigger);
    await user.tab();
    expect(screen.getByRole("link", { name: "Source" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("dialog", { name: "Details" })).toContainElement(
      document.activeElement as HTMLElement,
    );
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    expect(close).not.toHaveBeenCalled();
  });

  it("dismisses the explanation before its sheet and loads once per opening", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const load = vi.fn().mockResolvedValue("Source");
    const view = () => (
      <Sheet open title="Details" onClose={onClose}>
        <ExplainedValue label="Why?" content={() => load()}>
          42
        </ExplainedValue>
      </Sheet>
    );
    const { rerender } = render(view());
    const trigger = screen.getByRole("button", { name: "42" });
    await user.click(trigger);
    expect(await screen.findByText("Source")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Why?" }).style.zIndex).toBe(
      "calc(var(--z-overlay) + 1)",
    );
    rerender(view());
    await user.keyboard("{Escape}");
    expect(load).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledWith("escape");
  });

  it("opens by keyboard and connects the inline value to an interactive body portal", async () => {
    const user = userEvent.setup();
    render(
      <div style={{ overflow: "hidden" }}>
        <ExplainedValue label="Why this price?" content={<a href="#source">Source</a>}>
          $42.00
        </ExplainedValue>
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "$42.00" });
    expect(trigger).toHaveAccessibleDescription("Why this price?");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    const panel = screen.getByRole("dialog", { name: "Why this price?" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", panel.id);
    expect(panel.parentElement).toBe(document.body);
    expect(panel).toHaveFocus();
    await user.tab();
    const source = screen.getByRole("link", { name: "Source" });
    expect(source).toHaveFocus();
    fireEvent.pointerDown(source);
    expect(panel).toBeVisible();
    await user.keyboard("{Escape}");
    expect(panel).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.keyboard(" ");
    expect(screen.getByRole("dialog")).toBeVisible();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("loads on demand and discards a result after dismissal", async () => {
    const user = userEvent.setup();
    let resolveFirst!: (content: ReactNode) => void;
    let resolveSecond!: (content: ReactNode) => void;
    const load = vi
      .fn<() => Promise<ReactNode>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    render(
      <StrictMode>
        <ExplainedValue label="Why?" content={load}>
          42
        </ExplainedValue>
      </StrictMode>,
    );
    expect(load).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: "42" });
    await user.click(trigger);
    expect(load).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Loading explanation");
    await user.keyboard("{Escape}");
    await user.click(trigger);
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => resolveSecond("Current explanation"));
    await act(async () => resolveFirst("Stale explanation"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Current explanation");
    expect(screen.queryByText("Stale explanation")).not.toBeInTheDocument();
  });

  it("announces failure and loads again on the next opening", async () => {
    const user = userEvent.setup();
    const load = vi
      .fn<() => Promise<ReactNode>>()
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValueOnce("Recovered");
    render(
      <ExplainedValue label="Why?" content={load}>
        42
      </ExplainedValue>,
    );
    const trigger = screen.getByRole("button", { name: "42" });
    await user.click(trigger);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the explanation.");
    await user.click(trigger);
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    expect(await screen.findByText("Recovered")).toBeVisible();
  });
});
