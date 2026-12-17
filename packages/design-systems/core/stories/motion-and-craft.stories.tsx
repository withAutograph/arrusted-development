import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  BodyPortalPopover,
  Button,
  IconButton,
  Modal,
  SegmentedControl,
  Sheet,
  ToastProvider,
  Tooltip,
  useToast,
} from "../components";
import { Bolt, Check, Comment, Plus, Refresh, Search, Trash } from "../icons";

const meta = {
  title: "Design System/Motion & Craft",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function SectionCard(props: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <section className="rounded-[var(--radius-card)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-5)] shadow-[var(--shadow-card-soft)]">
      <div className="mb-[var(--space-4)]">
        <h2 className="m-0 text-[length:var(--text-title)] font-[var(--font-weight-semibold)] tracking-[var(--tracking-tight)] text-[var(--color-text-primary)]">
          {props.title}
        </h2>
        <p className="mt-[var(--space-1)] mb-0 text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
          {props.subtitle}
        </p>
      </div>
      {props.children}
    </section>
  );
}

function TactilePlaygroundInner() {
  const toast = useToast();
  const [slowMo, setSlowMo] = useState<"1x" | "3x">("1x");
  const [queueFilter, setQueueFilter] = useState<"needs_you" | "in_progress" | "closed">(
    "needs_you",
  );
  const [viewMode, setViewMode] = useState<"table" | "board" | "timeline">("table");
  const [fastTab, setFastTab] = useState<"overview" | "changes" | "audit">("overview");
  const [leftPopoverOpen, setLeftPopoverOpen] = useState(false);
  const [rightPopoverOpen, setRightPopoverOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [decisionStatus, setDecisionStatus] = useState<"pending" | "approved" | "discarded">(
    "pending",
  );

  const leftAnchorRef = useRef<HTMLSpanElement | null>(null);
  const rightAnchorRef = useRef<HTMLSpanElement | null>(null);

  const scale = slowMo === "3x" ? 3 : 1;

  // Apply duration overrides on :root so portaled Modal, BodyPortalPopover,
  // and Toast surfaces inherit 3x slow-mo alongside inline controls.
  useEffect(() => {
    const root = document.documentElement;
    const entries: Array<[string, string]> = [
      ["--duration-fast", `${120 * scale}ms`],
      ["--duration-press", `${120 * scale}ms`],
      ["--duration-tooltip", `${150 * scale}ms`],
      ["--duration-popover", `${160 * scale}ms`],
      ["--duration-medium", `${200 * scale}ms`],
      ["--duration-sheet", `${220 * scale}ms`],
      ["--duration-modal-enter", `${200 * scale}ms`],
      ["--duration-modal-exit", `${120 * scale}ms`],
    ];
    for (const [token, value] of entries) {
      root.style.setProperty(token, value);
    }
    return () => {
      for (const [token] of entries) {
        root.style.removeProperty(token);
      }
    };
  }, [scale]);

  return (
    <div className="min-h-screen bg-[var(--color-bg-page)] px-[var(--space-6)] py-[var(--space-6)] pb-32 text-[var(--color-text-primary)]">
      <div className="mx-auto flex max-w-4xl flex-col gap-[var(--space-5)]">
        <header className="flex flex-wrap items-center justify-between gap-[var(--space-4)]">
          <div>
            <p className="m-0 text-[length:var(--text-micro)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
              Interactive Tactile Preview
            </p>
            <h1 className="mt-[var(--space-1)] mb-0 text-[length:var(--text-record-detail-title)] font-[var(--font-weight-semibold)] tracking-[var(--tracking-tight)]">
              Motion &amp; Craft Playground
            </h1>
            <p className="mt-[var(--space-1)] mb-0 text-[length:var(--text-body)] text-[var(--color-text-secondary)]">
              Click, press, hover, and open overlays to feel the easing curves, press physics, and
              tooltip handoff.
            </p>
          </div>
          <div className="flex items-center gap-[var(--space-2)]">
            <span className="text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-text-muted)]">
              Speed
            </span>
            <SegmentedControl
              ariaLabel="Playback speed"
              size="sm"
              intent="neutral"
              value={slowMo}
              onChange={setSlowMo}
              options={[
                { value: "1x", label: "1x Real" },
                { value: "3x", label: "3x Slow-Mo" },
              ]}
            />
          </div>
        </header>

        <SectionCard
          title="1. Tactile Press Feedback (120ms ease-out, scale 0.97)"
          subtitle="Click and hold each button. Every intent now shares the same crisp press scale and deceleration curve."
        >
          <div className="flex flex-wrap items-center gap-[var(--space-3)]">
            <Button intent="primary" leading={<Check className="size-4" />}>
              Approve draft
            </Button>
            <Button intent="primary-strong">Publish release</Button>
            <Button intent="secondary" leading={<Comment className="size-4" />}>
              Add note
            </Button>
            <Button intent="ghost" leading={<Refresh className="size-4" />}>
              Refresh
            </Button>
            <Button intent="danger" leading={<Trash className="size-4" />}>
              Discard
            </Button>
          </div>
        </SectionCard>

        <SectionCard
          title="2. Adjacent Tooltips (250ms first hover → 0ms handoff)"
          subtitle="Hover the first icon until its tooltip appears, then sweep across the row. Adjacent tooltips open instantly with zero flicker."
        >
          <div className="inline-flex items-center gap-[var(--space-1)] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] p-[var(--space-1)]">
            <Tooltip content="Search records (⌘K)">
              <IconButton label="Search" icon={<Search />} />
            </Tooltip>
            <Tooltip content="Quick action (F)">
              <IconButton label="Quick action" icon={<Bolt />} />
            </Tooltip>
            <Tooltip content="New record (N)">
              <IconButton label="New" icon={<Plus />} />
            </Tooltip>
            <Tooltip content="Add comment (C)">
              <IconButton label="Comment" icon={<Comment />} />
            </Tooltip>
            <Tooltip content="Refresh data (R)">
              <IconButton label="Refresh" icon={<Refresh />} />
            </Tooltip>
          </div>
        </SectionCard>

        <SectionCard
          title="3. Sliding Morph vs. Instant High-Frequency Switch"
          subtitle="Segmented controls morph smoothly (180ms ease-in-out). High-frequency tab switches stay 0ms so repeated clicks never feel laggy."
        >
          <div className="flex flex-col gap-[var(--space-4)]">
            <div className="flex flex-wrap items-center gap-[var(--space-4)]">
              <SegmentedControl
                ariaLabel="Decision inbox filter"
                intent="primary"
                value={queueFilter}
                onChange={setQueueFilter}
                options={[
                  { value: "needs_you", label: "Needs you", count: 4 },
                  { value: "in_progress", label: "In progress", count: 2 },
                  { value: "closed", label: "Closed" },
                ]}
              />
              <SegmentedControl
                ariaLabel="View mode"
                intent="neutral"
                value={viewMode}
                onChange={setViewMode}
                options={[
                  { value: "table", label: "Table" },
                  { value: "board", label: "Board" },
                  { value: "timeline", label: "Timeline" },
                ]}
              />
            </div>

            <div className="border-t border-[var(--color-border-subtle)] pt-[var(--space-3)]">
              <div className="mb-[var(--space-2)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                High-frequency switcher (0ms — intentionally un-animated):
              </div>
              <div className="inline-flex gap-[var(--space-1)] border-b border-[var(--color-border-subtle)]">
                {(["overview", "changes", "audit"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFastTab(tab)}
                    className={`border-b-2 px-[var(--space-3)] py-[var(--space-1-5)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] capitalize ${
                      fastTab === tab
                        ? "border-[var(--color-action-primary)] text-[var(--color-text-primary)]"
                        : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="4. Origin-Aware Popovers, Modals, Sheets & Toasts"
          subtitle="Popovers scale from 0.95 at their trigger corner. Modals enter AND exit with ease-out (never ease-in). Sheets and toasts glide in cleanly."
        >
          <div className="flex flex-wrap items-center justify-between gap-[var(--space-3)]">
            <div className="flex flex-wrap items-center gap-[var(--space-2)]">
              <span ref={leftAnchorRef} className="inline-flex">
                <Button intent="secondary" onClick={() => setLeftPopoverOpen((v) => !v)}>
                  Popover (start)
                </Button>
              </span>
              <BodyPortalPopover
                anchorRef={leftAnchorRef}
                open={leftPopoverOpen}
                onClose={() => setLeftPopoverOpen(false)}
                ariaLabel="Start-aligned popover"
                align="start"
              >
                <div className="w-60 p-[var(--space-3)] text-[length:var(--text-control-sm)]">
                  <div className="font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                    Origin: top-left
                  </div>
                  <p className="mt-[var(--space-1)] mb-0 text-[var(--color-text-muted)]">
                    Scales from 0.95 anchored directly to the button&apos;s left edge.
                  </p>
                </div>
              </BodyPortalPopover>

              <Button intent="secondary" onClick={() => setModalOpen(true)}>
                Open Modal
              </Button>
              <Button intent="secondary" onClick={() => setSheetOpen(true)}>
                Open Sheet
              </Button>
              <Button
                intent="secondary"
                onClick={() =>
                  toast.success("Approved 3 staged changes", {
                    action: { label: "Undo", onClick: () => toast.info("Reverted draft") },
                  })
                }
              >
                Fire Toast
              </Button>
            </div>

            <div>
              <span ref={rightAnchorRef} className="inline-flex">
                <Button intent="secondary" onClick={() => setRightPopoverOpen((v) => !v)}>
                  Popover (end)
                </Button>
              </span>
              <BodyPortalPopover
                anchorRef={rightAnchorRef}
                open={rightPopoverOpen}
                onClose={() => setRightPopoverOpen(false)}
                ariaLabel="End-aligned popover"
                align="end"
              >
                <div className="w-60 p-[var(--space-3)] text-[length:var(--text-control-sm)]">
                  <div className="font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                    Origin: top-right
                  </div>
                  <p className="mt-[var(--space-1)] mb-0 text-[var(--color-text-muted)]">
                    Right-edge toolbar menus expand from their top-right corner.
                  </p>
                </div>
              </BodyPortalPopover>
            </div>
          </div>
        </SectionCard>
      </div>

      {/* Crisp opaque floating decision bar */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[var(--space-5)] z-[var(--z-popover)] flex justify-center px-[var(--space-4)]">
        <div className="pointer-events-auto flex items-center gap-[var(--space-3)] rounded-[var(--radius-pill)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-[var(--space-4)] py-[var(--space-2)] shadow-[var(--shadow-raised)]">
          <div className="flex items-center gap-[var(--space-2)] text-[length:var(--text-control-sm)]">
            <span
              className={`size-2 rounded-full ${
                decisionStatus === "approved"
                  ? "bg-[var(--color-status-success)]"
                  : decisionStatus === "discarded"
                    ? "bg-[var(--color-status-danger)]"
                    : "bg-[var(--color-action-primary)]"
              }`}
            />
            <span className="font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
              {decisionStatus === "approved"
                ? "Draft approved"
                : decisionStatus === "discarded"
                  ? "Draft discarded"
                  : "3 staged changes ready"}
            </span>
          </div>
          <div className="h-4 w-px bg-[var(--color-border-strong)]" />
          <div className="flex items-center gap-[var(--space-1-5)]">
            {decisionStatus === "pending" ? (
              <>
                <Button
                  size="xs"
                  intent="ghost"
                  onClick={() => {
                    setDecisionStatus("discarded");
                    toast.info("Draft discarded", {
                      action: { label: "Undo", onClick: () => setDecisionStatus("pending") },
                    });
                  }}
                >
                  Discard
                </Button>
                <Button
                  size="xs"
                  intent="primary"
                  leading={<Check className="size-3.5" />}
                  onClick={() => {
                    setDecisionStatus("approved");
                    toast.success("Merged 3 changes");
                  }}
                >
                  Approve
                </Button>
              </>
            ) : (
              <Button size="xs" intent="secondary" onClick={() => setDecisionStatus("pending")}>
                Reset preview
              </Button>
            )}
          </div>
        </div>
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Review staged changes"
        description="Notice how both enter and exit use ease-out so dismissing feels immediate."
        size="sm"
        actions={
          <div className="flex justify-end gap-[var(--space-2)]">
            <Button intent="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              intent="primary"
              onClick={() => {
                setModalOpen(false);
                toast.success("Changes applied");
              }}
            >
              Confirm
            </Button>
          </div>
        }
      >
        <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-secondary)]">
          Try toggling <strong>3x Slow-Mo</strong> at the top of the page and opening/closing this
          modal to inspect the deceleration curve.
        </p>
      </Modal>

      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        eyebrow="Record detail"
        title="Senior Staff Engineer"
        backdrop
        footer={
          <div className="flex justify-end gap-[var(--space-2)]">
            <Button intent="secondary" onClick={() => setSheetOpen(false)}>
              Close
            </Button>
          </div>
        }
      >
        <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-secondary)]">
          Slides in over 220ms with <code>--ease-out</code> and respects{" "}
          <code>prefers-reduced-motion</code>.
        </p>
      </Sheet>
    </div>
  );
}

export const InteractivePlayground: Story = {
  render: () => (
    <ToastProvider>
      <TactilePlaygroundInner />
    </ToastProvider>
  ),
};
