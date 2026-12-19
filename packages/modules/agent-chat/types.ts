// Presentational contracts for the agent-chat leaves.
//
// Boundary: this module is UI-only. It renders a conversation thread, a
// message composer, and a stage-changes confirmation card. It does NOT know
// app domain semantics. Everything comes in via props as pre-humanized strings
// and plain structural shapes.

/** Author of a turn. `agent` is the assistant; `human` is the operator. */
export type ChatRole = "human" | "agent";

/** A single text part inside a conversation turn. */
export type MessagePartView = {
  kind: "text";
  text: string;
};

/** One turn in the conversation thread. */
export type ChatMessageView = {
  id: string;
  role: ChatRole;
  parts: readonly MessagePartView[];
  /**
   * A quiet, card-less transcript notice rendered as a muted caption (e.g.
   * "Stopped." after a cancel). Not an agent bubble — no avatar or prose block.
   */
  variant?: "notice";
};

/**
 * A settled draft proposal awaiting the human's explicit stage decision.
 *
 * Staging commits the draft into the editable-grid buffer (where human edits
 * live) — it is NOT a kernel write.
 */
export type StageProposalView = {
  /** One-line headline the app pre-humanizes, e.g. "base_salary +4%". */
  headline: string;
  /** How many cell changes this proposal stages. */
  changeCount: number;
  /** Pre-humanized affected targets, capped by the leaf with a "+N more" overflow. */
  targets: readonly string[];
  /** True number of affected targets when `targets` was capped by the app. */
  targetCount?: number;
  /** Optional pre-humanized kernel dry-run verdict line. */
  verdict?: string;
  /** Present when the agent produced a partially-valid set of writes. */
  partial?: {
    passedCount: number;
    failures: readonly {
      target: string;
      reason: string;
    }[];
  };
};
