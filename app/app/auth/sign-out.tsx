"use client";
import { agentAuthClient as authClient } from "arrusted/auth/ui";
export function SignOut() {
  return (
    <button
      onClick={() => void authClient.signOut().then(() => window.location.assign("/auth/sign-in"))}
    >
      Sign out
    </button>
  );
}
