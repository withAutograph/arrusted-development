import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { FloatingDecisionBar } from "../FloatingDecisionBar";

afterEach(cleanup);

describe("FloatingDecisionBar", () => {
  it("renders summary and actions and invokes click handlers", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    const onDiscard = vi.fn();

    render(
      <FloatingDecisionBar
        summary="3 changes"
        tone="info"
        actions={[
          { id: "discard", label: "Discard", intent: "ghost", onClick: onDiscard },
          {
            id: "approve",
            label: "Approve",
            intent: "primary",
            shortcut: "⌘↵",
            onClick: onApprove,
          },
        ]}
      />,
    );

    expect(screen.getByRole("region", { name: "Decision actions" })).toBeInTheDocument();
    expect(screen.getByText("3 changes")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Approve/ }));
    expect(onApprove).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Discard/ }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("supports Cmd+Enter primary shortcut when enabled and respects disabled/loading", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();

    const { rerender } = render(
      <FloatingDecisionBar
        summary="Ready to merge"
        enablePrimaryShortcut
        actions={[{ id: "approve", label: "Merge", intent: "primary", onClick: onApprove }]}
      />,
    );

    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onApprove).toHaveBeenCalledTimes(1);

    rerender(
      <FloatingDecisionBar
        summary="Merging..."
        enablePrimaryShortcut
        actions={[
          { id: "approve", label: "Merge", intent: "primary", loading: true, onClick: onApprove },
        ]}
      />,
    );

    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onApprove).toHaveBeenCalledTimes(1);
  });
});
