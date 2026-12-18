import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ConfirmDialog } from "../ConfirmDialog";
import { FloatingDecisionBar } from "../FloatingDecisionBar";
import { Modal } from "../Overlays";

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

  it("ignores Cmd+Enter when hidden, when typing in an input, or when already prevented", async () => {
    const user = userEvent.setup();
    const onVisible = vi.fn();
    const onHidden = vi.fn();
    const onSecond = vi.fn();

    render(
      <div>
        <textarea aria-label="Draft reply" />
        <div style={{ display: "none" }}>
          <FloatingDecisionBar
            enablePrimaryShortcut
            actions={[{ id: "hidden", label: "Hidden", intent: "primary", onClick: onHidden }]}
          />
        </div>
        <FloatingDecisionBar
          enablePrimaryShortcut
          actions={[{ id: "first", label: "First", intent: "primary", onClick: onVisible }]}
        />
        <FloatingDecisionBar
          enablePrimaryShortcut
          actions={[{ id: "second", label: "Second", intent: "primary", onClick: onSecond }]}
        />
      </div>,
    );

    // Typing inside textarea should not trigger any bar
    await user.click(screen.getByLabelText("Draft reply"));
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onVisible).not.toHaveBeenCalled();
    expect(onHidden).not.toHaveBeenCalled();
    expect(onSecond).not.toHaveBeenCalled();

    // Outside inputs: hidden bar does not fire; only the first visible bar handles the event
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onHidden).not.toHaveBeenCalled();
    expect(onVisible).toHaveBeenCalledTimes(1);
    expect(onSecond).not.toHaveBeenCalled();

    // When focus is inside the second bar, Cmd+Enter dispatches to the focused bar
    screen.getByRole("button", { name: "Second" }).focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onVisible).toHaveBeenCalledTimes(1);
    expect(onSecond).toHaveBeenCalledTimes(1);
  });

  it("ignores Cmd+Enter when the inner action region is hidden via className", async () => {
    const user = userEvent.setup();
    const onHiddenClass = vi.fn();

    render(
      <>
        <style>{".test-hidden { display: none; }"}</style>
        <FloatingDecisionBar
          enablePrimaryShortcut
          className="test-hidden"
          actions={[{ id: "approve", label: "Approve", intent: "primary", onClick: onHiddenClass }]}
        />
      </>,
    );

    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onHiddenClass).not.toHaveBeenCalled();
  });

  it("suppresses background bars while a Modal is open, but allows a bar inside the Modal", async () => {
    const user = userEvent.setup();
    const onBackground = vi.fn();
    const onInsideModal = vi.fn();

    render(
      <div>
        <FloatingDecisionBar
          enablePrimaryShortcut
          actions={[
            { id: "bg", label: "Approve background", intent: "primary", onClick: onBackground },
          ]}
        />
        <Modal open onClose={() => {}} title="Confirm action">
          <button type="button">Dialog button</button>
          <FloatingDecisionBar
            enablePrimaryShortcut
            actions={[
              { id: "in-modal", label: "Confirm modal", intent: "primary", onClick: onInsideModal },
            ]}
          />
        </Modal>
      </div>,
    );

    screen.getByRole("button", { name: "Dialog button" }).focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onBackground).not.toHaveBeenCalled();
    expect(onInsideModal).toHaveBeenCalledTimes(1);
  });

  it("suppresses background bars while a ConfirmDialog (alertdialog) is open", async () => {
    const user = userEvent.setup();
    const onBackground = vi.fn();

    render(
      <div>
        <FloatingDecisionBar
          enablePrimaryShortcut
          actions={[
            { id: "bg", label: "Approve background", intent: "primary", onClick: onBackground },
          ]}
        />
        <ConfirmDialog
          open
          title="Discard draft?"
          consequence="This cannot be undone."
          confirmLabel="Discard"
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      </div>,
    );

    screen.getByRole("button", { name: "Cancel" }).focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onBackground).not.toHaveBeenCalled();
  });
});
