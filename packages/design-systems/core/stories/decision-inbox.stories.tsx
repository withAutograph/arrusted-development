import { useState, type CSSProperties, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  DecisionCard,
  FloatingDecisionBar,
  ToastProvider,
  useToast,
  type DecisionCardCheckStatus,
  type DecisionCardFigure,
} from "../components";
import {
  ReviewWorkspace,
  type ReviewQueueBucket,
  type ReviewQueueItemSpec,
} from "../compositions/workspaces";
import { Check } from "../icons";

const meta = {
  title: "Design System/Compositions/Decision Inbox",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type DecisionKind =
  | "sliders"
  | "ab_choice"
  | "batch_diff"
  | "editable_draft"
  | "merge_conflict"
  | "policy_exception"
  | "in_progress"
  | "closed";

type DecisionItem = ReviewQueueItemSpec & {
  kind: DecisionKind;
  ask: string;
  eyebrow: string;
  stakes?: string;
  checks: DecisionCardCheckStatus;
  reasoning?: string;
  secondaryLabel?: string;
};

const INITIAL_ITEMS: DecisionItem[] = [
  {
    id: "dec-comp-band",
    kind: "sliders",
    label: "Publish L6 comp band",
    ask: "Publish L6 Engineering comp band",
    eyebrow: "Comp agent · Pave Q4 · HRIS (38) · 12m ago · due Fri",
    bucket: "needs_you",
    priority: "high",
    author: "Comp agent",
    updatedAt: "12m",
    impact: "+$98.8K/yr",
    checks: {
      label: "4 of 4 checks",
      tone: "success",
      details: [
        "FY27 budget envelope — $119.5K loaded fits inside $140K remaining headroom",
        "Pay equity parity — 0.4% cohort variance (threshold < 2.0%)",
        "Pave Q4 benchmark — proposed range spans P40–P75 for SF Staff Eng",
        "Active offers sync — 3 pending offer drafts cleanly re-priced",
      ],
    },
    reasoning:
      "Pave's Q4 refresh moved the L6 market P50 to $219.5K. Drag either bound below — annual impact, incumbent distribution, and policy checks update live.",
  },
  {
    id: "dec-exception",
    kind: "policy_exception",
    label: "Principal SWE offer exception",
    ask: "Approve out-of-band Principal SWE offer?",
    eyebrow: "Elena Park · Core Platform · 11m",
    stakes: "Requires VP sign-off before offer packet goes out.",
    bucket: "needs_you",
    priority: "high",
    author: "Recruiting agent",
    updatedAt: "11m",
    impact: "+$14K cap",
    secondaryLabel: "Decline",
    checks: {
      label: "1 policy exception",
      tone: "warning",
      details: [
        { label: "Base $294,000 exceeds L7 ceiling ($280,000)", status: "warning" },
        { label: "Equity within standard grant band", status: "pass" },
        { label: "Headcount slot approved", status: "pass" },
      ],
    },
    reasoning:
      "Competing offer at $300K base; candidate reduces planned infra migration timeline by roughly one quarter.",
  },
  {
    id: "dec-vendor-renewal",
    kind: "ab_choice",
    label: "Telemetry Cloud renewal",
    ask: "Telemetry Cloud renewal?",
    eyebrow: "Procurement agent · 28m",
    stakes: "Month-to-month rate jumps +18% on Jan 15.",
    bucket: "needs_you",
    priority: "medium",
    author: "Procurement agent",
    updatedAt: "28m",
    impact: "2 options",
    checks: {
      label: "2 of 2 checks",
      tone: "success",
      details: ["DPA approved by Legal", "Auto-renewal removed"],
    },
    reasoning:
      "12-month preserves flexibility before next year's infra consolidation while locking a 14% discount.",
  },
  {
    id: "dec-draft-note",
    kind: "editable_draft",
    label: "Send Q3 budget overage note",
    ask: "Send Q3 budget overage note?",
    eyebrow: "Finance agent · 42m",
    bucket: "needs_you",
    priority: "medium",
    author: "Finance agent",
    updatedAt: "42m",
    impact: "Email draft",
    checks: {
      label: "2 of 2 checks",
      tone: "success",
      details: ["Numbers reconciled with ERP close", "Recipients verified"],
    },
    reasoning:
      "Engineering cloud spend crossed the +5% monthly variance threshold; Finance policy sends an owner summary.",
  },
  {
    id: "dec-merge-vendor",
    kind: "merge_conflict",
    label: "Merge duplicate vendor records",
    ask: "Merge duplicate vendor records?",
    eyebrow: "Data Ops agent · 1h",
    bucket: "needs_you",
    priority: "low",
    author: "Data Ops agent",
    updatedAt: "1h",
    impact: "2 records",
    secondaryLabel: "Keep separate",
    checks: {
      label: "2 of 2 checks",
      tone: "success",
      details: ["Same bank routing number", "No open payment runs affected"],
    },
    reasoning:
      "Both records share EIN and settlement account; merging prevents duplicate 1099 filings.",
  },
  {
    id: "dec-title-sync",
    kind: "batch_diff",
    label: "Rename 4 Product Design titles",
    ask: "Rename 4 Product Design titles?",
    eyebrow: "HR Ops agent · 2h",
    bucket: "needs_you",
    priority: "low",
    author: "HR Ops agent",
    updatedAt: "2h",
    impact: "4 titles",
    checks: {
      label: "3 of 3 checks",
      tone: "success",
      details: ["0 conflicts", "$0 payroll impact", "No reporting-line changes"],
    },
    reasoning:
      "Aligns legacy Lead Designer titles with the Q1 career ladder before performance reviews open.",
  },
  {
    id: "dec-headcount-sim",
    kind: "in_progress",
    label: "Backfill plan for Platform",
    ask: "Checking Q2 headcount capacity",
    eyebrow: "Headcount agent · 12m",
    bucket: "in_progress",
    priority: "medium",
    author: "Headcount agent",
    updatedAt: "12m",
    impact: "3 / 5 checks",
    checks: {
      label: "3 of 5 checks",
      tone: "success",
      details: ["3 / 5 checks passed", "Waiting on Finance capacity feed (~2m)"],
    },
    reasoning: "Moves to Needs you automatically once Finance capacity checks settle.",
  },
  {
    id: "dec-q4-close",
    kind: "closed",
    label: "Q4 contractor accruals",
    ask: "Q4 contractor accruals published",
    eyebrow: "Finance agent · 1d",
    bucket: "closed",
    priority: "low",
    author: "Finance agent",
    updatedAt: "1d",
    impact: "$94.2K",
    checks: {
      label: "Published yesterday",
      tone: "success",
      details: ["Approved by you", "Synced to ERP ledger"],
    },
    reasoning: "All 18 contractor invoices matched approved POs with zero variances.",
  },
];

const BATCH_PEOPLE = [
  { id: "p-avery", name: "Avery Kim" },
  { id: "p-jordan", name: "Jordan Patel" },
  { id: "p-samira", name: "Samira Chen" },
  { id: "p-devon", name: "Devon Brooks" },
];

// 38 L6 Engineering incumbent base salaries ($K) for the live dot-plot instrument
const L6_SALARIES = [
  192, 194, 196, 196, 198, 198, 199, 200, 200, 201, 202, 202, 203, 205, 206, 207, 208, 209, 210,
  211, 212, 213, 214, 215, 216, 218, 220, 222, 224, 226, 228, 230, 232, 234, 236, 240, 244, 248,
];

function fmt(n: number): string {
  return `$${n.toLocaleString("en-US")}`;
}

function RankedDecisionInboxDemo() {
  const toast = useToast();
  const [items, setItems] = useState<DecisionItem[]>(INITIAL_ITEMS);
  const [activeBucket, setActiveBucket] = useState<ReviewQueueBucket>("needs_you");
  const [selectedId, setSelectedId] = useState<string>(INITIAL_ITEMS[0]!.id);

  // Archetype 1: live sliders (Braun/Instrument comp band)
  const [baseMin, setBaseMin] = useState(204_000);
  const [baseMax, setBaseMax] = useState(237_000);

  // Archetype 2: A/B choice
  const [renewalChoice, setRenewalChoice] = useState<"12m" | "24m">("12m");

  // Archetype 3: batch checkboxes
  const [selectedPeople, setSelectedPeople] = useState<Record<string, boolean>>({
    "p-avery": true,
    "p-jordan": true,
    "p-samira": true,
    "p-devon": true,
  });

  // Archetype 4: editable draft
  const [draftBody, setDraftBody] = useState(
    "Hi Dana and Priya — Engineering cloud spend finished Q3 +7% ($18.4K) over plan due to staging cluster scaling. We've enabled auto-sleep on preview environments to bring Q4 back within budget.",
  );

  // Archetype 5: merge survivor choice
  const [mergeWinner, setMergeWinner] = useState<"inc" | "llc">("inc");

  const selected = items.find((i) => i.id === selectedId) ?? items[0]!;
  const pendingItems = items.filter((i) => i.bucket === "needs_you");
  const currentPendingIndex = pendingItems.findIndex((i) => i.id === selected.id);

  const liftedSalaries = L6_SALARIES.filter((s) => s * 1000 < baseMin);
  const aboveMaxCount = L6_SALARIES.filter((s) => s * 1000 > baseMax).length;
  const inBandCount = L6_SALARIES.length - liftedSalaries.length - aboveMaxCount;
  const liftedTotal = liftedSalaries.reduce((sum, s) => sum + (baseMin - s * 1000), 0);
  const annualizedDelta = liftedTotal;
  const loadedImpact = Math.round(annualizedDelta * 1.21);
  const avgLift = liftedSalaries.length > 0 ? Math.round(liftedTotal / liftedSalaries.length) : 0;
  const activePeopleCount = Object.values(selectedPeople).filter(Boolean).length;

  const resolveItem = (id: string, outcome: "approved" | "discarded", verbLabel?: string) => {
    const previous = items.find((i) => i.id === id);
    if (!previous) return;
    const nextItems = items.map((item) =>
      item.id === id
        ? {
            ...item,
            bucket: "closed" as const,
            kind: "closed" as const,
            updatedAt: "now",
          }
        : item,
    );
    setItems(nextItems);

    const remaining = nextItems.filter((item) => item.bucket === activeBucket);
    if (remaining[0]) setSelectedId(remaining[0].id);

    toast[outcome === "approved" ? "success" : "info"](
      outcome === "approved"
        ? `${verbLabel ?? "Approved"} — ${previous.label}`
        : `Dismissed — ${previous.label}`,
      {
        action: {
          label: "Undo",
          onClick: () => {
            setItems((curr) => curr.map((item) => (item.id === id ? previous : item)));
            setSelectedId(id);
          },
        },
      },
    );
  };

  const stepPending = (dir: -1 | 1) => {
    if (pendingItems.length <= 1) return;
    const idx = currentPendingIndex === -1 ? 0 : currentPendingIndex;
    const next = pendingItems[(idx + dir + pendingItems.length) % pendingItems.length];
    if (next) setSelectedId(next.id);
  };

  const primaryLabel =
    selected.kind === "sliders"
      ? "Publish L6 band"
      : selected.kind === "policy_exception"
        ? "Approve exception"
        : selected.kind === "ab_choice"
          ? renewalChoice === "12m"
            ? "Lock 12-month"
            : "Lock 24-month"
          : selected.kind === "editable_draft"
            ? "Send note"
            : selected.kind === "merge_conflict"
              ? "Merge records"
              : selected.kind === "batch_diff"
                ? `Rename ${activePeopleCount} ${activePeopleCount === 1 ? "title" : "titles"}`
                : "Approve";

  let figure: DecisionCardFigure | undefined;
  let body: ReactNode = null;

  if (selected.kind === "sliders") {
    const minPct = ((baseMin - 190_000) / (215_000 - 190_000)) * 100;
    const maxPct = ((baseMax - 220_000) / (248_000 - 220_000)) * 100;
    const baseMinNowPct = ((196_000 - 190_000) / (215_000 - 190_000)) * 100;
    const baseMaxNowPct = ((228_000 - 220_000) / (248_000 - 220_000)) * 100;

    // Dot plot coordinates across $188K..$252K in a 300x76 viewBox
    const plotX = (k: number) => ((k - 188) / (252 - 188)) * 284 + 8;
    const bins = new Map<number, number>();
    const dots = L6_SALARIES.map((k, idx) => {
      const bin = Math.floor(k / 2) * 2;
      const count = (bins.get(bin) ?? 0) + 1;
      bins.set(bin, count);
      const cx = plotX(bin + 1);
      const cy = 58 - (count - 1) * 7.5;
      const status = k * 1000 < baseMin ? "lifted" : k * 1000 > baseMax ? "above" : "in";
      return { key: `${k}-${idx}`, cx, cy, status };
    });

    body = (
      <div className="overflow-hidden rounded-[var(--radius-shell)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)]">
        {/* Top instrument row: Annual Impact + Live 38-incumbent dot plot */}
        <div className="grid grid-cols-1 gap-[var(--space-5)] px-[var(--space-5)] py-[var(--space-4)] sm:grid-cols-[232px_minmax(0,1fr)]">
          <div className="flex flex-col justify-between">
            <div>
              <div className="font-[family-name:var(--font-mono)] text-[10.5px] leading-none font-[var(--font-weight-medium)] tracking-[0.08em] uppercase text-[var(--color-text-muted)]">
                Annual impact / yr
              </div>
              <div className="mt-2 text-[38px] leading-none font-[var(--font-weight-medium)] tracking-[-0.03em] text-[var(--color-text-primary)]">
                {fmt(annualizedDelta)}
              </div>
            </div>
            <p className="mt-3 mb-0 text-[length:var(--text-caption)] leading-[18px] text-[var(--color-text-secondary)]">
              <strong className="font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                ${(loadedImpact / 1000).toFixed(1)}K
              </strong>{" "}
              fully loaded · {liftedSalaries.length} of {L6_SALARIES.length} lifted, avg $
              {(avgLift / 1000).toFixed(1)}K
            </p>
          </div>

          <div className="flex flex-col justify-between">
            <div className="flex items-baseline justify-between font-[family-name:var(--font-mono)] text-[10.5px] tracking-[0.06em] uppercase text-[var(--color-text-muted)]">
              <span>L6 base salaries · N = {L6_SALARIES.length}</span>
              <span>$K</span>
            </div>
            <svg viewBox="0 0 300 76" className="mt-1.5 block h-auto w-full overflow-visible">
              {/* Proposed band shaded zone */}
              <rect
                x={plotX(baseMin / 1000)}
                y={10}
                width={Math.max(4, plotX(baseMax / 1000) - plotX(baseMin / 1000))}
                height={52}
                fill="var(--color-action-primary)"
                fillOpacity={0.08}
              />
              <line
                x1={plotX(baseMin / 1000)}
                x2={plotX(baseMin / 1000)}
                y1={10}
                y2={62}
                stroke="var(--color-action-primary)"
                strokeWidth={1.5}
              />
              <line
                x1={plotX(baseMax / 1000)}
                x2={plotX(baseMax / 1000)}
                y1={10}
                y2={62}
                stroke="var(--color-action-primary)"
                strokeWidth={1.5}
              />
              {/* P50 market reference line (neutral ink per tweak #4) */}
              <line
                x1={plotX(219.5)}
                x2={plotX(219.5)}
                y1={12}
                y2={62}
                stroke="var(--color-text-muted)"
                strokeWidth={1}
                strokeDasharray="2 2.5"
              />
              <text
                x={plotX(219.5)}
                y={8}
                textAnchor="middle"
                className="fill-[var(--color-text-secondary)] font-[family-name:var(--font-mono)] text-[8px] font-medium"
              >
                P50
              </text>
              {/* Baseline axis */}
              <line x1={8} x2={292} y1={62} y2={62} stroke="var(--color-border-strong)" />
              {[190, 200, 210, 220, 230, 240, 250].map((tick) => (
                <text
                  key={tick}
                  x={plotX(tick)}
                  y={73}
                  textAnchor="middle"
                  className="fill-[var(--color-text-muted)] font-[family-name:var(--font-mono)] text-[8px]"
                >
                  {tick}
                </text>
              ))}
              {dots.map((d) => (
                <circle
                  key={d.key}
                  cx={d.cx}
                  cy={d.cy}
                  r={3.1}
                  fill={
                    d.status === "lifted"
                      ? "var(--color-signal)"
                      : d.status === "in"
                        ? "var(--color-action-primary)"
                        : "var(--color-bg-surface)"
                  }
                  stroke={d.status === "above" ? "var(--color-text-secondary)" : "none"}
                  strokeWidth={1.2}
                />
              ))}
            </svg>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-[var(--space-3)] gap-y-1 font-[family-name:var(--font-mono)] text-[10.5px] whitespace-nowrap text-[var(--color-text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-[6px] rounded-full bg-[var(--color-signal)]" />
                lifted {liftedSalaries.length}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-[6px] rounded-full bg-[var(--color-action-primary)]" />
                in band {inBandCount}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-[6px] rounded-full border border-[var(--color-text-secondary)] bg-[var(--color-bg-surface)]" />
                above {aboveMaxCount}
              </span>
            </div>
          </div>
        </div>

        {/* Bottom instrument row: Braun tick-marked sliders with strict Gestalt proximity */}
        <div className="flex flex-col gap-[var(--space-5)] border-t border-[var(--color-border-subtle)] px-[var(--space-5)] py-[var(--space-4)]">
          {/* Slider 1: Base minimum */}
          <div className="flex flex-col">
            <div className="mb-1.5 flex items-baseline gap-[var(--space-2)]">
              <span className="text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                Base minimum
              </span>
              <span className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text-muted)]">
                now $196K
              </span>
              <span className="ml-auto flex items-baseline gap-[var(--space-2)]">
                <span className="text-[15px] leading-none font-[var(--font-weight-semibold)] tracking-[-0.01em] text-[var(--color-text-primary)]">
                  {fmt(baseMin)}
                </span>
                <span className="rounded-[4px] bg-[var(--color-status-danger-bg)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[10.5px] leading-none font-[var(--font-weight-medium)] text-[var(--color-status-danger-ink)]">
                  {baseMin >= 196_000 ? "▲" : "▼"} ${Math.abs((baseMin - 196_000) / 1000)}K
                </span>
              </span>
            </div>
            <div className="relative pt-1">
              <span
                aria-hidden="true"
                title="Current: $196,000"
                style={{ left: `${baseMinNowPct}%` }}
                className="pointer-events-none absolute top-0 -translate-x-1/2 border-x-[4px] border-t-[5px] border-x-transparent border-t-[var(--color-text-secondary)]"
              />
              <input
                type="range"
                aria-label="Base minimum"
                min={190_000}
                max={215_000}
                step={1_000}
                value={baseMin}
                onChange={(e) => setBaseMin(Number(e.target.value))}
                style={{ ["--ds-slider-pct" as string]: `${minPct}%` } as CSSProperties}
                className="ds-slider relative z-10 block"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none -mt-1 flex h-[7px] items-start justify-between px-[1px]"
              >
                {Array.from({ length: 26 }, (_, i) => (
                  <span
                    key={i}
                    className={
                      i % 5 === 0
                        ? "h-[7px] w-px bg-[var(--color-text-muted)]/70"
                        : "h-[4px] w-px bg-[var(--color-border-strong)]"
                    }
                  />
                ))}
              </div>
            </div>
            <div className="mt-0.5 flex justify-between font-[family-name:var(--font-mono)] text-[10.5px] text-[var(--color-text-muted)]">
              <span>$190K</span>
              <span>$215K</span>
            </div>
          </div>

          {/* Slider 2: Base maximum */}
          <div className="flex flex-col">
            <div className="mb-1.5 flex items-baseline gap-[var(--space-2)]">
              <span className="text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                Base maximum
              </span>
              <span className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text-muted)]">
                now $228K
              </span>
              <span className="ml-auto flex items-baseline gap-[var(--space-2)]">
                <span className="text-[15px] leading-none font-[var(--font-weight-semibold)] tracking-[-0.01em] text-[var(--color-text-primary)]">
                  {fmt(baseMax)}
                </span>
                <span className="rounded-[4px] bg-[var(--color-bg-muted)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[10.5px] leading-none font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]">
                  {baseMax >= 228_000 ? "▲" : "▼"} ${Math.abs((baseMax - 228_000) / 1000)}K
                </span>
              </span>
            </div>
            <div className="relative pt-1">
              <span
                aria-hidden="true"
                title="Current: $228,000"
                style={{ left: `${baseMaxNowPct}%` }}
                className="pointer-events-none absolute top-0 -translate-x-1/2 border-x-[4px] border-t-[5px] border-x-transparent border-t-[var(--color-text-secondary)]"
              />
              <input
                type="range"
                aria-label="Base maximum"
                min={220_000}
                max={248_000}
                step={1_000}
                value={baseMax}
                onChange={(e) => setBaseMax(Number(e.target.value))}
                style={{ ["--ds-slider-pct" as string]: `${maxPct}%` } as CSSProperties}
                className="ds-slider relative z-10 block"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none -mt-1 flex h-[7px] items-start justify-between px-[1px]"
              >
                {Array.from({ length: 29 }, (_, i) => (
                  <span
                    key={i}
                    className={
                      i % 7 === 0
                        ? "h-[7px] w-px bg-[var(--color-text-muted)]/70"
                        : "h-[4px] w-px bg-[var(--color-border-strong)]"
                    }
                  />
                ))}
              </div>
            </div>
            <div className="mt-0.5 flex justify-between font-[family-name:var(--font-mono)] text-[10.5px] text-[var(--color-text-muted)]">
              <span>$220K</span>
              <span>$248K</span>
            </div>
          </div>
        </div>
      </div>
    );
  } else if (selected.kind === "policy_exception") {
    figure = {
      value: "+$14,000",
      caption: "over L7 ceiling · Start Feb 3",
      tone: "warning",
    };
    body = (
      <dl className="m-0 divide-y divide-[var(--color-border-subtle)] tabular-nums">
        <div className="grid grid-cols-[120px_1fr] items-center py-2">
          <dt className="text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)]">
            Proposed base
          </dt>
          <dd className="m-0 text-[length:var(--text-body)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
            $294,000{" "}
            <span className="font-[var(--font-weight-normal)] text-[var(--color-text-muted)]">
              ($280,000 cap)
            </span>
          </dd>
        </div>
        <div className="grid grid-cols-[120px_1fr] items-center py-2">
          <dt className="text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)]">
            Equity grant
          </dt>
          <dd className="m-0 text-[length:var(--text-body)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
            0.18%{" "}
            <span className="font-[var(--font-weight-normal)] text-[var(--color-text-muted)]">
              (in band)
            </span>
          </dd>
        </div>
      </dl>
    );
  } else if (selected.kind === "ab_choice") {
    body = (
      <div className="grid grid-cols-1 gap-[var(--space-3)] sm:grid-cols-2">
        {(
          [
            {
              id: "12m" as const,
              title: "12-month",
              price: "$118,400 / yr",
              note: "14% off · Flexible for 2028",
              recommended: true,
            },
            {
              id: "24m" as const,
              title: "24-month",
              price: "$109,000 / yr",
              note: "21% off · $218K commitment",
              recommended: false,
            },
          ] as const
        ).map((opt) => {
          const active = renewalChoice === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              onClick={() => setRenewalChoice(opt.id)}
              className={`flex flex-col gap-[var(--space-1-5)] rounded-[var(--radius-panel)] p-[var(--space-4)] text-left transition-colors duration-[var(--duration-fast)] ${
                active
                  ? "border-[1.5px] border-[var(--color-action-primary)] bg-[var(--color-bg-selected)]/60"
                  : "border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] hover:border-[var(--color-border-strong)]"
              }`}
            >
              <div className="flex items-center justify-between gap-[var(--space-2)]">
                <span className="text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]">
                  {opt.title}
                </span>
                <span
                  aria-hidden="true"
                  className={`inline-flex size-4 items-center justify-center rounded-full border ${
                    active
                      ? "border-[var(--color-action-primary)] bg-[var(--color-action-primary)]"
                      : "border-[var(--color-border-strong)] bg-transparent"
                  }`}
                >
                  {active ? (
                    <span className="size-1.5 rounded-full bg-[var(--color-bg-surface)]" />
                  ) : null}
                </span>
              </div>
              <div className="text-[16px] leading-[24px] font-[var(--font-weight-semibold)] tabular-nums text-[var(--color-text-primary)]">
                {opt.price}
              </div>
              <div className="text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
                {opt.note}
              </div>
              {opt.recommended ? (
                <div className="pt-[var(--space-1)] text-[11px] font-[var(--font-weight-medium)] uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Recommended
                </div>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  } else if (selected.kind === "editable_draft") {
    body = (
      <div className="flex flex-col gap-[var(--space-3)]">
        <div className="border-b border-[var(--color-border-subtle)] pb-[var(--space-2)] text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
          To <span className="text-[var(--color-text-primary)]">Dana, Priya</span>
        </div>
        <textarea
          aria-label="Draft message"
          rows={6}
          value={draftBody}
          onChange={(e) => setDraftBody(e.target.value)}
          className="w-full resize-none rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-4)] text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-primary)] transition-colors duration-[var(--duration-fast)] focus:border-[var(--color-border-strong)] focus:outline-none"
        />
      </div>
    );
  } else if (selected.kind === "merge_conflict") {
    body = (
      <div className="grid grid-cols-1 gap-[var(--space-3)] sm:grid-cols-2">
        {(
          [
            {
              id: "inc" as const,
              name: "Acme Cloud Inc.",
              ein: "84-2910442",
              email: "ap@acmecloud.com",
              invoices: "11",
            },
            {
              id: "llc" as const,
              name: "Acme Cloud LLC",
              ein: "84-2910442",
              email: "billing@acmecloud.com",
              invoices: "3",
            },
          ] as const
        ).map((rec) => {
          const keep = mergeWinner === rec.id;
          return (
            <button
              key={rec.id}
              type="button"
              aria-pressed={keep}
              onClick={() => setMergeWinner(rec.id)}
              className={`flex flex-col gap-[var(--space-3)] rounded-[var(--radius-panel)] p-[var(--space-4)] text-left transition-colors duration-[var(--duration-fast)] ${
                keep
                  ? "border-[1.5px] border-[var(--color-action-primary)] bg-[var(--color-bg-selected)]/60"
                  : "border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] hover:border-[var(--color-border-strong)]"
              }`}
            >
              <div className="flex items-center justify-between gap-[var(--space-2)]">
                <span className="text-[length:var(--text-body)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
                  {rec.name}
                </span>
                <span
                  aria-hidden="true"
                  className={`inline-flex size-4 items-center justify-center rounded-full border ${
                    keep
                      ? "border-[var(--color-action-primary)] bg-[var(--color-action-primary)]"
                      : "border-[var(--color-border-strong)] bg-transparent"
                  }`}
                >
                  {keep ? (
                    <span className="size-1.5 rounded-full bg-[var(--color-bg-surface)]" />
                  ) : null}
                </span>
              </div>
              <dl className="m-0 flex flex-col gap-[var(--space-1)] text-[length:var(--text-control-sm)] tabular-nums">
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--color-text-muted)]">EIN</dt>
                  <dd className="m-0 text-[var(--color-text-muted)]">{rec.ein}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--color-text-muted)]">Email</dt>
                  <dd className="m-0 font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
                    {rec.email}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--color-text-muted)]">Invoices</dt>
                  <dd className="m-0 text-[var(--color-text-secondary)]">{rec.invoices}</dd>
                </div>
              </dl>
              {keep ? (
                <div className="text-[11px] font-[var(--font-weight-medium)] uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  Survivor
                </div>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  } else if (selected.kind === "batch_diff") {
    body = (
      <div className="flex flex-col">
        <div className="mb-[var(--space-2)] flex items-center justify-between text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
          <span className="tabular-nums">
            {activePeopleCount} of {BATCH_PEOPLE.length} selected
          </span>
          <button
            type="button"
            onClick={() =>
              setSelectedPeople(
                Object.fromEntries(BATCH_PEOPLE.map((p) => [p.id, activePeopleCount === 0])),
              )
            }
            className="border-0 bg-transparent p-0 text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
          >
            {activePeopleCount === 0 ? "Select all" : "Clear"}
          </button>
        </div>
        <div className="divide-y divide-[var(--color-border-subtle)]">
          {BATCH_PEOPLE.map((person) => {
            const checked = Boolean(selectedPeople[person.id]);
            return (
              <label
                key={person.id}
                className={`flex h-10 cursor-pointer items-center justify-between gap-[var(--space-3)] transition-opacity duration-[var(--duration-fast)] ${
                  checked ? "opacity-100" : "opacity-50"
                }`}
              >
                <span className="flex items-center gap-[var(--space-3)]">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelectedPeople((curr) => ({ ...curr, [person.id]: e.target.checked }))
                    }
                  />
                  <span className="text-[length:var(--text-body)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
                    {person.name}
                  </span>
                </span>
                <span className="text-[length:var(--text-control-sm)]">
                  <span className="text-[var(--color-text-muted)]">Lead Designer → </span>
                  <span className="text-[var(--color-text-primary)]">Staff Product Designer</span>
                </span>
              </label>
            );
          })}
        </div>
      </div>
    );
  } else if (selected.kind === "in_progress") {
    figure = { value: "3 of 5", caption: "checks complete · ~2m remaining" };
  } else if (selected.kind === "closed") {
    figure =
      selected.id === "dec-q4-close"
        ? { value: "$94,200", caption: "18 entries · Change set #412" }
        : {
            value: "Closed",
            caption: `${selected.author ?? "Agent"} · ${selected.updatedAt ?? "just now"}`,
          };
  }

  const liveQueue = items.map((item) =>
    item.id === "dec-comp-band"
      ? { ...item, impact: `+$${(annualizedDelta / 1000).toFixed(1)}K/yr` }
      : item,
  );
  const steerTag = `@${(selected.author ?? "agent").split(" ")[0]!.toLowerCase()}`;

  return (
    <div className="min-h-screen bg-[var(--color-bg-page)]">
      <ReviewWorkspace
        title="Decision Inbox"
        queue={liveQueue}
        selectedItemId={selected.id}
        activeBucket={activeBucket}
        onActiveBucketChange={setActiveBucket}
        onSelectedItemChange={setSelectedId}
        detail={{ title: selected.label, fields: [] }}
        detailSlot={
          <DecisionCard
            key={selected.id}
            ask={selected.ask}
            figure={figure}
            provenance={selected.eyebrow}
            stakes={selected.stakes}
            stepper={
              selected.bucket === "needs_you" && pendingItems.length > 1
                ? {
                    current: currentPendingIndex + 1,
                    total: pendingItems.length,
                    onPrev: () => stepPending(-1),
                    onNext: () => stepPending(1),
                  }
                : undefined
            }
            checks={selected.checks}
            reasoning={selected.reasoning}
            onSteer={
              selected.bucket === "needs_you"
                ? (note) => toast.info(`Sent to ${selected.author}: "${note}"`)
                : undefined
            }
            steerAgentTag={steerTag}
            steerPlaceholder="Steer agent..."
            secondaryAction={
              selected.bucket === "needs_you"
                ? {
                    label: selected.secondaryLabel ?? "Later",
                    onClick: () => resolveItem(selected.id, "discarded"),
                  }
                : undefined
            }
            primaryAction={
              selected.bucket === "needs_you"
                ? {
                    label: primaryLabel,
                    shortcut: "⌘↵",
                    disabled: selected.kind === "batch_diff" && activePeopleCount === 0,
                    onClick: () => resolveItem(selected.id, "approved", primaryLabel),
                  }
                : selected.bucket === "closed"
                  ? {
                      label: "Reopen",
                      onClick: () => {
                        const original = INITIAL_ITEMS.find((i) => i.id === selected.id);
                        if (!original) return;
                        setItems((curr) =>
                          curr.map((item) => (item.id === selected.id ? original : item)),
                        );
                        setActiveBucket("needs_you");
                      },
                    }
                  : undefined
            }
          >
            {body}
          </DecisionCard>
        }
      />
    </div>
  );
}

export const RankedDecisionInbox: Story = {
  render: () => (
    <ToastProvider>
      <RankedDecisionInboxDemo />
    </ToastProvider>
  ),
};

export const FloatingBarVariants: Story = {
  render: () => (
    <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-8)]">
      <div className="mx-auto flex max-w-xl flex-col items-center gap-[var(--space-6)]">
        <FloatingDecisionBar
          position="static"
          tone="info"
          summary="3 changes"
          actions={[
            { id: "discard", label: "Discard", intent: "ghost", onClick: () => {} },
            { id: "steer", label: "Steer", intent: "ghost", onClick: () => {} },
            {
              id: "approve",
              label: "Publish band",
              intent: "primary",
              icon: <Check className="size-3.5" />,
              shortcut: "⌘↵",
              onClick: () => {},
            },
          ]}
        />
        <FloatingDecisionBar
          position="static"
          tone="warning"
          summary="1 policy warning"
          actions={[
            { id: "reject", label: "Reject", intent: "ghost", onClick: () => {} },
            { id: "approve", label: "Approve anyway", intent: "primary", onClick: () => {} },
          ]}
        />
        <FloatingDecisionBar
          position="static"
          tone="info"
          summary="Applying..."
          actions={[
            {
              id: "approve",
              label: "Applying",
              intent: "primary",
              loading: true,
              onClick: () => {},
            },
          ]}
        />
      </div>
    </div>
  ),
};
