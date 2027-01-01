# Arrusted Roadmap

> This page records package decisions and release history. See the
> [changelog](../CHANGELOG.md) for changes and [contracts](contracts.md)
> for current behavior.

---

## Current State

The [0.4.5 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-from-044-to-045)
cover saved filter settings and updated app guides.

The [0.4.4 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-from-043-to-044)
cover the updated history operation and report examples.

The [0.4.3 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-from-042-to-043)
cover native form validation and the refreshed app guides.

See the [0.4.2 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-from-041-to-042)
before testing on a copy of an existing app.

See the [quick start](../README.md#quick-start) to create an app with the [latest release](https://www.npmjs.com/package/arrusted) or the
[source setup](../README.md#working-from-source) to run from this checkout.
For existing apps, see the [0.4 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-from-030-to-040)
and [changelog](../CHANGELOG.md).
The completed items below record what each change delivered at the time. Use the
[contracts](contracts.md) for current behavior, including agent permissions.

- **Published on npm (`latest`, Sigstore provenance via OIDC Trusted Publishing):**
  - `arrusted@latest` (consolidated unscoped package: core, auth, UI, Canvas, MCP)
  - `@arrusted/cli-darwin-arm64@latest`
  - `@arrusted/cli-linux-x64@latest`
- **Packaging & Runtime:**
  - Single unscoped `arrusted` package with layered `arrusted/ui/styles.css` + opt-in `arrusted/ui/base.css`, SSR-safe `arrusted/canvas`, Node-safe `arrusted/canvas/server`, `arrusted/auth/{agent,ui}`, MIT `ag-charts-community` default, and packaged `assets/mcp-app.html`.
  - `migrate.ts`, `restore-points.ts`, and `migration-lock.ts` live canonically under `packages/arrusted/arrusted/src/`; starter `app/` consumes `arrusted/*`.
  - `external_key` retired across CLI/UI/MCP, Rust kernel, and SQL runtime (Part A of `#31`).
  - `domain-libs/*` and `engines/schema-catalog` extracted to [`withAutograph/model-home`](https://github.com/withAutograph/model-home) (`#28`).
  - `packages/provisioning`, `packages/integration-runtime`, `packages/modules/integrations`, `packages/agents/reference-resolution`, and obsolete v1 docs removed; `packages/kernel` `postgres-engine` feature-gated out of `schema-compiler`.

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
  - **Kept:** `canvas`, `canvas-host`, `work-session-tools` (for `arrusted/canvas` and `arrusted/import`), `auth` (pruned to single-organization + agent-grant + canvas-frame surface), `currency-rates` (+ `engines/currency`), `modules/org-chart`, and `.storybook`. (`domain-libs/*` and `engines/schema-catalog` were extracted to [`withAutograph/model-home`](https://github.com/withAutograph/model-home) and removed from this repo; legacy `csv-workspace` and `modules/source-import` were removed in `#115` after `#31`/`#32` landed.)
  - **Deleted:** `app-runtime`, `dashboard-agent-evals`, `platform-http`, `platform-service-runtime`, `platform-microfrontends`, `next-config`, `agent-foundation`, `rust-auth`, `provisioning`, `protected-installer`, `integration-runtime`, `modules/integrations`, `agents/reference-resolution`, `playwright-config`, v1 PaaS multi-org/operator auth files & harnesses, and obsolete v1 Gateway / Microfrontends / Ampersand / App-Builder docs.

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

- [x] **`arrusted/canvas` + Lighter Draft Approvals + Policy-Aware SQL Runtime** (PR #93, closes [#45](https://github.com/withAutograph/arrusted-development/issues/45); PR #145 + follow-up E2E/docs PR, closes [#29](https://github.com/withAutograph/arrusted-development/issues/29)):
  - Exported `arrusted/canvas`, `arrusted/canvas/client`, `arrusted/canvas/server`, and `arrusted/canvas/protocol` alongside `agent_writes.allow_mainline` and `$historyActorId`/`$historyNotes`.
  - Policy-enabled SQL runtime support for drafts, `change_set_diff`, `revert`, `recent_activity`, Canvas Save, and `agent_run` recording (`write ⊆ read`, human-only approve/revert with post-lock & relation-target re-authorization, uniform `'history'` metadata disclosure, and policy-scoped Save thread anchoring).
- [x] **Hosted `/reset-password` UI + one-time invite links** in `arrusted/auth` / `arrusted/ui` ([#30](https://github.com/withAutograph/arrusted-development/issues/30)).
- [x] **Web-First Ingestion & Mapping Component + Retire `external_key`** (PRs #99, #100, #120, #121, #123; closes [#31](https://github.com/withAutograph/arrusted-development/issues/31)):
  - Shipped web-first, host-agnostic `<DataImporter />` (`arrusted/import`, `arrusted/import/server`, `arrusted/import/ui`, and MCP App `open_importer` door) shared by one-off CSV uploads (`#31`) and recurring connectors (`#32`), with saved mappings (`SavedImportMapping`), deterministic browser preparation, and a *"needs mapping"* queue for connector drift.
  - Retired `external_key` / `$externalKey` / `records:import --key` across the user-facing import/CLI/UI/MCP surfaces (PR #99) and low-level Rust kernel, SQL substrate/forward migration, CUE contracts, and TypeScript runtime (PR #100), in favor of explicit `is_unique` field matching (`matchBy` / `--match`) + client-generated UUIDs (`new_record_id`).
- [x] **Lightweight Integration Convention (`importRecords()`)** (PR #123; closes [#32](https://github.com/withAutograph/arrusted-development/issues/32)):
  - Provider-neutral `importRecords({ table, source, records })` helper sharing the `#31` Mapping artifact + opt-in `import_mapping` / `connection` / `sync_log` CUE templates + `add-integration` skill for MCP-pull crons and webhook-push routes.
- [x] **Managed-Postgres Undo Without Local `libpq` & Restore Conversational Pre-Build Design Flow** (closes [#33](https://github.com/withAutograph/arrusted-development/issues/33)):
  - Explicit opt-in Neon API branch-snapshot undo (`NEON_UNDO_MODE=branch_restore`, default `pg_dump`) via `POST /branches/{branch_id}/restore` with `preserve_under_name`, multi-database branch guard (`--force` to override), and Node `pg` post-restore verification — zero local `pg_dump`/`pg_restore`/`psql` required.
  - Conversational pre-build design workflow restored in `.agents/skills/design-app/SKILL.md`.

---

## `1.0` Release Bar

- [x] **Local `create` opening flow & scripted E2E agent acceptance gate** (PR #131 + E2E acceptance harness; closes [#34](https://github.com/withAutograph/arrusted-development/issues/34)):
  - Agent-neutral `.agents/skills/` (with `.claude/skills` symlink) and `arrusted create` opening flow using existing `gh`, `vercel`, and Neon logins with zero hosted control plane.
  - Scripted E2E acceptance harness (`mise run test:e2e-acceptance`) covering Sales CRM and Two-Shop Bakery in both deterministic CI mode (zero LLM spend) and on-demand live agent mode (`--agent claude|codex|cursor`).
