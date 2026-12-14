"use client";

import { useState, type FormEvent } from "react";
import { agentAuthClient as authClient } from "arrusted/auth/ui";

export function ResetPassword({ token, initialError }: { token?: string; initialError?: string }) {
  const trimmedToken = token?.trim() ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    initialError === "INVALID_TOKEN"
      ? "This password reset link is invalid or has expired. Ask your administrator for a new link."
      : initialError
        ? "Unable to validate this password reset link."
        : null,
  );
  const [completed, setCompleted] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const data = new FormData(event.currentTarget);
    const newPassword = String(data.get("newPassword") ?? "");
    const confirmPassword = String(data.get("confirmPassword") ?? "");
    if (newPassword.length < 8) {
      setError("Password must be at least 8 characters.");
      setBusy(false);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      const result = await authClient.resetPassword({
        token: trimmedToken,
        newPassword,
      });
      if (result.error) {
        setError(result.error.message ?? "Password reset failed. The link may have expired.");
        return;
      }
      setCompleted(true);
    } catch {
      setError("Password reset could not be completed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-card">
      {completed ? (
        <div role="status">
          <h1>Password updated</h1>
          <p>Your password has been reset. You can now sign in with your new password.</p>
          <p style={{ marginTop: 20 }}>
            <a href="/auth/sign-in">Back to sign in</a>
          </p>
        </div>
      ) : trimmedToken ? (
        <>
          <h1>Set a new password</h1>
          <form onSubmit={(event) => void submit(event)}>
            <label>
              New password
              <input
                name="newPassword"
                type="password"
                minLength={8}
                autoComplete="new-password"
                required
              />
            </label>
            <label>
              Confirm password
              <input
                name="confirmPassword"
                type="password"
                minLength={8}
                autoComplete="new-password"
                required
              />
            </label>
            <button className="primary" disabled={busy}>
              {busy ? "Updating…" : "Update password"}
            </button>
          </form>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <p style={{ marginTop: 20 }}>
            <a href="/auth/sign-in">Back to sign in</a>
          </p>
        </>
      ) : (
        <>
          <h1>Reset your password</h1>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <p>Ask your administrator for a one-time password reset link.</p>
          <p style={{ marginTop: 20 }}>
            <a href="/auth/sign-in">Back to sign in</a>
          </p>
        </>
      )}
    </main>
  );
}
