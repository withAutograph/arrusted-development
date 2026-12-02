import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  KanbanBoard,
  KanbanBoardComposition,
  applyKanbanMove,
  type KanbanColumnSpec,
  type KanbanMove,
} from "../KanbanBoard";
import { validateKanbanBoardSpec } from "../KanbanBoard.validation";

const columns: KanbanColumnSpec[] = [
  {
    id: "backlog",
    title: "Backlog",
    cards: [
      { id: "alpha", title: "Item Alpha", subtitle: "Acme", avatarName: "Jordan Lee" },
      { id: "beta", title: "Item Beta", badges: [{ label: "High", tone: "danger" }] },
    ],
  },
  {
    id: "review",
    title: "In review",
    tone: "info",
    limit: 1,
    cards: [
      { id: "gamma", title: "Item Gamma", meta: ["Due Oct 3"] },
      { id: "delta", title: "Item Delta" },
    ],
  },
  { id: "done", title: "Done", cards: [] },
];

function surface(name: string) {
  return screen.getByRole("button", { name });
}

function key(element: HTMLElement, value: string) {
  fireEvent.keyDown(element, { key: value });
}

function Stateful(props: { onMove: (move: KanbanMove) => void }) {
  const [state, setState] = useState(columns);
  return (
    <KanbanBoard
      columns={state}
      onMoveCard={(move) => {
        props.onMove(move);
        setState((current) => applyKanbanMove(current, move));
      }}
    />
  );
}

describe("validateKanbanBoardSpec", () => {
  it("accepts a valid board and fills badge tones", () => {
    const spec = validateKanbanBoardSpec({
      columns: [
        {
          id: "a",
          title: "A",
          limit: 3,
          cards: [{ id: "one", title: "One", badges: [{ label: "New" }], href: "/records/one" }],
        },
        { id: "b", title: "B" },
      ],
    });
    expect(spec.columns[0]?.cards[0]?.badges).toEqual([{ label: "New", tone: "neutral" }]);
    expect(spec.columns[1]?.cards).toEqual([]);
  });

  it("rejects duplicate card ids across columns", () => {
    expect(() =>
      validateKanbanBoardSpec({
        columns: [
          { id: "a", title: "A", cards: [{ id: "one", title: "One" }] },
          { id: "b", title: "B", cards: [{ id: "one", title: "Again" }] },
        ],
      }),
    ).toThrow("duplicate card id: one");
  });

  it("rejects duplicate column ids", () => {
    expect(() =>
      validateKanbanBoardSpec({
        columns: [
          { id: "a", title: "A" },
          { id: "a", title: "B" },
        ],
      }),
    ).toThrow("duplicate id: a");
  });

  it("rejects unknown column and badge tones", () => {
    expect(() =>
      validateKanbanBoardSpec({ columns: [{ id: "a", title: "A", tone: "loud" }] }),
    ).toThrow("kanban_board.columns[0].tone must be one of");
    expect(() =>
      validateKanbanBoardSpec({
        columns: [
          {
            id: "a",
            title: "A",
            cards: [{ id: "x", title: "X", badges: [{ label: "L", tone: "pink" }] }],
          },
        ],
      }),
    ).toThrow("badges[0].tone must be one of");
  });

  it("rejects unsafe links and accepts relative and https links", () => {
    for (const href of [
      "javascript:alert(1)",
      "//evil.example",
      "/\\evil.example",
      " /records/x",
      "/records/x\t",
      "http://example.com",
    ]) {
      expect(() =>
        validateKanbanBoardSpec({
          columns: [{ id: "a", title: "A", cards: [{ id: "x", title: "X", href }] }],
        }),
      ).toThrow("relative path or an https URL");
    }
    for (const href of ["/records/x", "#x", "?id=x", "https://example.com/x"]) {
      expect(
        validateKanbanBoardSpec({
          columns: [{ id: "a", title: "A", cards: [{ id: "x", title: "X", href }] }],
        }).columns[0]?.cards[0]?.href,
      ).toBe(href);
    }
  });

  it("rejects limits that are not positive integers", () => {
    for (const limit of [0, -1, 1.5, "3"]) {
      expect(() => validateKanbanBoardSpec({ columns: [{ id: "a", title: "A", limit }] })).toThrow(
        "limit must be a positive integer",
      );
    }
  });

  it("requires at least one column", () => {
    expect(() => validateKanbanBoardSpec({ columns: [] })).toThrow("must contain a column");
  });
});

describe("applyKanbanMove", () => {
  it("moves a card across columns and within a column", () => {
    const across = applyKanbanMove(columns, {
      cardId: "alpha",
      fromColumnId: "backlog",
      toColumnId: "review",
      toIndex: 1,
    });
    expect(across[0]?.cards.map((card) => card.id)).toEqual(["beta"]);
    expect(across[1]?.cards.map((card) => card.id)).toEqual(["gamma", "alpha", "delta"]);
    const within = applyKanbanMove(columns, {
      cardId: "alpha",
      fromColumnId: "backlog",
      toColumnId: "backlog",
      toIndex: 1,
    });
    expect(within[0]?.cards.map((card) => card.id)).toEqual(["beta", "alpha"]);
  });
});

describe("KanbanBoard", () => {
  it("renders columns, counts, the over-limit warning and empty columns", () => {
    render(<KanbanBoard columns={columns} />);
    const review = screen.getByRole("region", { name: "In review" });
    expect(within(review).getByText("2 cards, limit 1, over limit")).toBeTruthy();
    expect(review.getAttribute("data-over-limit")).toBe("true");
    const backlog = screen.getByRole("region", { name: "Backlog" });
    expect(within(backlog).getByText("2 cards")).toBeTruthy();
    expect(backlog.getAttribute("data-over-limit")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Done" })).getByText("No cards")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Jordan Lee" })).toBeTruthy();
    expect(screen.getByText("Due Oct 3")).toBeTruthy();
  });

  it("is read-only without onMoveCard", () => {
    render(<KanbanBoard columns={columns} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector("[aria-roledescription]")).toBeNull();
    expect(screen.queryByText(/Press Space to pick up/)).toBeNull();
    // The scroll region takes focus so keyboard users can scroll it.
    expect(screen.getByRole("region", { name: "Board" }).getAttribute("tabindex")).toBe("0");
  });

  it("opens a read-only card with a callback", () => {
    const onCardOpen = vi.fn();
    render(<KanbanBoard columns={columns} onCardOpen={onCardOpen} />);
    const card = surface("Item Gamma");
    fireEvent.click(card);
    key(card, "Enter");
    expect(onCardOpen).toHaveBeenCalledTimes(2);
    expect(onCardOpen).toHaveBeenCalledWith("gamma");
    key(card, " ");
    expect(card.getAttribute("aria-pressed")).toBeNull();
  });

  it("renders card links in the composition", () => {
    const spec = validateKanbanBoardSpec({
      columns: [{ id: "a", title: "A", cards: [{ id: "x", title: "Item X", href: "/records/x" }] }],
    });
    render(
      <KanbanBoardComposition spec={{ type: "kanban_board", title: "Queue", config: spec }} />,
    );
    expect(screen.getByRole("link", { name: "Item X" }).getAttribute("href")).toBe("/records/x");
    expect(screen.getByRole("heading", { name: "Queue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Move/ })).toBeNull();
  });

  it("moves a card with the keyboard and announces each step", () => {
    const onMove = vi.fn();
    render(<Stateful onMove={onMove} />);
    const status = screen.getByRole("status");
    const alpha = surface("Item Alpha");
    alpha.focus();
    key(alpha, " ");
    expect(status.textContent).toContain("Picked up Item Alpha");
    expect(surface("Item Alpha").getAttribute("aria-pressed")).toBe("true");

    key(surface("Item Alpha"), "ArrowRight");
    expect(status.textContent).toBe("Item Alpha is now in position 1 of 3 in In review.");
    key(surface("Item Alpha"), "ArrowDown");
    expect(status.textContent).toBe("Item Alpha is now in position 2 of 3 in In review.");
    expect(document.activeElement).toBe(surface("Item Alpha"));
    expect(onMove).not.toHaveBeenCalled();

    key(surface("Item Alpha"), " ");
    expect(onMove).toHaveBeenCalledWith({
      cardId: "alpha",
      fromColumnId: "backlog",
      toColumnId: "review",
      toIndex: 1,
    });
    expect(status.textContent).toBe("Dropped Item Alpha to position 2 of 3 in In review.");
    const review = screen.getByRole("region", { name: "In review" });
    expect(
      within(review)
        .getAllByRole("button", { name: /^Item/ })
        .map((el) => el.textContent),
    ).toEqual([
      expect.stringContaining("Item Gamma"),
      expect.stringContaining("Item Alpha"),
      expect.stringContaining("Item Delta"),
    ]);
    expect(document.activeElement).toBe(surface("Item Alpha"));
  });

  it("cancels a keyboard move with Escape", () => {
    const onMove = vi.fn();
    render(<Stateful onMove={onMove} />);
    const alpha = surface("Item Alpha");
    alpha.focus();
    key(alpha, " ");
    key(surface("Item Alpha"), "ArrowRight");
    key(surface("Item Alpha"), "ArrowRight");
    key(surface("Item Alpha"), "Escape");
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(
      "Move cancelled. Item Alpha returned to position 1 of 2 in Backlog.",
    );
    const backlog = screen.getByRole("region", { name: "Backlog" });
    expect(within(backlog).getByRole("button", { name: "Item Alpha" })).toBeTruthy();
    expect(surface("Item Alpha").getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(surface("Item Alpha"));
  });

  it("moves focus between cards with the arrow keys when nothing is lifted", () => {
    render(<KanbanBoard columns={columns} onMoveCard={() => {}} />);
    const alpha = surface("Item Alpha");
    alpha.focus();
    key(alpha, "ArrowDown");
    expect(document.activeElement).toBe(surface("Item Beta"));
    key(surface("Item Beta"), "ArrowRight");
    expect(document.activeElement).toBe(surface("Item Delta"));
  });

  it("moves a card through the Move to menu", async () => {
    const onMove = vi.fn();
    render(<Stateful onMove={onMove} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item Beta" }));
    const menu = await screen.findByRole("menu", { name: "Move Item Beta" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Move up",
      "Move down",
      "Backlog",
      "In review",
      "Done",
    ]);
    expect(
      (within(menu).getByRole("menuitem", { name: "Move down" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (within(menu).getByRole("menuitem", { name: "Backlog" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Done" }));
    });
    expect(onMove).toHaveBeenCalledWith({
      cardId: "beta",
      fromColumnId: "backlog",
      toColumnId: "done",
      toIndex: 0,
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Moved Item Beta to position 1 of 1 in Done.",
    );
    expect(
      within(screen.getByRole("region", { name: "Done" })).getByRole("button", {
        name: "Item Beta",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("moves a card up through the menu", async () => {
    const onMove = vi.fn();
    render(<Stateful onMove={onMove} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item Delta" }));
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move up" }));
    expect(onMove).toHaveBeenCalledWith({
      cardId: "delta",
      fromColumnId: "review",
      toColumnId: "review",
      toIndex: 0,
    });
  });
});
