import { useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button, Card, FieldFrame, Select, TextArea, TextField } from "../components";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FormModal } from "../components/FormModal";
import { Modal, type ModalSize } from "../components/Overlays";

/*
 * Every story opens its modal on load so the screenshot shows it. Close it
 * and use the trigger button to try focus return, Escape and the backdrop.
 */
const meta = {
  title: "Design System/Modals",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
        <div className="mx-auto grid max-w-[960px] gap-[var(--space-4)]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

function PageBehind(props: { children: ReactNode }) {
  return (
    <Card title="Items">
      <div className="grid gap-[var(--space-3)]">
        <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-secondary)]">
          Item Alpha, Item Beta and Item Gamma belong to Group A. Acme owns all three.
        </p>
        <div className="flex flex-wrap gap-[var(--space-2)]">{props.children}</div>
      </div>
    </Card>
  );
}

function FooterActions(props: { children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-[var(--space-2)] sm:flex-row sm:justify-end">
      {props.children}
    </div>
  );
}

function ItemFields() {
  return (
    <div className="grid gap-[var(--space-4)]">
      <FieldFrame label="Name">
        <TextField defaultValue="Item Alpha" />
      </FieldFrame>
      <FieldFrame label="Group">
        <Select
          defaultValue="a"
          options={[
            { value: "a", label: "Group A" },
            { value: "b", label: "Group B" },
          ]}
        />
      </FieldFrame>
    </div>
  );
}

function SizeFixture(props: { size: ModalSize; label: string }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <PageBehind>
        <Button intent="primary" onClick={() => setOpen(true)}>
          Open {props.label} modal
        </Button>
      </PageBehind>
      <Modal
        open={open}
        size={props.size}
        title={`${props.label} modal`}
        description="Edit the item details. Changes apply to Group A."
        onClose={() => setOpen(false)}
        actions={
          <FooterActions>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button intent="primary" onClick={() => setOpen(false)}>
              Save
            </Button>
          </FooterActions>
        }
      >
        <ItemFields />
      </Modal>
    </>
  );
}

export const SizeSmall: Story = { render: () => <SizeFixture size="sm" label="Small" /> };
export const SizeMedium: Story = { render: () => <SizeFixture size="md" label="Medium" /> };
export const SizeLarge: Story = { render: () => <SizeFixture size="lg" label="Large" /> };
export const SizeExtraLarge: Story = {
  render: () => <SizeFixture size="xl" label="Extra large" />,
};
export const SizeFull: Story = { render: () => <SizeFixture size="full" label="Full" /> };

function LongBodyFixture() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <PageBehind>
        <Button intent="primary" onClick={() => setOpen(true)}>
          Open terms
        </Button>
      </PageBehind>
      <Modal
        open={open}
        size="md"
        title="Review terms for Acme"
        description="Scroll to read every section. The header and footer stay in place."
        onClose={() => setOpen(false)}
        actions={
          <FooterActions>
            <Button onClick={() => setOpen(false)}>Close</Button>
            <Button intent="primary" onClick={() => setOpen(false)}>
              Accept terms
            </Button>
          </FooterActions>
        }
      >
        <div className="grid gap-[var(--space-4)]">
          {Array.from({ length: 12 }, (_, index) => (
            <section key={index} className="grid gap-[var(--space-1)]">
              <h3 className="m-0 text-[length:var(--text-title)] font-[var(--font-weight-semibold)]">
                Section {index + 1}
              </h3>
              <p className="m-0 text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-secondary)]">
                Acme and Beta Corp agree that Item Alpha remains in Group A for Level {index + 1}.
                Either party can end this section with thirty days of written notice. Notices go to
                the address on file.
              </p>
            </section>
          ))}
        </div>
      </Modal>
    </>
  );
}

export const LongScrollingBody: Story = { render: () => <LongBodyFixture /> };

function ConfirmFixture(props: { initialPending?: boolean }) {
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(props.initialPending ?? false);
  return (
    <>
      <PageBehind>
        <Button intent="primary" onClick={() => setOpen(true)}>
          Publish Item Alpha
        </Button>
      </PageBehind>
      <ConfirmDialog
        open={open}
        title="Publish Item Alpha?"
        consequence="Everyone in Group A sees the new version at once."
        confirmLabel="Publish"
        pending={pending}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setPending(true);
          window.setTimeout(() => {
            setPending(false);
            setOpen(false);
          }, 1500);
        }}
      />
    </>
  );
}

export const Confirm: Story = { render: () => <ConfirmFixture /> };
export const ConfirmPending: Story = { render: () => <ConfirmFixture initialPending /> };

function DangerConfirmFixture() {
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  return (
    <>
      <PageBehind>
        <Button intent="danger" onClick={() => setOpen(true)}>
          Delete Acme
        </Button>
      </PageBehind>
      <ConfirmDialog
        open={open}
        tone="danger"
        title="Delete Acme?"
        consequence="Acme and its 3 items are removed. You cannot undo this."
        confirmLabel="Delete Acme"
        requireText="Acme"
        pending={pending}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setPending(true);
          window.setTimeout(() => {
            setPending(false);
            setOpen(false);
          }, 1500);
        }}
      />
    </>
  );
}

export const DangerConfirmTypedWord: Story = { render: () => <DangerConfirmFixture /> };

function FormFixture(props: { failSubmit?: boolean }) {
  const initial = { name: "Item Alpha", notes: "Owned by Acme." };
  const [open, setOpen] = useState(true);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const dirty = draft.name !== saved.name || draft.notes !== saved.notes;
  return (
    <>
      <PageBehind>
        <Button
          intent="primary"
          onClick={() => {
            setDraft(saved);
            setOpen(true);
          }}
        >
          Edit {saved.name}
        </Button>
      </PageBehind>
      <FormModal
        open={open}
        title="Edit item"
        description={
          props.failSubmit
            ? "Save fails on purpose so the error banner shows."
            : "Change a field, then close to see the discard question."
        }
        dirty={dirty}
        onClose={() => {
          setDraft(saved);
          setOpen(false);
        }}
        onSubmit={async () => {
          await new Promise((resolve) => window.setTimeout(resolve, 1200));
          if (props.failSubmit) {
            throw new Error("Beta Corp already uses this name. Choose another name.");
          }
          setSaved(draft);
          setOpen(false);
        }}
      >
        <FieldFrame label="Name" required>
          <TextField
            name="name"
            required
            value={draft.name}
            onValueChange={(name) => setDraft((current) => ({ ...current, name }))}
          />
        </FieldFrame>
        <FieldFrame label="Notes">
          <TextArea
            name="notes"
            rows={3}
            value={draft.notes}
            onValueChange={(notes) => setDraft((current) => ({ ...current, notes }))}
          />
        </FieldFrame>
      </FormModal>
    </>
  );
}

export const FormWithDirtyGuard: Story = { render: () => <FormFixture /> };
export const FormSubmitError: Story = { render: () => <FormFixture failSubmit /> };
