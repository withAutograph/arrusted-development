// PromptInput — plain React + design-system message composer.
//
// Auto-resizing textarea (rows=1 grows with content), Enter to send (Shift+Enter
// for newline), and a send button that disables when empty or running.

import { useState, type FormEvent, type KeyboardEvent } from "react";

import { ArrowUp, Spinner, Stop } from "@autograph/icons";
import { cx } from "@autograph/components";

export type PromptInputProps = {
  onSend?: (text: string) => void;
  /**
   * Abort the in-flight turn. When provided, the send affordance morphs into
   * an active stop control while running. Omitted ⇒ the button shows a working
   * spinner and stays disabled.
   */
  onStop?: () => void;
  /** True while a turn or reply submission is in flight. */
  isRunning?: boolean;
  /** Accessible label for the message textarea. */
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
};

export function PromptInput(props: PromptInputProps) {
  const {
    onSend,
    onStop,
    isRunning = false,
    ariaLabel = "Message",
    placeholder = "Write a message…",
    className,
  } = props;
  const [value, setValue] = useState("");
  const showStop = Boolean(isRunning && onStop);
  const canSend = !isRunning && value.trim().length > 0;

  const submit = () => {
    if (!canSend) return;
    const text = value;
    setValue("");
    onSend?.(text);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={cx(
        "flex w-full flex-col rounded-[var(--radius-panel)] border",
        "border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
        "focus-within:border-[var(--color-action-primary)]",
        "focus-within:shadow-[var(--shadow-control)]",
        "transition-[color,border-color,box-shadow]",
        className,
      )}
    >
      <textarea
        rows={1}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        className={cx(
          "field-sizing-content max-h-[var(--size-editor-options-max-height)] w-full resize-none",
          "border-0 bg-transparent",
          "px-[var(--space-4)] pt-[var(--space-3)] pb-[var(--space-1)]",
          "text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-primary)]",
          "placeholder:text-[var(--color-text-muted)] outline-none! focus-visible:outline-none!",
        )}
      />
      <div className="flex items-center justify-end px-[var(--space-2)] pb-[var(--space-2)]">
        {showStop ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop"
            className={cx(
              "flex size-[var(--size-control-sm)] items-center justify-center rounded-[var(--radius-pill)]",
              "bg-[var(--color-action-primary)] text-[var(--color-text-inverse)]",
              "shadow-[var(--shadow-control)] transition-colors",
              "hover:bg-[var(--color-action-primary-hover)]",
            )}
          >
            <Stop aria-hidden="true" className="size-[var(--size-icon-md)]" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            className={cx(
              "flex size-[var(--size-control-sm)] items-center justify-center rounded-[var(--radius-pill)]",
              "bg-[var(--color-action-primary)] text-[var(--color-text-inverse)]",
              "shadow-[var(--shadow-control)] transition-colors",
              "hover:bg-[var(--color-action-primary-hover)]",
              "disabled:cursor-not-allowed disabled:bg-[var(--color-bg-toggle-off)]",
            )}
          >
            {isRunning ? (
              <Spinner
                aria-hidden="true"
                className="size-[var(--size-icon-md)] motion-safe:animate-spin"
              />
            ) : (
              <ArrowUp aria-hidden="true" className="size-[var(--size-icon-md)]" />
            )}
            <span className="sr-only">Send</span>
          </button>
        )}
      </div>
    </form>
  );
}
