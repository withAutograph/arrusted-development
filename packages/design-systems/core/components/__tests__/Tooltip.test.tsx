// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { DateField } from "../DateField";
import { Popover, Tooltip } from "../Overlays";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps the trigger in layout and follows it outside a scroll container", () => {
  vi.useFakeTimers();
  const enter = vi.fn();
  const { container } = render(
    <div style={{ overflow: "auto" }}>
      <Tooltip content="Amount">
        <button aria-describedby="help" onPointerEnter={enter}>
          Total
        </button>
      </Tooltip>
    </div>,
  );
  const trigger = screen.getByRole("button");
  expect(trigger.parentElement).toBe(container.firstChild);
  const rect = vi.spyOn(trigger, "getBoundingClientRect");
  rect.mockReturnValue({ left: 2, right: 42, top: 10, bottom: 32 } as DOMRect);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
  fireEvent.pointerOver(trigger);
  act(() => vi.advanceTimersByTime(260));
  expect(enter).toHaveBeenCalledOnce();
  const tip = screen.getByRole("tooltip");
  expect(tip.parentElement).toBe(document.body);
  expect(trigger).toHaveAttribute("aria-describedby", "help " + tip.id);
  expect(tip).toHaveStyle({ position: "fixed", left: "58px", top: "38px" });
  rect.mockReturnValue({ left: 180, right: 220, top: 100, bottom: 122 } as DOMRect);
  fireEvent.scroll(trigger.parentElement!);
  expect(tip).toHaveStyle({ left: "200px", top: "74px" });
  act(() => trigger.focus());
  act(() => vi.advanceTimersByTime(500));
  fireEvent.pointerOut(trigger);
  fireEvent.pointerOver(trigger);
  fireEvent.keyDown(document.body, { key: "Escape" });
  act(() => vi.advanceTimersByTime(300));
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(trigger).toHaveAttribute("aria-describedby", "help");
});

it("supports focus on a component that does not forward event handlers", () => {
  let clip = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        clip = () => callback([{ isIntersecting: false }]);
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  const Trigger = () => <button>More</button>;
  render(
    <Tooltip content="Details">
      <Trigger />
    </Tooltip>,
  );
  const trigger = screen.getByRole("button");
  act(() => trigger.focus());
  expect(screen.getByRole("tooltip")).toHaveTextContent("Details");
  act(clip);
  expect(trigger).toHaveFocus();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it.each(["hover", "focus"])("dismisses a %s tooltip before its enclosing popover", (mode) => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  render(
    <Popover open trigger={<button>Open</button>} onOpenChange={dismiss}>
      <Tooltip content="Explanation">
        <button>Info</button>
      </Tooltip>
    </Popover>,
  );
  const trigger = screen.getByRole("button", { name: "Info" });
  if (mode === "hover") {
    fireEvent.pointerOver(trigger);
    act(() => vi.advanceTimersByTime(260));
  } else {
    act(() => trigger.focus());
  }
  expect(screen.getByRole("tooltip")).toBeVisible();
  const target = mode === "hover" ? document.body : trigger;
  fireEvent.keyDown(target, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(dismiss).not.toHaveBeenCalled();
  fireEvent.keyDown(target, { key: "Escape" });
  expect(dismiss).toHaveBeenCalledWith(false);
});

it("keeps an open calendar when Escape dismisses its tooltip", () => {
  vi.useFakeTimers();
  render(
    <Tooltip content="Pick the first day">
      <DateField ariaLabel="Start" value="2026-09-01" onChange={vi.fn()} />
    </Tooltip>,
  );
  const trigger = screen.getByRole("button", { name: "Start" });
  fireEvent.click(trigger);
  fireEvent.pointerOver(trigger);
  act(() => vi.advanceTimersByTime(260));
  expect(screen.getByRole("tooltip")).toBeVisible();
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});
