import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button, useToast } from "@autograph/components";

export type AgentSessionPromptInput = {
  sessionId: string;
  title?: string;
  mcpUrl?: string;
};

type CanvasHandoff = {
  sessionId: string;
  asOf: string;
  includePendingDrafts: boolean;
};

/** Only the active Canvas header actions receive this view. */
export const CanvasHandoffContext = createContext<CanvasHandoff | null>(null);

/**
 * Formats a compact, host-agnostic prompt for resuming a Postgres-owned Canvas
 * `work_session` in any connected MCP host (Claude, Codex, Cursor, Antigravity).
 */
export function formatAgentSessionPrompt(input: AgentSessionPromptInput): string {
  return formatPrompt(input, null);
}

function formatPrompt({ sessionId, mcpUrl }: AgentSessionPromptInput, view: CanvasHandoff | null) {
  const cleanId = sessionId.trim();
  const cleanUrl = mcpUrl?.trim();
  const endpoint = cleanUrl ? ` MCP endpoint: ${cleanUrl}` : "";
  if (view?.sessionId !== cleanId) {
    return `Continue Canvas work session session_id: ${cleanId} using open_canvas.${endpoint}`;
  }
  return [
    `Open the current Canvas with open_canvas using session: ${cleanId}.${endpoint}`,
    `Use session_id: ${cleanId} and include_pending_drafts: ${view.includePendingDrafts} with describe_workspace, find_records, and aggregate.`,
    `Use the session's stored as_of for reads (shown as ${view.asOf} when copied).`,
    "Reads apply permitted staged edits already stored in the session. Unsent browser input stays in the browser.",
  ].join("\n");
}

/**
 * Compact 1-click shortcut for copying a Canvas session handoff prompt to the
 * clipboard. Designed for a web host's `Canvas` `headerActions` slot so
 * the copied prompt includes that session's current read view.
 */
export function CopySessionButton({
  sessionId,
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
  const view = useContext(CanvasHandoffContext);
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
    const prompt = formatPrompt({ sessionId, mcpUrl }, view);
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
  }, [mcpUrl, onCopied, sessionId, toast, view]);

  return (
    <Button intent={intent} size={size} onClick={() => void onCopy()}>
      {copied ? "Copied" : label}
    </Button>
  );
}
