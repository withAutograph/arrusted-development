import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "./Button";
import { FieldFrame, TextField } from "./FormControls";
import { Modal } from "./Overlays";

export type ConfirmDialogTone = "neutral" | "danger";

export type ConfirmDialogProps = {
  open: boolean;
  title: ReactNode;
  /** What happens when the user confirms. Name the thing and the effect. */
  consequence: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmDialogTone;
  /** The host is carrying out the action. Confirm spins and Cancel waits. */
  pending?: boolean;
  /**
   * A word the user must type before a danger confirm enables, such as the
   * record name. Use it only for actions that cannot be undone.
   */
  requireText?: string;
  /** Extra detail below the consequence, such as a list of affected items. */
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Asks the user to confirm one action. A danger confirm starts with focus on
 * Cancel, so a stray Enter does not destroy data. A neutral confirm starts on
 * the confirm button.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const {
    open,
    title,
    consequence,
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    tone = "neutral",
    pending = false,
    requireText,
    children,
    onConfirm,
    onCancel,
  } = props;
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const danger = tone === "danger";
  const initialFocusRef = useMemo<RefObject<HTMLElement | null>>(() => {
    const selector = danger ? "[data-confirm-cancel]" : "[data-confirm-action]";
    return {
      get current() {
        return actionsRef.current?.querySelector<HTMLElement>(selector) ?? null;
      },
    };
  }, [danger]);
  const inputId = useId();
  const consequenceId = useId();
  const [typed, setTyped] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTyped("");
  }

  const needsText = danger && Boolean(requireText);
  const textMatches = !needsText || typed.trim() === requireText;
  const canConfirm = textMatches && !pending;

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (canConfirm) onConfirm();
  };

  return (
    <Modal
      open={open}
      size="sm"
      role="alertdialog"
      title={title}
      describedBy={consequenceId}
      onClose={onCancel}
      busy={pending}
      initialFocusRef={initialFocusRef}
      actions={
        <div
          ref={actionsRef}
          className="flex flex-col-reverse gap-[var(--space-2)] sm:flex-row sm:justify-end"
        >
          <Button data-confirm-cancel intent="secondary" disabled={pending} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            data-confirm-action
            intent={danger ? "danger" : "primary"}
            loading={pending}
            disabled={!textMatches}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="grid gap-[var(--space-4)]">
        <p
          id={consequenceId}
          className="m-0 text-[length:var(--text-body)] leading-[var(--leading-body)] text-[var(--color-text-secondary)]"
        >
          {consequence}
        </p>
        {children}
        {needsText ? (
          <FieldFrame
            htmlFor={inputId}
            label={
              <>
                Type <span className="font-[family-name:var(--font-ui-mono)]">{requireText}</span>{" "}
                to confirm
              </>
            }
          >
            <TextField
              id={inputId}
              value={typed}
              onValueChange={setTyped}
              onKeyDown={handleInputKeyDown}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
            />
          </FieldFrame>
        ) : null}
      </div>
    </Modal>
  );
}
