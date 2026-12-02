// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { BodyPortalPopover } from "../Overlays";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Harness() {
  const anchorRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchorRef}>Edit</button>
      <BodyPortalPopover
        open
        anchorRef={anchorRef}
        onClose={() => {}}
        ariaLabel="Editor"
        align="start"
      >
        Content
      </BodyPortalPopover>
    </>
  );
}

describe("BodyPortalPopover placement", () => {
  it("realigns when an editor grows and disconnects its observer", () => {
    let resize = () => {};
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    vi.stubGlobal("innerHeight", 768);
    vi.stubGlobal("innerWidth", 1024);
    let height = 100;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 990,
      right: 1010,
      bottom: 700,
    } as DOMRect);
    const { unmount } = render(<Harness />);
    expect(screen.getByRole("dialog", { name: "Editor" })).toHaveStyle({
      top: "660px",
      left: "816px",
    });
    expect(observe).toHaveBeenCalledTimes(2);
    height = 300;
    act(resize);
    expect(screen.getByRole("dialog", { name: "Editor" })).toHaveStyle({
      top: "460px",
      left: "816px",
    });
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
