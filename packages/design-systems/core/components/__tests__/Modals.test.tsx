import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { DateField } from "../DateField";
import { FieldFrame, TextField } from "../FormControls";
import { FormModal } from "../FormModal";
import { BodyPortalPopover, Modal, type ModalSize } from "../Overlays";
import { Sheet } from "../sheet";

function ModalHarness(props: {
  size?: ModalSize;
  children?: ReactNode;
  withInitialFocus?: boolean;
  dismissOnBackdropClick?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const noteRef = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open item</Button>
      <Modal
        open={open}
        title="Edit Item Alpha"
        size={props.size}
        onClose={() => setOpen(false)}
        initialFocusRef={props.withInitialFocus ? noteRef : undefined}
        dismissOnBackdropClick={props.dismissOnBackdropClick}
        actions={<Button onClick={() => setOpen(false)}>Done</Button>}
      >
        {props.children ?? (
          <>
            <input aria-label="Name" />
            <input aria-label="Note" ref={noteRef} />
          </>
        )}
      </Modal>
    </>
  );
}

describe("Modal", () => {
  it("focuses the first body control, traps Tab, and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    const trigger = screen.getByRole("button", { name: "Open item" });
    await user.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Edit Item Alpha" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();

    await user.tab();
    expect(screen.getByRole("textbox", { name: "Note" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Done" })).toHaveFocus();
    // Tab from the last control wraps to the first, which is the header close.
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Done" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("moves focus to initialFocusRef", async () => {
    const user = userEvent.setup();
    render(<ModalHarness withInitialFocus />);
    await user.click(screen.getByRole("button", { name: "Open item" }));
    expect(screen.getByRole("textbox", { name: "Note" })).toHaveFocus();
  });

  it("closes on Escape and on a backdrop click, and locks page scroll while open", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    await user.click(screen.getByRole("button", { name: "Open item" }));
    expect(document.body.style.overflow).toBe("hidden");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");

    await user.click(screen.getByRole("button", { name: "Open item" }));
    fireEvent.click(screen.getByLabelText("Close modal"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the modal open on a backdrop click when backdrop dismissal is off", async () => {
    const user = userEvent.setup();
    render(<ModalHarness dismissOnBackdropClick={false} />);
    await user.click(screen.getByRole("button", { name: "Open item" }));
    expect(screen.queryByLabelText("Close modal")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes only the top modal of a stack on Escape", async () => {
    const user = userEvent.setup();
    const onCloseLower = vi.fn();
    const onCloseUpper = vi.fn();
    render(
      <>
        <Modal open title="Lower" onClose={onCloseLower}>
          <input aria-label="Lower field" />
        </Modal>
        <Modal open title="Upper" onClose={onCloseUpper}>
          <input aria-label="Upper field" />
        </Modal>
      </>,
    );
    await user.click(screen.getByRole("textbox", { name: "Upper field" }));
    await user.keyboard("{Escape}");
    expect(onCloseUpper).toHaveBeenCalledOnce();
    expect(onCloseLower).not.toHaveBeenCalled();
  });

  it("leaves Escape to an open popup inside the modal", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Modal open title="With popup" onClose={onClose}>
        <button type="button" aria-expanded="true">
          Choose group
        </button>
      </Modal>,
    );
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(["sm", "md", "lg", "xl", "full"] as const)("renders the %s size", (size) => {
    render(
      <Modal open title="Sized" size={size} onClose={() => {}}>
        Body
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Sized" });
    expect(dialog).toHaveAttribute("data-size", size);
    if (size === "full") {
      expect(dialog.className).toContain("h-full");
    } else {
      expect(dialog.className).toContain(`max-w-[var(--size-modal-${size})]`);
    }
  });

  it("disables dismissal while busy", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Modal open busy title="Saving" onClose={onClose}>
        Body
      </Modal>,
    );
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    await user.keyboard("{Escape}");
    fireEvent.click(screen.getByLabelText("Close modal"));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveFocus();
  });
});

describe("ConfirmDialog", () => {
  it("focuses Confirm for a neutral confirm and Cancel for a danger confirm", () => {
    const { rerender } = render(
      <ConfirmDialog
        open
        title="Publish Item Alpha?"
        consequence="Everyone in Group A sees the new version."
        confirmLabel="Publish"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(
      screen.getByRole("alertdialog", { name: "Publish Item Alpha?" }),
    ).toHaveAccessibleDescription("Everyone in Group A sees the new version.");
    expect(screen.getByRole("button", { name: "Publish" })).toHaveFocus();

    rerender(<></>);
    rerender(
      <ConfirmDialog
        open
        tone="danger"
        title="Delete Item Alpha?"
        consequence="The item and its history are removed."
        confirmLabel="Delete"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("shows pending on Confirm and disables Cancel", () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        pending
        title="Publish?"
        consequence="Group A sees it."
        confirmLabel="Publish"
        onConfirm={() => {}}
        onCancel={onCancel}
      />,
    );
    const confirm = screen.getByRole("button", { name: "Publish" });
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(confirm).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("enables a danger confirm only after the user types the required word", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        tone="danger"
        title="Delete Acme?"
        consequence="All items for Acme are removed."
        confirmLabel="Delete"
        requireText="Acme"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm).toBeDisabled();
    const input = screen.getByRole("textbox", { name: "Type Acme to confirm" });
    await user.type(input, "Acm");
    expect(confirm).toBeDisabled();
    await user.type(input, "e");
    expect(confirm).toBeEnabled();
    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

function FormHarness(props: { onSubmit: (data: FormData) => void | Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Item Alpha");
  return (
    <>
      <Button onClick={() => setOpen(true)}>Edit</Button>
      <FormModal
        open={open}
        title="Edit item"
        dirty={name !== "Item Alpha"}
        onClose={() => {
          setName("Item Alpha");
          setOpen(false);
        }}
        onSubmit={async (data) => {
          await props.onSubmit(data);
          setOpen(false);
        }}
      >
        <FieldFrame label="Name">
          <TextField name="name" value={name} onValueChange={setName} />
        </FieldFrame>
      </FormModal>
    </>
  );
}

describe("FormModal", () => {
  it("binds the footer submit to the form and sends the form data", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<FormHarness onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const save = screen.getByRole("button", { name: "Save" });
    const form = screen.getByRole("dialog").querySelector("form")!;
    expect(save).toHaveAttribute("form", form.id);
    expect(form.contains(save)).toBe(false);

    await user.click(save);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect((onSubmit.mock.calls[0]![0] as FormData).get("name")).toBe("Item Alpha");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes a clean form at once and asks inside the footer before it discards a dirty one", async () => {
    const user = userEvent.setup();
    render(<FormHarness onSubmit={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), " v2");
    await user.keyboard("{Escape}");

    // One dialog only: the question lives in the same modal's footer.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText("Discard changes?")).toBeVisible();
    const keep = screen.getByRole("button", { name: "Keep editing" });
    expect(keep).toHaveFocus();

    await user.click(keep);
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Item Alpha v2");

    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
  });

  it("clears the discard confirmation when the form becomes clean again", async () => {
    const user = userEvent.setup();
    render(<FormHarness onSubmit={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const input = screen.getByRole("textbox", { name: "Name" });
    await user.type(input, "!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Discard changes?")).toBeVisible();

    await user.type(input, "{Backspace}");
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
    expect(input).toHaveFocus();

    await user.type(input, "?");
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it("shows pending while the save runs and a banner when it fails", async () => {
    const user = userEvent.setup();
    let reject: (error: Error) => void = () => {};
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((_, rejectPromise) => {
          reject = rejectPromise;
        }),
    );
    render(<FormHarness onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Name" })).toBeDisabled();

    await act(async () => {
      reject(new Error("The server rejected the name."));
    });
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("Could not save changes");
    expect(banner).toHaveTextContent("The server rejected the name.");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(save).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("textbox", { name: "Name" })).toBeEnabled();
  });

  it("ignores pending and rejected submissions from a closed modal session after reopening", async () => {
    const user = userEvent.setup();
    let rejectFirst: (error: Error) => void = () => {};
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((_, rejectPromise) => {
          rejectFirst = rejectPromise;
        }),
    );

    const { rerender } = render(
      <FormModal open title="Edit item" onClose={() => {}} onSubmit={onSubmit}>
        <FieldFrame label="Name">
          <TextField name="name" defaultValue="Item Alpha" />
        </FieldFrame>
      </FormModal>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute("aria-busy", "true");

    // Host closes and reopens the same FormModal instance before the first save settles.
    rerender(
      <FormModal open={false} title="Edit item" onClose={() => {}} onSubmit={onSubmit}>
        <FieldFrame label="Name">
          <TextField name="name" defaultValue="Item Alpha" />
        </FieldFrame>
      </FormModal>,
    );
    rerender(
      <FormModal open title="Edit item" onClose={() => {}} onSubmit={onSubmit}>
        <FieldFrame label="Name">
          <TextField name="name" defaultValue="Item Beta" />
        </FieldFrame>
      </FormModal>,
    );

    expect(screen.getByRole("button", { name: "Save" })).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("textbox", { name: "Name" })).toBeEnabled();

    await act(async () => {
      rejectFirst(new Error("Stale submission failure"));
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toBeEnabled();
  });
});

describe("Modal Escape with popups", () => {
  function DateFieldInModal(props: { onClose: () => void }) {
    const [value, setValue] = useState("2026-09-01");
    return (
      <Modal open title="Schedule" onClose={props.onClose}>
        <DateField ariaLabel="Start date" value={value} onChange={setValue} />
      </Modal>
    );
  }

  it("closes an open date field first and the modal on the next Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DateFieldInModal onClose={onClose} />);
    const trigger = screen.getByRole("button", { name: "Start date" });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes a portaled popover first and keeps the modal open", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    function PortalInModal() {
      const anchorRef = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(true);
      return (
        <Modal open title="Filters" onClose={onClose}>
          <button ref={anchorRef} type="button" aria-expanded={open} aria-haspopup="dialog">
            Group
          </button>
          <BodyPortalPopover
            anchorRef={anchorRef}
            open={open}
            onClose={() => setOpen(false)}
            ariaLabel="Group options"
          >
            <input aria-label="Search groups" />
          </BodyPortalPopover>
        </Modal>
      );
    }
    render(<PortalInModal />);
    screen.getByRole("textbox", { name: "Search groups" }).focus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Group options" })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps a sheet under the modal open while a popup takes Escape", async () => {
    const user = userEvent.setup();
    const onSheetClose = vi.fn();
    const onModalClose = vi.fn();
    render(
      <Sheet open title="Item Alpha" onClose={onSheetClose}>
        <p>Details</p>
        <DateFieldInModal onClose={onModalClose} />
      </Sheet>,
    );
    await user.click(screen.getByRole("button", { name: "Start date" }));

    await user.keyboard("{Escape}");
    expect(onSheetClose).not.toHaveBeenCalled();
    expect(onModalClose).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(onModalClose).toHaveBeenCalledTimes(1);
    expect(onSheetClose).not.toHaveBeenCalled();
  });

  it("still closes a sheet on Escape when no modal is open", async () => {
    const user = userEvent.setup();
    const onSheetClose = vi.fn();
    render(
      <Sheet open title="Item Alpha" onClose={onSheetClose}>
        <p>Details</p>
      </Sheet>,
    );
    await user.keyboard("{Escape}");
    expect(onSheetClose).toHaveBeenCalledWith("escape");
  });
});
