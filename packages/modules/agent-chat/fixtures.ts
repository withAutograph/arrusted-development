// Shared story fixtures for the agent-chat leaves. Domain-flavored (HC
// positions) so the humanized stage copy reads like the real surface, while
// keeping the module app-agnostic — these live only in stories.

import type { ChatMessageView, StageProposalView } from "./types";

export const proposal: StageProposalView = {
  headline: "base pay +4%",
  changeCount: 3,
  targets: ["Eng Mgr", "Staff SWE", "PM II"],
};

export const conversation: readonly ChatMessageView[] = [
  {
    id: "m1",
    role: "human",
    parts: [
      {
        kind: "text",
        text: "Give the three selected Engineering roles a 4% base-pay bump.",
      },
    ],
  },
  {
    id: "m2",
    role: "agent",
    parts: [
      {
        kind: "text",
        text: "Found Eng Mgr, Staff SWE, and PM II. Drafting a +4% base-pay bump for each.",
      },
    ],
  },
];
