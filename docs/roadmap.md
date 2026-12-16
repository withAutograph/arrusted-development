# Arrusted Roadmap

> **Single source of truth** for Arrusted's post-`0.1.0-alpha.2` roadmap, package
> keep/litigate/delete posture, and 0.1-alpha parallelization rules. Mirrors open
> GitHub Issues & Milestones in `withAutograph/arrusted-development`.

---

## Current State (`0.1.0-alpha.2` Shipped — 0.1 Alpha Ready)

- **Published on npm (`latest` + `alpha`, Sigstore provenance):**
  - `@arrusted/core@0.1.0-alpha.2`
  - `@arrusted/auth@0.1.0-alpha.2`
  - `@arrusted/ui@0.1.0-alpha.2`
  - `@arrusted/cli-darwin-arm64@0.1.0-alpha.2`
  - `@arrusted/cli-linux-x64@0.1.0-alpha.2`
  - `0.1.0-alpha.1` deprecated across all 5 packages; git tag `v0.1.0-alpha.2` pushed on `45830bf`.
- **CI & Governance on `main`:**
  - 22/22 CI checks passing (`check / Check` green on `main`).
  - Repository Ruleset `28258085` enforcing `check / Check` + resolved review threads on `main`.
  - Release workflow (`.github/workflows/release-arrusted.yml`) switched to npm **OIDC Trusted Publishing** via protected `npm-deploy` environment (no `NPM_TOKEN`), two-pass `promote_latest`, and pre-publish `macos-15` `darwin-arm64` smoke check (PR #22).
- **Multi-app readiness:** Unlocked on `0.1.0-alpha.2` for two separately deployed Next.js apps (**Acme CRM** and **Acme Company Data**) sharing one Neon Postgres database, one CUE schema, isolated `auth_*` schemas, DB-enforced CUE table privacy (`policy_declared = true`), and human `mainline` saves via `EditableRowVersionGrid` (`analytics: "advanced"`).

---

## 0.2 Packaging Baseline (Hold Lifted After `0.1.0-alpha.4`)

`0.1.0-alpha.4` shipped and closed the `0.1` alpha hotfix hold. In `0.2`, `@arrusted/{core,auth,ui}` are consolidated into a single unscoped `arrusted` package (retaining the invisible `@arrusted/cli-{darwin-arm64,linux-x64}` optional platform packages), `migrate.ts` / `restore-points.ts` / `migration-lock.ts` live canonically under `packages/arrusted/arrusted/src/`, `arrusted-auth` is folded into `arrusted auth`, and starter `app/` is cut over to `arrusted/*` (#27, PR #96).

---

## Tier 1 — Immediate No-Regret Parallel Wins

- [x] **Tier 1A — OIDC Trusted Publishing + `darwin-arm64` smoke check + `v0.1.0-alpha.2` tag** (PR #22).
- [x] **Tier 1B — Public-repo & licensing hygiene + canonical roadmap + skills updates** (PR #35):
  - Commit `docs/roadmap.md` and mirror arcs as GitHub Issues + Milestones.
  - Add root `SECURITY.md` and enable GitHub Private Vulnerability Reporting.
  - Add statically linked Rust crate notices (`Cargo.lock`) to `packages/arrusted/cli-{darwin-arm64,linux-x64}/THIRD_PARTY_NOTICES.md` and `"license": "MIT"` on remaining workspace manifests.
  - Update `.claude/skills/{add-section,deploy,design-app}` for `--allow-retire` and `migrate:undo --force`.
  - Clean up leftover local review worktrees.

---

## Tier 2 — Parallel-Safe Repo Slimming (Zero Overlap With `@arrusted/*` Runtime)

- [x] **Delete `.config/mise/scripts/repository/schema-release*.ts` (~1,423 LOC)** ([#23](https://github.com/withAutograph/arrusted-development/issues/23)):
  - Repoint the 7 remaining test fixtures (`generated-app-runtime`, `currency-rates`, `work-session-tools`, etc.) to `compileSchema()`.
  - Remove `schema-release*.ts`, its 3 test files, and `.config/mise/tasks/schema/release` (also eliminates the 60s `Platform (runtime)` CI timeout flake).
- [x] **Litigated package keep-vs-cut audit (do NOT cut blindly)** ([#24](https://github.com/withAutograph/arrusted-development/issues/24)):
  - **Kept:** `canvas`, `canvas-host`, `work-session-tools` (for 0.2 `@arrusted/canvas`), `currency-rates` (+ `engines/currency`), `agents/reference-resolution` + deterministic `csv-workspace` / `modules/source-import` (for 0.2 MCP-App CSV importer), `modules/org-chart`, `integration-runtime` + `modules/integrations` + `docs/integrations/*` (kept for template/adapter extraction), `playwright-config` (for 1.0 E2E acceptance), and `.storybook`. (`domain-libs/*` and `engines/schema-catalog` were extracted to [`withAutograph/model-home`](https://github.com/withAutograph/model-home) and removed from this repo.)
  - **Held for post-0.1-alpha:** `packages/auth`, `provisioning`, `platform-microfrontends`, `protected-installer`, `next-config`.
  - **Deleted:** `app-runtime`, `dashboard-agent-evals`, `platform-http`, `platform-service-runtime`, `rust-auth`, and 17 obsolete hosted-Gateway / Microfrontends / App-Builder docs.

---

## Hold Until 0.1 Alpha Stabilizes (`0.1` GA)

- [x] **Port `-v1` Kernel Enhancements (pulled forward for `0.1.0-alpha.3`)** ([#25](https://github.com/withAutograph/arrusted-development/issues/25), PR #39 + PR #38):
  - `#1846`: Opt-in `is_unique: true` on single relation fields (1:1 child models).
  - `#1815`: Multi-field `unique_together` constraints (e.g., `(company, period)`).
  - `#1845`: Independent CUE grants for history `actor` and `notes` under a declared policy.
- [x] **Canonical `migrate.ts` / `restore-points.ts` move + starter `app/` cutover to `arrusted`** (PR #87 + PR #96, closes [#27](https://github.com/withAutograph/arrusted-development/issues/27), closes [#19](https://github.com/withAutograph/arrusted-development/issues/19)):
  - Moved `migrate.ts` and `restore-points.ts` canonically into `arrusted`, switched default Canvas charts to MIT `ag-charts-community` (`arrusted/canvas/charts-advanced` optional), exported `arrusted/auth/{agent,ui}`, and cut starter `app/` over to `arrusted/*` with `bun run people`.
- [x] **`0.1` Runtime & Undo Hardening** ([#26](https://github.com/withAutograph/arrusted-development/issues/26)):
  - `arrusted` route hardening (`?dry_run=true` non-mutating, bounded `recordsGET`, runtime login rotation & rebind recovery docs).
  - Managed-Postgres undo edge cases (refuse when owner administers/belongs to an app role without `USAGE` inheritance, refuse dropping `public` extensions, and Postgres regression tests for policy roles, `relforcerowsecurity`, column ACLs, and type owners).
- [x] **Separate Templates Repository ([`withAutograph/model-home`](https://github.com/withAutograph/model-home))** ([#28](https://github.com/withAutograph/arrusted-development/issues/28)):
  - Extracted `domain-libs/*` starter schemas (11 compile-verified standalone `#AppManifest` CUE blueprints + `catalog.json`) and integration recipes into [`withAutograph/model-home`](https://github.com/withAutograph/model-home) (the published name for `arrusted-templates`), and removed in-tree `packages/domain-libs/*` and `packages/engines/schema-catalog` from this repository. Optional `theme.css` token-override contract docs are tracked separately in [#52](https://github.com/withAutograph/arrusted-development/issues/52).

---

## `0.2` UX & Product-Architecture Alignment ("One App, Two Doors")

- **Web-complete invariant:** Every framework workflow (CRUD, Canvas, Draft Review, CSV/Connector Mapping) works 100% end-to-end in the browser with no AI host required.
- **Shared operational state across hosts:** Every Canvas `work_session` is Postgres-owned by the app, not locked to Claude/Codex/Antigravity/Cursor. Connected MCP hosts discover sessions by title or recency (`list_sessions`, `continue_session` prompt, `open_canvas`), the MCP App frame includes a 1-click *"Open in browser"* return link, and the web Canvas offers a compact *"Copy for agent"* shortcut (plus a dedicated Connect AI settings page for one-time MCP setup, keeping Draft Review as a first-class operational nav surface).
- **Parity model:** 100% behavioral parity in auto-generated MCP tools (same permissions, validation, drafts, approvals); selective visual parity in bounded, task-shaped MCP App views sharing one Canvas bundle with modes (**Canvas**, **Import/Mapping**, **Draft Review**) — never mirror the full Next.js app shell inside an AI host. Custom Next.js pages participate via shared schema/domain MCP tools + deep links.
- **In-app AI posture:** Keep general `agent-chat` dead (no global chat sidebar). Persistent multi-turn agent work lives in external MCP hosts; in-app AI is scoped strictly to bounded, stateless, anchored proposals (*"Suggest mapping"*, *"Resolve references"*, *"Explain conflicts"*, or optional single-shot selection/thread proposals that emit previewable staged diffs into the existing review UI).

---

## `0.2` Product Horizon (Explicitly Deferred From `0.1`)

- [x] **`arrusted/canvas` + Lighter Draft Approvals** (PR #93, closes [#45](https://github.com/withAutograph/arrusted-development/issues/45), part of [#29](https://github.com/withAutograph/arrusted-development/issues/29)):
  - Exported `arrusted/canvas`, `arrusted/canvas/client`, `arrusted/canvas/server`, and `arrusted/canvas/protocol` alongside `agent_writes.allow_mainline` and `$historyActorId`/`$historyNotes`.
  - Policy-enabled SQL runtime support for drafts, `change_set_diff`, `revert`, `recent_activity`, and `agent_run` recording (`#29` remaining tail) is deferred to `0.3` (full design spec saved on [#29](https://github.com/withAutograph/arrusted-development/issues/29)).
- [x] **Hosted `/reset-password` UI + one-time invite links** in `arrusted/auth` / `arrusted/ui` ([#30](https://github.com/withAutograph/arrusted-development/issues/30)).
- [ ] **Web-First Ingestion & Mapping Component + Retire `external_key`** ([#31](https://github.com/withAutograph/arrusted-development/issues/31)):
  - Build a web-first, host-agnostic Ingestion & Mapping component (also mounted as a bounded MCP App) shared by both one-off CSV uploads (`#31`) and recurring connectors (`#32`), with **Mapping** as a first-class saved artifact (`source → map → preview diff → commit`), deterministic browser preparation, and a *"needs mapping"* queue for connector drift.
  - Retired `external_key` / `$externalKey` / `records:import --key` across the user-facing import/CLI/UI/MCP surfaces (PR A1) and low-level Rust kernel, SQL substrate/forward migration, CUE contracts, and TypeScript runtime (PR A2), in favor of explicit `is_unique` field matching (`matchBy` / `--match`) + client-generated UUIDs (`new_record_id`).
- [ ] **Lightweight Integration Convention (`importRecords()`)** ([#32](https://github.com/withAutograph/arrusted-development/issues/32)):
  - Provider-neutral `importRecords({ table, source, records })` helper sharing the `#31` Mapping artifact + starter `connections` / `sync_log` table template + `add-integration` skill for MCP-pull crons and webhook-push routes.
- [ ] **Managed-Postgres Undo Without Local `libpq` & Restore Conversational Pre-Build Design Flow** ([#33](https://github.com/withAutograph/arrusted-development/issues/33)):
  - Option to use Neon branch snapshots via API without local `pg_dump`/`pg_restore`.
  - Bring forward the conversational pre-build design workflow from `app-builder` / `arrusted-development-v1`.

---

## `1.0` Release Bar

- [ ] **Local `create` opening flow & scripted E2E agent acceptance gate** ([#34](https://github.com/withAutograph/arrusted-development/issues/34)):
  - Agent-neutral skills (Claude Code / Codex / Cursor); `gh` + `vercel` + Neon provisioning with zero hosted control plane.
  - Scripted E2E agent acceptance gate (sample CRM + bakery builds validating expected behavior).
