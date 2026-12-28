// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ExplainedValue, Popover } from "../Overlays";
import { Sheet } from "../sheet/sheet";

afterEach(cleanup);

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
});

describe("ExplainedValue", () => {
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
