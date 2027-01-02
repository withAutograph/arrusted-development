import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { HistoryScrubber } from "./history-scrubber";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

test("moving the range selects an effective day without losing the search or record", () => {
  window.history.replaceState(null, "", "/explore?q=ink&model=book&id=123&date=2026-01-10");
  render(<HistoryScrubber asOf="2026-01-10" dates={["2026-01-01", "2026-02-01"]} />);
  const slider = screen.getByRole("slider", { name: "Record history date" });
  expect(slider.getAttribute("aria-valuetext")).toBe("2026-01-10");
  fireEvent.change(slider, { target: { value: "2" } });
  expect(replace).toHaveBeenCalledWith("/explore?q=ink&model=book&id=123&date=2026-02-01", {
    scroll: false,
  });
});

test("one effective date needs no slider", () => {
  render(<HistoryScrubber asOf="2026-01-10" dates={["2026-01-01"]} />);
  expect(screen.queryByRole("slider")).toBeNull();
});
