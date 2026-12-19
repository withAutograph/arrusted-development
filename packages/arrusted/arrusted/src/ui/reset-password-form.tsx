"use client";

import { useState, type CSSProperties, type FormEvent } from "react";

export type ResetPasswordActionResult = {
  error?: { message?: string | null } | null;
} | void;

export type ResetPasswordFormProps = {
  /** One-time reset token from the reset-password URL query parameter (`?token=...`). */
  token?: string;
  /** Optional error code from the reset-password redirect (e.g. `INVALID_TOKEN`). */
  initialError?: string;
  /**
   * Whether the self-service "Request reset link" form is shown when no token is present.
   * Defaults to `Boolean(onRequestReset)`. Set to `false` for operator-issued reset links only.
   */
  allowRequest?: boolean;
  /** Invoked when a user submits their email to request a reset link. */
  onRequestReset?: (input: { email: string }) => Promise<ResetPasswordActionResult>;
  /** Invoked when a user submits a new password using a one-time reset token. */
  onResetPassword: (input: {
    token: string;
    newPassword: string;
  }) => Promise<ResetPasswordActionResult>;
  /** Link back to the sign-in screen (default `"/auth/sign-in"`). */
  signInHref?: string;
  /** Optional minimum password length (default `8`). */
  minPasswordLength?: number;
  /** Optional callback invoked after a password reset succeeds. */
  onSuccess?: () => void;
};

const cardStyle: CSSProperties = {
  maxWidth: 420,
  margin: "48px auto",
  padding: "var(--space-6)",
  background: "var(--color-bg-surface)",
  color: "var(--color-text-primary)",
  border: "1px solid var(--color-border-subtle)",
  borderRadius: "var(--radius-panel)",
};

const labelStyle: CSSProperties = {
  display: "block",
  marginTop: 14,
  fontSize: "var(--text-body)",
  color: "var(--color-text-secondary)",
};

const inputStyle: CSSProperties = {
  display: "block",
  width: "100%",
  marginTop: "var(--space-1-5)",
  padding: "var(--space-2) var(--space-2-5)",
  border: "1px solid var(--color-border-strong)",
  borderRadius: "var(--radius-control)",
  background: "var(--color-bg-surface)",
  color: "var(--color-text-primary)",
  boxSizing: "border-box",
};

const buttonStyle: CSSProperties = {
  marginTop: 18,
  width: "100%",
  padding: "var(--space-2-5) 14px",
  border: "none",
  borderRadius: "var(--radius-control)",
  background: "var(--color-action-primary)",
  color: "var(--color-text-inverse)",
  fontWeight: "var(--font-weight-semibold)",
  cursor: "pointer",
};

const mutedStyle: CSSProperties = {
  color: "var(--color-text-muted)",
  marginTop: "var(--space-2)",
};

const errorStyle: CSSProperties = {
  marginTop: "var(--space-3)",
  padding: "var(--space-2) var(--space-2-5)",
  borderRadius: "var(--radius-control)",
  background: "var(--color-status-danger-bg)",
  color: "var(--color-status-danger-ink)",
  fontSize: "var(--text-body)",
};

const linkStyle: CSSProperties = {
  color: "var(--color-link)",
  textDecoration: "underline",
};

export function ResetPasswordForm({
  token,
  initialError,
  allowRequest,
  onRequestReset,
  onResetPassword,
  signInHref = "/auth/sign-in",
  minPasswordLength = 8,
  onSuccess,
}: ResetPasswordFormProps) {
  const trimmedToken = token?.trim() ?? "";
  const canRequest = allowRequest ?? typeof onRequestReset === "function";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    initialError === "INVALID_TOKEN"
      ? "This password reset link is invalid or has expired. Request a new link or contact your administrator."
      : initialError
        ? "Unable to validate this password reset link."
        : null,
  );
  const [requested, setRequested] = useState(false);
  const [completed, setCompleted] = useState(false);

  async function handleRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onRequestReset) return;
    setBusy(true);
    setError(null);
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "").trim();
    try {
      const result = await onRequestReset({ email });
      if (result && result.error) {
        setError(result.error.message ?? "Could not send password reset instructions.");
        return;
      }
      setRequested(true);
    } catch {
      setError("Could not send password reset instructions. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const data = new FormData(event.currentTarget);
    const newPassword = String(data.get("newPassword") ?? "");
    const confirmPassword = String(data.get("confirmPassword") ?? "");
    if (newPassword.length < minPasswordLength) {
      setError(`Password must be at least ${minPasswordLength} characters.`);
      setBusy(false);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      const result = await onResetPassword({ token: trimmedToken, newPassword });
      if (result && result.error) {
        setError(result.error.message ?? "Password reset failed. The link may have expired.");
        return;
      }
      setCompleted(true);
      onSuccess?.();
    } catch {
      setError("Password reset could not be completed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={cardStyle}>
      {completed ? (
        <div role="status">
          <h1>Password updated</h1>
          <p style={mutedStyle}>
            Your password has been reset. You can now sign in with your new password.
          </p>
          <p style={{ marginTop: 20 }}>
            <a href={signInHref} style={linkStyle}>
              Back to sign in
            </a>
          </p>
        </div>
      ) : trimmedToken ? (
        <div>
          <h1>Set a new password</h1>
          <form onSubmit={(event) => void handleReset(event)}>
            <label style={labelStyle}>
              New password
              <input
                name="newPassword"
                type="password"
                minLength={minPasswordLength}
                autoComplete="new-password"
                required
                style={inputStyle}
              />
            </label>
            <label style={labelStyle}>
              Confirm password
              <input
                name="confirmPassword"
                type="password"
                minLength={minPasswordLength}
                autoComplete="new-password"
                required
                style={inputStyle}
              />
            </label>
            <button type="submit" disabled={busy} style={buttonStyle}>
              {busy ? "Updating…" : "Update password"}
            </button>
          </form>
          {error && (
            <p role="alert" style={errorStyle}>
              {error}
            </p>
          )}
          <p style={{ marginTop: 20 }}>
            <a href={signInHref} style={linkStyle}>
              Back to sign in
            </a>
          </p>
        </div>
      ) : requested ? (
        <div role="status">
          <h1>Check your email</h1>
          <p style={mutedStyle}>
            If an account exists for that email address, a password reset link has been sent.
          </p>
          <p style={{ marginTop: 20 }}>
            <a href={signInHref} style={linkStyle}>
              Back to sign in
            </a>
          </p>
        </div>
      ) : canRequest && onRequestReset ? (
        <div>
          <h1>Reset your password</h1>
          <form onSubmit={(event) => void handleRequest(event)}>
            <label style={labelStyle}>
              Email
              <input name="email" type="email" autoComplete="email" required style={inputStyle} />
            </label>
            <button type="submit" disabled={busy} style={buttonStyle}>
              {busy ? "Sending…" : "Send reset link"}
            </button>
          </form>
          {error && (
            <p role="alert" style={errorStyle}>
              {error}
            </p>
          )}
          <p style={{ marginTop: 20 }}>
            <a href={signInHref} style={linkStyle}>
              Back to sign in
            </a>
          </p>
        </div>
      ) : (
        <div>
          <h1>Reset your password</h1>
          {error && (
            <p role="alert" style={errorStyle}>
              {error}
            </p>
          )}
          <p style={mutedStyle}>
            Self-service password reset emails are not enabled for this workspace. Ask your
            administrator for a one-time reset link.
          </p>
          <p style={{ marginTop: 20 }}>
            <a href={signInHref} style={linkStyle}>
              Back to sign in
            </a>
          </p>
        </div>
      )}
    </div>
  );
}
