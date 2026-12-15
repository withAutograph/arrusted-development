import { appId, requiredEnv } from "../../../data/auth";
import { CopyUrlButton } from "./copy-url-button";

export const dynamic = "force-dynamic";

export default function ConnectMcpPage() {
  const origin = new URL(requiredEnv("BETTER_AUTH_URL")).origin;
  const mcpUrl = `${origin}/${appId}/api/mcp`;

  return (
    <main className="page">
      <h1>Connect an AI agent</h1>
      <p>
        Add this app&apos;s MCP endpoint to any MCP-compatible host (Claude, Codex, Cursor, or
        Antigravity). Sign-in and permissions are handled automatically via OAuth.
      </p>
      <section className="card" style={{ marginTop: 16 }}>
        <h2>MCP endpoint</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 8 }}>
          <code>{mcpUrl}</code>
          <CopyUrlButton value={mcpUrl} />
        </div>
      </section>
      <section className="card" style={{ marginTop: 16 }}>
        <h2>Resuming a Canvas session</h2>
        <p>
          Once connected, ask your agent to continue any session by title (or run the{" "}
          <code>continue_session</code> prompt). You can also click <strong>Copy for agent</strong>{" "}
          on any Canvas session to copy a ready-to-paste handoff prompt.
        </p>
      </section>
    </main>
  );
}
