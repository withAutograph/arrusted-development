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

`0.1.0-alpha.4` shipped and closed the `0.1` alpha hotfix hold. In `0.2`, `@arrusted/{core,auth,ui}` are consolidated into a single unscoped `arrusted` package (retaining the invisible `@arrusted/cli-{darwin-arm64,linux-x64}` optional platform packages), `migrate.ts` / `restore-points.ts` / `migration-lock.ts` live canonically under `packages/arrusted/arrusted/src/`, and `arrusted-auth` is folded into `arrusted auth`. Starter `app/` cutover (#27) waits for `arrusted/canvas` (#29).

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
  - **Kept:** `canvas`, `canvas-host`, `work-session-tools` (for 0.2 `@arrusted/canvas`), `currency-rates` (+ `engines/currency`), `agents/reference-resolution` + deterministic `csv-workspace` / `modules/source-import` (for 0.2 MCP-App CSV importer), `modules/org-chart`, `integration-runtime` + `modules/integrations` + `docs/integrations/*` (kept for template/adapter extraction alongside `domain-libs/*`), `playwright-config` (for 1.0 E2E acceptance), `.storybook`, and `domain-libs/*` (until extracted into `arrusted-templates`).
  - **Held for post-0.1-alpha:** `packages/auth`, `provisioning`, `platform-microfrontends`, `protected-installer`, `next-config`.
  - **Deleted:** `app-runtime`, `dashboard-agent-evals`, `platform-http`, `platform-service-runtime`, `rust-auth`, and 17 obsolete hosted-Gateway / Microfrontends / App-Builder docs.

---

## Hold Until 0.1 Alpha Stabilizes (`0.1` GA)

- [x] **Port `-v1` Kernel Enhancements (pulled forward for `0.1.0-alpha.3`)** ([#25](https://github.com/withAutograph/arrusted-development/issues/25), PR #39 + PR #38):
  - `#1846`: Opt-in `is_unique: true` on single relation fields (1:1 child models).
  - `#1815`: Multi-field `unique_together` constraints (e.g., `(company, period)`).
  - `#1845`: Independent CUE grants for history `actor` and `notes` under a declared policy.
- [ ] **Canonical `migrate.ts` / `restore-points.ts` move + starter `app/` cutover to `@arrusted/{core,auth,ui}`** ([#27](https://github.com/withAutograph/arrusted-development/issues/27), closes [#19](https://github.com/withAutograph/arrusted-development/issues/19)):
  - Move `migrate.ts` and `restore-points.ts` canonically into `packages/arrusted/core`.
  - Cut starter `app/` over to `@arrusted/{core,auth,ui}` using the custom-pages + grid pattern validated by early alpha apps (or add a minimal `app/scripts/people.ts` wrapper earlier if needed to close #19 before full cutover).
- [ ] **`0.1` Runtime & Undo Hardening** ([#26](https://github.com/withAutograph/arrusted-development/issues/26)):
  - `@arrusted/core` route hardening (`?dry_run=true` not mutating, bounded reads, runtime login rotation recovery docs).
  - Managed-Postgres undo edge cases (refuse when owner administers without inheriting app role, `public` extensions, policy roles / `relforcerowsecurity` / column ACLs / type owners).
- [ ] **Separate Templates Repository (`arrusted-templates`)** ([#28](https://github.com/withAutograph/arrusted-development/issues/28)):
  - Extract `domain-libs/*` starter schemas as copyable CUE templates and optional design-system theme presets into a separate low-risk repo.

---

## `0.2` Product Horizon (Explicitly Deferred From `0.1`)

- [ ] **`@arrusted/canvas` + Policy-Aware Drafts & Agent Runs** ([#29](https://github.com/withAutograph/arrusted-development/issues/29)):
  - Finish `#1812` (policy-enabled draft staging, `change_set_diff`, revert, `recent_activity`, and history `actor`/notes disclosure) + policy-aware `agent_run` recording + `#1825`/`#1847` (`allow_agent_mainline: true`), and package `@arrusted/canvas`.
- [ ] **Hosted `/reset-password` UI + one-time invite links** in `@arrusted/auth` / `@arrusted/ui` ([#30](https://github.com/withAutograph/arrusted-development/issues/30)).
- [ ] **MCP-App CSV/Data Importer & Retire `external_key`** ([#31](https://github.com/withAutograph/arrusted-development/issues/31)):
  - Build an MCP App rendered inside the user's host coding agent, reusing deterministic `csv-workspace`, preview UI, and `agents/reference-resolution`.
  - Retire `records:import --key` and legacy `external_key` in favor of `is_unique` field matching + client-generated UUIDs (`new_record_id`).
- [ ] **Lightweight Integration Convention (`importRecords()`)** ([#32](https://github.com/withAutograph/arrusted-development/issues/32)):
  - Provider-neutral `importRecords({ table, source, records })` helper + starter `connections` / `sync_log` table template + `add-integration` skill for MCP-pull crons and webhook-push routes.
- [ ] **Managed-Postgres Undo Without Local `libpq` & Restore Conversational Pre-Build Design Flow** ([#33](https://github.com/withAutograph/arrusted-development/issues/33)):
  - Option to use Neon branch snapshots via API without local `pg_dump`/`pg_restore`.
  - Bring forward the conversational pre-build design workflow from `app-builder` / `arrusted-development-v1`.

---

## `1.0` Release Bar

- [ ] **Local `create` opening flow & scripted E2E agent acceptance gate** ([#34](https://github.com/withAutograph/arrusted-development/issues/34)):
  - Agent-neutral skills (Claude Code / Codex / Cursor); `gh` + `vercel` + Neon provisioning with zero hosted control plane.
  - Scripted E2E agent acceptance gate (sample CRM + bakery builds validating expected behavior).
