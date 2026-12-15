import { useCallback, useEffect, useRef, useState } from "react";
import { Button, useToast } from "@autograph/components";

export type AgentSessionPromptInput = {
  sessionId: string;
  title?: string;
  mcpUrl?: string;
};

/**
 * Formats a compact, host-agnostic prompt for resuming a Postgres-owned Canvas
 * `work_session` in any connected MCP host (Claude, Codex, Cursor, Antigravity).
 */
export function formatAgentSessionPrompt({
  sessionId,
  title,
  mcpUrl,
}: AgentSessionPromptInput): string {
  const cleanId = sessionId.trim();
  const cleanTitle = title?.trim();
  const label = cleanTitle ? `"${cleanTitle}" (session_id: ${cleanId})` : `session_id: ${cleanId}`;
  const base = `Continue Canvas work session ${label} using open_canvas.`;
  const cleanUrl = mcpUrl?.trim();
  return cleanUrl ? `${base} MCP endpoint: ${cleanUrl}` : base;
}

/**
 * Compact 1-click shortcut for copying a Canvas session handoff prompt to the
 * clipboard. Designed for a web host's `Canvas` `headerActions` slot so
 * `<Canvas />` itself stays host-agnostic.
 */
export function CopySessionButton({
  sessionId,
  title,
  mcpUrl,
  label = "Copy for agent",
  intent = "ghost",
  size = "sm",
  onCopied,
}: AgentSessionPromptInput & {
  label?: string;
  intent?: "ghost" | "secondary";
  size?: "xs" | "sm";
  onCopied?: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const onCopy = useCallback(async () => {
    const prompt = formatAgentSessionPrompt({ sessionId, title, mcpUrl });
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      onCopied?.();
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
      toast.success("Copied session prompt for an agent");
    } catch {
      toast.warning("Could not copy to clipboard");
    }
  }, [mcpUrl, onCopied, sessionId, title, toast]);

  return (
    <Button intent={intent} size={size} onClick={() => void onCopy()}>
      {copied ? "Copied" : label}
    </Button>
  );
}
