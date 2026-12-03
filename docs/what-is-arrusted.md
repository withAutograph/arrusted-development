# What Is Arrusted?

## Your Database Probably Has Amnesia

Most internal business applications overwrite reality every time a row changes. When a client's deal terms shift, a company's valuation updates, an order book reprices, a piece of equipment changes hands, or a vendor contract renews, a standard `UPDATE` erases what used to be true, *when* it changed in the real world versus *when* you learned about it, and *why* it happened.

To cope, teams splinter their operations across rigid SaaS tools, ad-hoc spreadsheets, and sprawling docs that go stale the day they are written. Worse, flat CRUD databases make AI dangerous: let an agent write directly to a table with amnesia and a single bad tool call silently corrupts history; ask an agent to explain how a client relationship or company evolved and all it sees is today's flattened row.

### Who Arrusted Is For

Arrusted is infrastructure for **any internal operational application where reality isn't a static snapshot—it's an evolving story.**

Whenever your team tracks living entities—client relationships, commercial deals, companies and market data, orders, physical assets, vendor commitments, or teams—whose state changes over time from messy real-world signals, Arrusted gives humans and AI agents a shared system where:

- every fact carries temporal history and provenance out of the box,
- structured timelines can be read and narrated like a coherent story, and
- agents can do heavy operational lifting while humans keep judgment over what gets committed.

---

## What You Can Actually Do With It

Before getting into compilers or database internals, here is what a team can do with Arrusted in plain language—across **building** the app, **modeling** reality, and **operating** with AI.

### 1. Build: Vibecode Custom Internal Apps Without Creating Sprawl

- **Snap together rich operational views from real data blocks:** Describe what you want to your coding agent (Claude Code, Codex, Cursor) and assemble tailored apps from ready-made building blocks—editable spreadsheets, filterable and grouped data tables with saved views, Kanban boards, master-detail record panels, relation navigators, charts, KPI cards, and templated document generators.
- **Start from recipes or from scratch:** Pull starter schemas and composable domain templates from [`model-home`](https://github.com/withAutograph/model-home) to get moving immediately, or author custom models for your own domain and evolve them as your workflows grow.
- **Separate permanent pages from scratch thinking (without Notion-style sprawl):** Collaborative workspaces usually decay into hundreds of forgotten pages because permanent dashboards and one-off scratch work live in the same place. Arrusted splits work across three surfaces backed by the same data:
  1. **Durable custom pages** for the views your team checks the same way every day (pipeline boards, KPI dashboards, account directories, review queues).
  2. **Ephemeral Canvases**—temporary working sessions where you drop live grids, charts, entity graphs, KPIs, and notes side-by-side to work through a deal structure, commercial scenario, or operational plan, discuss specifics in cell-pinned comment threads, save the changes that stick, and close the scratchpad without leaving clutter behind.
  3. **Ambient agent surfaces**—Slack bots, scheduled briefings, and chat sessions that surface *what matters today* right where your team already works.
- **Change your mind safely:** Add fields, adjust options, or roll back a schema migration with built-in restore points and one-step undo, deployed on your own Postgres and Vercel accounts with no hosted lock-in.

### 2. Model: Capture Past, Present, and Future So Data Tells a Story

- **Scrub through time by default:** Every app comes with an *"as-of date"* time machine. Inspect what a client account, portfolio company's share price and milestones, inventory ledger, or team structure looked like six months ago, what is active today, and what is scheduled to take effect next quarter—without hand-rolling snapshot tables.
- **Know *how* you know every fact:** Every change records when it took effect, when it was recorded, who or what produced it (a call transcript, an integration sync, a spreadsheet upload, an agent run, or a teammate's edit), and why. Because the database preserves causality and sequence natively, an agent or teammate can turn any entity's history straight into a clear written narrative—and revert any bad batch cleanly.
- **Let fuzzy ideas harden gradually:** Real decisions rarely start as clean database rows. Sketch tentative plans on a Canvas or stage proposed edits as drafts, inspect an automatic impact summary of affected records and totals, and promote changes to mainline truth only when they are ready.

### 3. Operate: Put Agents to Work on Real Data—With Human Judgment in the Loop

- **Throw gnarly spreadsheets at an AI import workspace:** Upload inconsistent CSV exports from customers, partners, or legacy systems. An LLM-assisted import workspace inspects columns, cleans formatting quirks, resolves references against existing records, and flags duplicates in an interactive preview—so you review and approve clean rows instead of debugging import scripts.
- **Collaborate with agents as analysts, not unguarded writers:** Agents can query historical state, assemble a Canvas of charts and tables to investigate a question, propose cell-level updates inside review threads, and maintain standing rules to keep records fresh—**while a human holds the `Save` button** for anything that mutates the source of truth (or explicitly opts specific low-risk flows into automated writes).

---

## Agent-Native From the Ground Up

Most "AI-powered" business software bolts a chat sidebar onto a traditional web UI. Arrusted treats **agent protocols and working sessions—not just browser tabs—as first-class surfaces**:

- **Designed as an MCP App, not just a website:** Every Arrusted app can expose an OAuth-authenticated MCP server (`ui://autograph/canvas`). Inside Claude, ChatGPT, or another MCP-capable host, asking about a deal, account, or anomaly doesn't have to stop at a text reply—the agent can open a live interactive Canvas inline in chat, populate it with grids and charts, stage proposed updates, and call `request_save` when it wants your sign-off.
- **Pluggable across the integration and MCP ecosystem:** Bring live external context in and push workflows out. Pair Arrusted with unified API and agent-tool platforms—such as **Ampersand, Merge, Composio, and Runlayer**—as well as direct webhooks and external MCP servers, so agents can cross-reference CRMs, ERPs, ticketing systems, call recorders, or market feeds and compile incoming events into auditable updates.
- **Built for Slack bots and ambient workflows:** Because reads, session staging, diffs, and save requests all live behind clean, authenticated server and MCP contracts, building a Slack app that posts morning deal/ops digests, answers ad-hoc questions in threads, or lets an owner review a staged change from Slack is a thin adapter rather than a rewrite.
- **LLMs maxed out on messy inputs; deterministic code at the write gate:** Agents have wide latitude where judgment and language shine—interpreting messy files, reconciling fuzzy entity names, summarizing how an account evolved, or drafting multi-record updates—while deterministic compilers validate and dry-run every proposed write before commit.

---

## Under the Hood: Why Vibecoding on This Stays Safe

Asking a coding agent to build an app like this from scratch on plain Next.js and Postgres usually produces flat tables that overwrite history, floating-point money bugs, leaky tenant permissions, and unsafe SQL tool-calls.

Arrusted pushes the hard systems engineering into the substrate so the application code your agent writes stays small, legible, and mechanically safe:

- **CUE-to-Postgres Schema Compiler & Rust Kernel (`packages/schema-compiler`, `packages/kernel`):** A compact declarative `.cue` schema compiles into physical Postgres tables with effective-dated row-version storage, database-enforced Row-Level Security and table privacy policies, exact `Decimal` / currency-rate types, draft-vs-mainline isolation, idempotent change-sets, and online additive migrations.
- **Single Audited Write Boundary:** UI edits, CSV imports, integration webhooks, and agent proposals all compile down to the same typed `ApplyChangeSet` envelope. Nothing bypasses validation, provenance attribution, or dry-run checks.
- **Zero-Drift Contracts & Sandboxed Execution:** Rust-to-TypeScript contract generation keeps server, UI, and agent tool schemas locked at compile time; QuickJS sandboxing isolates untrusted data transformations; and trust-tiered UI composition registries bound what saved views and agents can render.
- **Mechanical Guardrails for Coding Agents:** Workspace ownership checks and `ast-grep` architecture rules run in hooks and CI—ensuring generated app code cannot bypass the review/save boundary, mix pure calculation engines with UI state, or leak sensitive credentials.
