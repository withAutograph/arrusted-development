// agent-chat — a generic, app-agnostic conversation-surface module.
//
// Owns the chat leaves (message thread, composer, stage-changes affordance),
// built with plain React and core design tokens. Thin UI only: it renders
// conversation + accepts callbacks; it does NOT know app domain semantics.
//
// Boundary: this package lives in `packages/modules/agent-chat/` and may
// import from `@autograph/components` and `@autograph/icons` only.

export type {
  AgentTurnResult,
  ChatAnchorView,
  ChatMessageView,
  ChatRole,
  ClarificationChoiceView,
  ClarificationView,
  MessagePartView,
  RunContinuationView,
  StageProposalView,
  TickerState,
  TickerStep,
  ToolCallStatus,
  ToolCallView,
} from "./types";

export { StageConfirmation } from "./StageConfirmation";
export type { StageConfirmationLabels, StageConfirmationProps } from "./StageConfirmation";

export { MessageThread } from "./Message";
export type { MessageThreadProps } from "./Message";

export { PromptInput } from "./PromptInput";
export type { PromptInputProps } from "./PromptInput";
