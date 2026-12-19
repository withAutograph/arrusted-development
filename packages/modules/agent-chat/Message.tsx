// Message — user + agent turns, built with plain React + design-system tokens.
//
// The human turn is a right-aligned neutral bubble. The agent turn is a
// left-aligned, borderless prose block with a small sparkle avatar.

import { useEffect, useRef, type ReactNode } from "react";

import { cx } from "@autograph/components";

import { AgentAvatar } from "./AgentAvatar";
import type { ChatMessageView } from "./types";

// `motion-safe:` still gates on the user's reduced-motion preference.
const CHAT_IN = "motion-safe:animate-[chat-in_150ms_ease-out]";

function textParts(message: ChatMessageView): string[] {
  return message.parts.flatMap((part) => (part.text ? [part.text] : []));
}

function UserMessage({ message, animate }: { message: ChatMessageView; animate: boolean }) {
  const texts = textParts(message);
  return (
    <div className={cx("flex justify-end", animate && CHAT_IN)}>
      <div
        className={cx(
          "w-fit max-w-[80%] rounded-[var(--radius-panel)]",
          "border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] text-[var(--color-text-primary)]",
          "px-[var(--space-4)] py-[var(--space-2-5)]",
          "text-[length:var(--text-body)] leading-[var(--leading-prose)]",
        )}
      >
        {texts.map((text, index) => (
          <p key={index} className="m-0 whitespace-pre-wrap">
            {text}
          </p>
        ))}
      </div>
    </div>
  );
}

// Quiet, card-less system notice (e.g. "Stopped."): a muted centered caption.
function NoticeMessage({ message, animate }: { message: ChatMessageView; animate: boolean }) {
  const texts = textParts(message);
  return (
    <div className={cx("flex justify-center", animate && CHAT_IN)}>
      <span className="text-[length:var(--text-caption)] italic leading-[var(--leading-caption)] text-[var(--color-text-muted)]">
        {texts.join(" ")}
      </span>
    </div>
  );
}

function AgentMessage({ message, animate }: { message: ChatMessageView; animate: boolean }) {
  if (message.variant === "notice") {
    return <NoticeMessage message={message} animate={animate} />;
  }

  const texts = textParts(message).filter((text) => text.trim().length > 0);
  if (texts.length === 0) return null;

  return (
    <div className={cx("flex justify-start gap-[var(--space-2)]", animate && CHAT_IN)}>
      <AgentAvatar />
      <div
        className={cx(
          "flex min-w-[var(--space-0)] max-w-full flex-col gap-[var(--space-1-5)] pt-[var(--space-1)]",
          "text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-primary)]",
        )}
      >
        {texts.map((text, index) => (
          <p key={index} className="m-0 whitespace-pre-wrap">
            {text}
          </p>
        ))}
      </div>
    </div>
  );
}

export type MessageThreadProps = {
  messages: readonly ChatMessageView[];
  className?: string;
  /** Extra classes for the scrolling viewport (e.g. panel padding). */
  viewportClassName?: string;
  /** Gap size token between turns. Defaults to `--space-5`. */
  gap?: string;
  /** Rendered instead of the message list when there are no messages. */
  emptyState?: ReactNode;
  /**
   * Extra content rendered inside the viewport, beneath the messages, so it
   * scrolls with the conversation (e.g. the stage card, an inline error).
   */
  children?: ReactNode;
};

/**
 * Renders a conversation thread from `ChatMessageView[]` and keeps the
 * viewport scrolled to the newest message on mount and append.
 */
export function MessageThread(props: MessageThreadProps) {
  const {
    messages,
    className,
    viewportClassName,
    gap = "var(--space-5)",
    emptyState,
    children,
  } = props;
  const isEmpty = messages.length === 0;
  // Captured once at first mount: pre-existing history turns render instantly
  // and only turns appended after mount play the entrance animation.
  const newMessageBoundary = useRef(messages.length).current;
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [messages.length]);

  return (
    <div className={cx("flex flex-col", className)}>
      <div
        ref={viewportRef}
        data-thread-viewport
        className={cx("flex flex-1 flex-col overflow-y-auto", viewportClassName)}
        style={{ gap }}
      >
        {isEmpty && emptyState
          ? emptyState
          : messages.map((message, index) => {
              const animate = index >= newMessageBoundary;
              return message.role === "human" ? (
                <UserMessage key={message.id} message={message} animate={animate} />
              ) : (
                <AgentMessage key={message.id} message={message} animate={animate} />
              );
            })}
        {children}
      </div>
    </div>
  );
}
