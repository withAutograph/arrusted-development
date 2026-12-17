// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

afterEach(cleanup);

import {
  JumpPalette,
  type JumpPaletteModel,
  type JumpPaletteResult,
  type JumpPaletteSearchRequest,
} from "../JumpPalette";
import {
  gradeSearchMatch,
  normalizeSearchText,
  rankJumpPaletteResults,
} from "../jump-palette-search";

const MODELS: readonly JumpPaletteModel[] = [
  { id: "person", label: "Person", searchFields: ["full_name", "email"] },
  { id: "company", label: "Company", searchFields: ["name", "domain"] },
];

describe("jump-palette-search (kernel search ranking parity)", () => {
  it("normalizes diacritics, case, and whitespace like kernel_search_normalize", () => {
    expect(normalizeSearchText("  José   Álvarez \t")).toBe("jose alvarez");
    expect(normalizeSearchText("   ")).toBeNull();
  });

  it("grades matches exact (0) > prefix (1) > word-start (2) > substring (3) > fuzzy (4)", () => {
    expect(gradeSearchMatch("Ada Lovelace", "ada lovelace")).toBe(0);
    expect(gradeSearchMatch("Ada Lovelace", "ada")).toBe(1);
    expect(gradeSearchMatch("Grace Ada Hopper", "ada")).toBe(2);
    expect(gradeSearchMatch("Canada", "ada")).toBe(3);
    // Single transposition on 8+ char word matches fuzzy grade 4.
    expect(gradeSearchMatch("Engineering", "engnieering")).toBe(4);
    // Unrelated query does not match.
    expect(gradeSearchMatch("Finance", "zzzzz")).toBeNull();
  });

  it("ranks cross-model results by kernel grade first, then model order", () => {
    const order = new Map([
      ["person", 0],
      ["company", 1],
    ]);
    const ranked = rankJumpPaletteResults<JumpPaletteResult>(
      [
        { modelId: "person", recordId: "p-sub", label: "Canada Office" },
        { modelId: "company", recordId: "c-exact", label: "Ada" },
        { modelId: "person", recordId: "p-prefix", label: "Ada Lovelace" },
        { modelId: "company", recordId: "c-word", label: "Team Ada" },
      ],
      "ada",
      order,
    );
    expect(ranked.map((r) => r.recordId)).toEqual(["c-exact", "p-prefix", "c-word", "p-sub"]);
  });
});

describe("JumpPalette", () => {
  it("opens on Cmd+K and Ctrl+K and closes on Escape", async () => {
    const search = vi.fn(async () => []);
    render(<JumpPalette models={MODELS} search={search} onNavigate={vi.fn()} debounceMs={0} />);

    expect(screen.queryByRole("dialog", { name: "Jump to record" })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(await screen.findByRole("dialog", { name: "Jump to record" })).toBeInTheDocument();

    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Jump to record" })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "Jump to record" })).toBeInTheDocument();
  });

  it("queries every model with kernel_data_query search clause, ranks results, and navigates via keyboard", async () => {
    const requests: JumpPaletteSearchRequest[] = [];
    const search = vi.fn(async (req: JumpPaletteSearchRequest): Promise<JumpPaletteResult[]> => {
      requests.push(req);
      if (req.model.id === "person") {
        return [
          { modelId: "person", recordId: "p-1", label: "Canada Ops", subtitle: "ops@example.com" },
          {
            modelId: "person",
            recordId: "p-2",
            label: "Ada Lovelace",
            subtitle: "ada@example.com",
          },
        ];
      }
      return [{ modelId: "company", recordId: "c-1", label: "Ada", subtitle: "ada.example.com" }];
    });
    const onNavigate = vi.fn();

    render(
      <JumpPalette
        models={MODELS}
        search={search}
        onNavigate={onNavigate}
        debounceMs={0}
        limitPerModel={5}
      />,
    );

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "ada" } });

    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(3);
    // Exact match ("Ada") ranks ahead of prefix ("Ada Lovelace") and substring ("Canada Ops").
    expect(options[0]).toHaveTextContent("Ada");
    expect(options[1]).toHaveTextContent("Ada Lovelace");
    expect(options[2]).toHaveTextContent("Canada Ops");

    expect(requests).toHaveLength(2);
    expect(requests[0]?.search).toEqual({ query: "ada", fields: ["full_name", "email"] });
    expect(requests[0]?.limit).toBe(5);
    expect(requests[1]?.search).toEqual({ query: "ada", fields: ["name", "domain"] });

    // Move to second option ("Ada Lovelace") and press Enter.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "person", recordId: "p-2", label: "Ada Lovelace" }),
    );
    expect(screen.queryByRole("dialog", { name: "Jump to record" })).not.toBeInTheDocument();
  });

  it("discards stale out-of-order responses and aborts superseded requests", async () => {
    let resolveFirst: ((value: JumpPaletteResult[]) => void) | undefined;
    let firstSignal: AbortSignal | undefined;

    const search = vi.fn((req: JumpPaletteSearchRequest) => {
      if (req.query === "al") {
        firstSignal = req.signal;
        return new Promise<JumpPaletteResult[]>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve([{ modelId: "person", recordId: "p-alice", label: "Alice" }]);
    });

    render(
      <JumpPalette models={[MODELS[0]!]} search={search} onNavigate={vi.fn()} debounceMs={0} />,
    );

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox");

    fireEvent.change(input, { target: { value: "al" } });
    await waitFor(() => expect(resolveFirst).toBeDefined());

    fireEvent.change(input, { target: { value: "alice" } });
    expect(await screen.findByRole("option")).toHaveTextContent("Alice");
    expect(firstSignal?.aborted).toBe(true);

    // Resolving the stale request must not overwrite "Alice".
    await act(async () => {
      resolveFirst?.([{ modelId: "person", recordId: "p-stale", label: "Stale Result" }]);
    });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("Alice");
  });

  it("shows an alert when all model searches fail and supports click selection on results", async () => {
    const failingSearch = vi.fn(async () => {
      throw new Error("Search service offline");
    });

    const { unmount } = render(
      <JumpPalette
        models={[MODELS[0]!]}
        search={failingSearch}
        onNavigate={vi.fn()}
        debounceMs={0}
        renderTrigger={({ open }) => (
          <button type="button" onClick={open}>
            Open Jump
          </button>
        )}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Jump" }));
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "ada" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Search service offline");
    unmount();

    const onNavigate = vi.fn();
    render(
      <JumpPalette
        models={[MODELS[0]!]}
        search={async () => [{ modelId: "person", recordId: "p-click", label: "Ada Lovelace" }]}
        onNavigate={onNavigate}
        debounceMs={0}
        open
      />,
    );

    const combobox = await screen.findByRole("combobox");
    fireEvent.change(combobox, { target: { value: "ada" } });
    const option = await screen.findByRole("option", { name: /Ada Lovelace/u });
    fireEvent.mouseDown(option);
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "person", recordId: "p-click", label: "Ada Lovelace" }),
    );
  });

  it("prevents Enter from selecting a stale result after the query changes while the new search is pending", async () => {
    let resolveGrace: ((value: JumpPaletteResult[]) => void) | undefined;
    const search = vi.fn((req: JumpPaletteSearchRequest) => {
      if (req.query === "ada") {
        return Promise.resolve([{ modelId: "person", recordId: "p-ada", label: "Ada Lovelace" }]);
      }
      return new Promise<JumpPaletteResult[]>((resolve) => {
        resolveGrace = resolve;
      });
    });
    const onNavigate = vi.fn();

    render(
      <JumpPalette models={[MODELS[0]!]} search={search} onNavigate={onNavigate} debounceMs={0} />,
    );

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "ada" } });
    expect(await screen.findByRole("option", { name: /Ada Lovelace/u })).toBeInTheDocument();

    // Replace the query with "grace" and immediately press Enter before "grace" resolves.
    fireEvent.change(input, { target: { value: "grace" } });
    expect(screen.queryByRole("option", { name: /Ada Lovelace/u })).not.toBeInTheDocument();
    expect(screen.getByText("Searching…")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();

    // Once "grace" resolves, Enter selects Grace.
    await waitFor(() => expect(resolveGrace).toBeDefined());
    await act(async () => {
      resolveGrace?.([{ modelId: "person", recordId: "p-grace", label: "Grace Hopper" }]);
    });
    expect(await screen.findByRole("option", { name: /Grace Hopper/u })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "person", recordId: "p-grace", label: "Grace Hopper" }),
    );
  });

  it("traps Tab focus inside the modal, dismisses on Escape even when dialog has focus, and restores focus on close", async () => {
    render(
      <div>
        <button type="button">Background Action</button>
        <JumpPalette
          models={[MODELS[0]!]}
          search={async () => [{ modelId: "person", recordId: "p-esc", label: "Ada Lovelace" }]}
          onNavigate={vi.fn()}
          debounceMs={0}
          renderTrigger={({ open }) => (
            <button type="button" onClick={open}>
              Search Trigger
            </button>
          )}
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Search Trigger" });
    trigger.focus();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Jump to record" });
    const input = screen.getByRole("combobox");
    expect(input).toHaveFocus();

    // Populate results so the combobox has aria-expanded="true" and verify Escape still closes.
    fireEvent.change(input, { target: { value: "ada" } });
    expect(await screen.findByRole("option", { name: /Ada Lovelace/u })).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "true");

    // Tab and Shift+Tab keep focus inside the dialog rather than moving to background controls.
    fireEvent.keyDown(input, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Focusing the dialog container (blurring the input) still closes on Escape and restores focus to trigger.
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Jump to record" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    // Re-open with results visible and press Escape directly on the expanded combobox input.
    fireEvent.click(trigger);
    const input2 = await screen.findByRole("combobox");
    fireEvent.change(input2, { target: { value: "ada" } });
    expect(await screen.findByRole("option", { name: /Ada Lovelace/u })).toBeInTheDocument();
    fireEvent.keyDown(input2, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Jump to record" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
