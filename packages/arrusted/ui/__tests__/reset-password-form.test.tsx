// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { ResetPasswordForm } from "../src/reset-password-form";

afterEach(cleanup);

describe("ResetPasswordForm", () => {
  test("validates password match and submits token + newPassword", async () => {
    const onResetPassword = vi.fn(async () => ({ error: null }));
    const onSuccess = vi.fn();

    render(
      <ResetPasswordForm
        token="tok-123"
        onResetPassword={onResetPassword}
        onSuccess={onSuccess}
      />,
    );

    const newPw = screen.getByLabelText("New password");
    const confirmPw = screen.getByLabelText("Confirm password");
    const submit = screen.getByRole("button", { name: "Update password" });

    fireEvent.change(newPw, { target: { value: "Password123!" } });
    fireEvent.change(confirmPw, { target: { value: "Different123!" } });
    fireEvent.click(submit);

    expect((await screen.findByRole("alert")).textContent).toContain("Passwords do not match.");
    expect(onResetPassword).not.toHaveBeenCalled();

    fireEvent.change(confirmPw, { target: { value: "Password123!" } });
    fireEvent.click(submit);

    await waitFor(() =>
      expect(onResetPassword).toHaveBeenCalledWith({
        token: "tok-123",
        newPassword: "Password123!",
      }),
    );
    expect(await screen.findByText("Password updated")).toBeTruthy();
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  test("renders request form when onRequestReset is provided and no token is present", async () => {
    const onRequestReset = vi.fn(async () => ({ error: null }));

    render(
      <ResetPasswordForm
        onRequestReset={onRequestReset}
        onResetPassword={async () => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() =>
      expect(onRequestReset).toHaveBeenCalledWith({ email: "alice@example.com" }),
    );
    expect(await screen.findByText("Check your email")).toBeTruthy();
  });

  test("shows administrator fallback and expired-link banner when request mode is disabled", () => {
    render(
      <ResetPasswordForm
        initialError="INVALID_TOKEN"
        allowRequest={false}
        onResetPassword={async () => {}}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain("invalid or has expired");
    expect(screen.getByText(/Ask your administrator for a one-time reset link/)).toBeTruthy();
  });
});
