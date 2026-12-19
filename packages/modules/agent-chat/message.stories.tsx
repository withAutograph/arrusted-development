import type { Meta, StoryObj } from "@storybook/react-vite";

import { MessageThread } from "./Message";
import { conversation } from "./fixtures";
import type { ChatMessageView } from "./types";

const meta = {
  title: "Agent Chat / Message",
  component: MessageThread,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div
        style={{
          minHeight: "100vh",
          background: "var(--color-bg-page)",
          fontFamily: "var(--font-sans)",
          display: "flex",
          justifyContent: "center",
          padding: "var(--space-6)",
        }}
      >
        <div style={{ width: "100%", maxWidth: "640px" }}>
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof MessageThread>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Conversation: Story = {
  args: { messages: conversation },
};

const singleUser: readonly ChatMessageView[] = [
  {
    id: "u1",
    role: "human",
    parts: [{ kind: "text", text: "Which roles are below the market midpoint?" }],
  },
];

export const UserOnly: Story = {
  args: { messages: singleUser },
};

const stopped: readonly ChatMessageView[] = [
  {
    id: "u1",
    role: "human",
    parts: [{ kind: "text", text: "Give Engineering a 4% bump." }],
  },
  {
    id: "n1",
    role: "agent",
    variant: "notice",
    parts: [{ kind: "text", text: "Stopped." }],
  },
];

export const StoppedNotice: Story = {
  args: { messages: stopped },
};
