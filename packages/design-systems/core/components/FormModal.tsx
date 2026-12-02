import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "./Button";
import { InlineBanner } from "./InlineBanner";
import { Modal, type ModalSize } from "./Overlays";

export type FormModalProps = {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  /** The form fields. The modal renders the `<form>` around them. */
  children: ReactNode;
  /**
   * Called on submit with the form data. Return a promise to show the pending
   * state; a rejected promise shows its message in a banner. The host closes
   * the modal after a successful save.
   */
  onSubmit: (formData: FormData, event: FormEvent<HTMLFormElement>) => void | Promise<void>;
  onClose: () => void;
  /** The form has unsaved changes. Closing asks before it discards them. */
  dirty?: boolean;
  /** The host is saving outside `onSubmit`. Same effect as a pending promise. */
  pending?: boolean;
  /** A host-owned error, such as a validation failure from the server. */
  error?: ReactNode;
  errorTitle?: ReactNode;
  submitLabel?: string;
  cancelLabel?: string;
  submitDisabled?: boolean;
  size?: ModalSize;
  initialFocusRef?: RefObject<HTMLElement | null>;
  discardPrompt?: ReactNode;
  discardLabel?: string;
  keepEditingLabel?: string;
};

/**
 * A modal for bounded interrupt prompts (rename, export options, or quick-create
 * prompts) whose body is a short form. Not for record editing — use `Sheet` or
 * inline grid editing (`docs/frontend-architecture.md`).
 *
 * The submit button sits in the fixed footer and points at the form through the
 * `form` attribute, so Enter in a field and a click on the button take the same
 * path. Closing a dirty form swaps the footer for an inline "Discard changes?"
 * question rather than stacking a second modal on top of the form.
 */
export function FormModal(props: FormModalProps) {
  const {
    open,
    title,
    description,
    children,
    onSubmit,
    onClose,
    dirty = false,
    pending: hostPending = false,
    error: hostError,
    errorTitle = "Could not save changes",
    submitLabel = "Save",
    cancelLabel = "Cancel",
    submitDisabled = false,
    size = "md",
    initialFocusRef,
    discardPrompt = "Discard changes?",
    discardLabel = "Discard",
    keepEditingLabel = "Keep editing",
  } = props;
  const formId = useId();
  const promptId = useId();
  const footerRef = useRef<HTMLDivElement | null>(null);
  const [session, setSession] = useState(0);
  const [submittingSession, setSubmittingSession] = useState<number | null>(null);
  const [errorState, setErrorState] = useState<{ session: number; message: string } | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setSession((current) => current + 1);
    setSubmittingSession(null);
    setErrorState(null);
    setConfirmingDiscard(false);
  }
  const submitting = submittingSession === session;
  const submitError = errorState?.session === session ? errorState.message : null;
  const pending = hostPending || submitting;
  const showDiscard = confirmingDiscard && dirty && !pending;

  const requestClose = () => {
    if (pending) return;
    if (showDiscard) {
      // Escape or the close button while the question shows means "no".
      setConfirmingDiscard(false);
      return;
    }
    if (dirty) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  };

  // Move focus to the safe answer when the question appears, and back to the
  // Cancel button when the user keeps editing.
  const previousShowDiscard = useRef(showDiscard);
  useEffect(() => {
    if (previousShowDiscard.current === showDiscard) return;
    previousShowDiscard.current = showDiscard;
    if (!open) return;
    const selector = showDiscard ? "[data-form-modal-keep]" : "[data-form-modal-cancel]";
    footerRef.current?.querySelector<HTMLElement>(selector)?.focus();
  }, [open, showDiscard]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || submitDisabled) return;
    const submitSession = session;
    setConfirmingDiscard(false);
    setErrorState(null);
    const formData = new FormData(event.currentTarget);
    let result: void | Promise<void>;
    try {
      result = onSubmit(formData, event);
    } catch (error) {
      setErrorState({ session: submitSession, message: errorMessage(error) });
      return;
    }
    if (!isPromise(result)) return;
    setSubmittingSession(submitSession);
    try {
      await result;
    } catch (error) {
      setErrorState((current) =>
        current && current.session > submitSession
          ? current
          : { session: submitSession, message: errorMessage(error) },
      );
    } finally {
      setSubmittingSession((current) => (current === submitSession ? null : current));
    }
  };

  const error = hostError ?? submitError;

  return (
    <Modal
      open={open}
      size={size}
      title={title}
      description={description}
      onClose={requestClose}
      busy={pending}
      initialFocusRef={initialFocusRef}
      actions={
        <div ref={footerRef}>
          {showDiscard ? (
            <div
              data-form-modal-discard
              className="flex flex-col gap-[var(--space-3)] sm:flex-row sm:items-center sm:justify-between"
            >
              <p
                id={promptId}
                role="status"
                className="m-0 text-[length:var(--text-body)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]"
              >
                {discardPrompt}
              </p>
              <div className="flex flex-col-reverse gap-[var(--space-2)] sm:flex-row">
                <Button
                  data-form-modal-keep
                  intent="secondary"
                  aria-describedby={promptId}
                  onClick={() => setConfirmingDiscard(false)}
                >
                  {keepEditingLabel}
                </Button>
                <Button
                  data-form-modal-discard-confirm
                  intent="danger"
                  aria-describedby={promptId}
                  onClick={() => {
                    setConfirmingDiscard(false);
                    onClose();
                  }}
                >
                  {discardLabel}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col-reverse gap-[var(--space-2)] sm:flex-row sm:justify-end">
              <Button
                data-form-modal-cancel
                intent="secondary"
                disabled={pending}
                onClick={requestClose}
              >
                {cancelLabel}
              </Button>
              <Button
                type="submit"
                form={formId}
                intent="primary"
                loading={pending}
                disabled={submitDisabled}
              >
                {submitLabel}
              </Button>
            </div>
          )}
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => void handleSubmit(event)}
        aria-busy={pending || undefined}
        className="grid gap-[var(--space-4)]"
      >
        {error ? <InlineBanner tone="danger" title={errorTitle} description={error} /> : null}
        {/* Fields go read-only while the save runs, so the saved values match. */}
        <fieldset disabled={pending} className="m-0 grid min-w-0 gap-[var(--space-4)] border-0 p-0">
          {children}
        </fieldset>
      </form>
    </Modal>
  );
}

function isPromise(value: unknown): value is Promise<void> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Try again. If the problem continues, contact support.";
}
