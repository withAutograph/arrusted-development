// Mount-motion gating and auto-scroll tests for MessageThread.

import { describe, expect, it } from "vite-plus/test";
import { render } from "@testing-library/react";

import { MessageThread } from "../Message";
import type { ChatMessageView } from "../types";

const history: readonly ChatMessageView[] = [
  { id: "u1", role: "human", parts: [{ kind: "text", text: "First question" }] },
  { id: "a1", role: "agent", parts: [{ kind: "text", text: "First answer" }] },
];

// The class marker the mount animation attaches (see Message.tsx CHAT_IN).
const animatedCount = (root: HTMLElement): number =>
  root.querySelectorAll('[class*="chat-in"]').length;

// The AgentAvatar sparkle mark renders as an aria-hidden span (see AgentAvatar.tsx).
const avatarCount = (root: HTMLElement): number =>
  root.querySelectorAll('span[aria-hidden="true"]').length;

describe("AgentMessage rendering", () => {
  it("renders nothing for an empty agent shell", () => {
    const emptyShell: readonly ChatMessageView[] = [
      { id: "u1", role: "human", parts: [{ kind: "text", text: "Bump Engineering." }] },
      { id: "a1", role: "agent", parts: [{ kind: "text", text: "" }] },
    ];
    const { container } = render(<MessageThread messages={emptyShell} />);
    expect(avatarCount(container)).toBe(0);
  });

  it("renders an avatar for a non-empty agent turn", () => {
    const settled: readonly ChatMessageView[] = [
      { id: "u1", role: "human", parts: [{ kind: "text", text: "Bump Engineering." }] },
      { id: "a1", role: "agent", parts: [{ kind: "text", text: "Drafted a bump." }] },
    ];
    const { container, getByText } = render(<MessageThread messages={settled} />);
    expect(getByText("Drafted a bump.")).toBeTruthy();
    expect(avatarCount(container)).toBe(1);
  });
});

describe("MessageThread mount motion and auto-scroll", () => {
  it("does not animate any pre-existing turn on mount (remount replay guard)", () => {
    const { container } = render(<MessageThread messages={history} />);
    expect(animatedCount(container)).toBe(0);
  });

  it("animates only turns appended after the initial mount and scrolls to the newest message", () => {
    const { container, getByText, rerender } = render(<MessageThread messages={history} />);
    expect(animatedCount(container)).toBe(0);

    const viewport = container.querySelector("[data-thread-viewport]") as HTMLDivElement;
    expect(viewport).toBeTruthy();
    let simulatedHeight = 420;
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      get: () => simulatedHeight,
    });

    const withNewTurn: readonly ChatMessageView[] = [
      ...history,
      { id: "u2", role: "human", parts: [{ kind: "text", text: "A brand new turn" }] },
    ];
    rerender(<MessageThread messages={withNewTurn} />);
    expect(getByText("A brand new turn")).toBeTruthy();
    expect(animatedCount(container)).toBe(1);
    expect(viewport.scrollTop).toBe(420);

    simulatedHeight = 680;
    rerender(
      <MessageThread
        messages={[
          ...withNewTurn,
          { id: "a2", role: "agent", parts: [{ kind: "text", text: "Second reply" }] },
        ]}
      />,
    );
    expect(viewport.scrollTop).toBe(680);
  });
});
