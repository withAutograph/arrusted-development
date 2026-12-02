import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  KanbanBoard,
  KanbanBoardComposition,
  applyKanbanMove,
  type KanbanColumnSpec,
  type KanbanMove,
} from "../compositions/KanbanBoard";
import { validateKanbanBoardSpec } from "../compositions/KanbanBoard.validation";

const meta = {
  title: "Design System/Compositions/Kanban",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)] max-sm:p-[var(--space-4)]">
        <div className="mx-auto grid max-w-[1240px] gap-[var(--space-4)]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const reviewColumns: KanbanColumnSpec[] = [
  {
    id: "backlog",
    title: "Backlog",
    tone: "neutral",
    cards: [
      {
        id: "alpha",
        title: "Item Alpha",
        subtitle: "Acme",
        badges: [{ label: "High", tone: "danger" }],
        avatarName: "Jordan Lee",
        meta: ["Due Oct 3"],
      },
      {
        id: "beta",
        title: "Item Beta",
        subtitle: "Beta Corp",
        badges: [{ label: "Group A", tone: "info" }],
        meta: ["Due Oct 9", "3 attachments"],
      },
      {
        id: "gamma",
        title: "Item Gamma needs a longer title that wraps onto a second line",
        subtitle: "Acme",
        avatarName: "Sam Rivera",
      },
    ],
  },
  {
    id: "review",
    title: "In review",
    tone: "info",
    limit: 3,
    cards: [
      {
        id: "delta",
        title: "Item Delta",
        subtitle: "Beta Corp",
        badges: [
          { label: "Level 1", tone: "neutral" },
          { label: "Blocked", tone: "warning" },
        ],
        avatarName: "Avery Chen",
        meta: ["Due Sep 30"],
      },
      {
        id: "epsilon",
        title: "Item Epsilon",
        subtitle: "Acme",
        avatarName: "Jordan Lee",
        meta: ["$12,400"],
      },
    ],
  },
  {
    id: "approved",
    title: "Approved",
    tone: "success",
    cards: [
      {
        id: "zeta",
        title: "Item Zeta",
        subtitle: "Group B",
        badges: [{ label: "Ready", tone: "success" }],
        avatarName: "Priya Nair",
      },
    ],
  },
  { id: "done", title: "Done", tone: "neutral", cards: [] },
];

function StatefulBoard(props: { initial: KanbanColumnSpec[] }) {
  const [columns, setColumns] = useState(props.initial);
  const [lastMove, setLastMove] = useState<KanbanMove | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <>
      <KanbanBoard
        ariaLabel="Review queue"
        columns={columns}
        onMoveCard={(move) => {
          setLastMove(move);
          setColumns((current) => applyKanbanMove(current, move));
        }}
        onCardOpen={setOpened}
      />
      <p className="m-0 text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
        {lastMove
          ? `Last move: ${lastMove.cardId} from ${lastMove.fromColumnId} to ${lastMove.toColumnId} at index ${lastMove.toIndex}.`
          : "Drag a card, use the card menu, or focus a card and press Space."}
        {opened ? ` Opened: ${opened}.` : ""}
      </p>
    </>
  );
}

export const Interactive: Story = {
  render: () => <StatefulBoard initial={reviewColumns} />,
};

export const ReadOnly: Story = {
  render: () => (
    <KanbanBoardComposition
      spec={{
        type: "kanban_board",
        title: "Review queue",
        description: "A snapshot. The board shows no drag affordance without a move callback.",
        config: validateKanbanBoardSpec({
          columns: reviewColumns.map((column) => ({
            ...column,
            cards: column.cards.map((card) => ({ ...card, href: `#${card.id}` })),
          })),
        }),
      }}
    />
  ),
};

export const OverLimit: Story = {
  render: () => (
    <StatefulBoard
      initial={[
        {
          id: "queue",
          title: "Queue",
          tone: "info",
          limit: 2,
          cards: [
            { id: "one", title: "Item Alpha", subtitle: "Acme", avatarName: "Jordan Lee" },
            { id: "two", title: "Item Beta", subtitle: "Beta Corp" },
            {
              id: "three",
              title: "Item Gamma",
              subtitle: "Acme",
              badges: [{ label: "Late", tone: "danger" }],
            },
          ],
        },
        {
          id: "working",
          title: "Working",
          tone: "warning",
          limit: 4,
          cards: [{ id: "four", title: "Item Delta", subtitle: "Group A" }],
        },
        { id: "closed", title: "Closed", tone: "success", cards: [] },
      ]}
    />
  ),
};

export const EmptyColumns: Story = {
  render: () => (
    <StatefulBoard
      initial={[
        { id: "backlog", title: "Backlog", tone: "neutral", cards: [] },
        {
          id: "review",
          title: "In review",
          tone: "info",
          cards: [{ id: "alpha", title: "Item Alpha", subtitle: "Acme" }],
        },
        { id: "approved", title: "Approved", tone: "success", cards: [] },
        { id: "done", title: "Done", tone: "neutral", cards: [] },
      ]}
    />
  ),
};
