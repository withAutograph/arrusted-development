# Changelog

All notable changes to `arrusted` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.1] — Prepared for verification, unpublished

### Added
- `listAll()` on the generated data client for reading up to 10,000 rows in one active `requestTransaction` or repeatable-read snapshot without silent truncation.
- `field: null` shorthand on `update` / `writes.update` for clearing optional non-`json` fields (`json` fields retain literal JSON `null` distinct from explicit `clear`).
- `toFormError(error, { fields })` and draft conflict extraction helpers for browser-safe validation, uniqueness, constraint, version, and authorization errors.
- `op: "in"` filtering on scalar `relation` fields (1–100 lowercase record UUIDs) and internal `is_unique` `number` `matchBy` batching in 50-key `op: "in"` reads and 100-row `$version` pages with exact `eq` fallback for exotic numeric spellings.
- `value?: boolean` support on `isNull` filters (`false` matches non-null rows).
- Single-role `APP_KERNEL_ROLE` inference during `arrusted migrate`, multi-role mismatch warning during `arrusted compile`, and automatic PostgreSQL client major-version resolution (`pg_dump`, `pg_restore`, `psql`) for keg-only Homebrew and standard versioned install paths.
- Database-scoped `.local/credentials/` filenames so adding the same email across two databases never overwrites the first database's password file.
- `arrusted create` skips the initial commit gracefully (printing the follow-up commit command and exiting `0`) when git `user.name` / `user.email` is unset (without `--github`).
- Starter `tsconfig.json` now declares `"types": ["node", "bun"]` alongside `@types/bun` in `devDependencies`, and starter `next.config.ts` disables automatic Next.js 16.5 `AGENTS.md` mutation while adding a static pointer to `node_modules/next/dist/docs/`.
- Documentation and skill guides for reserved field IDs, `many_relations` + `lookup` multi-choice patterns, `known_aliases` semantics by model kind, exposing app domain saves as MCP tools, and checking writes against a throwaway database; `cue-patterns.md` examples now compile in CI.

### Fixed
- Inlined `LANGUAGE plpgsql` `kernel_canonical_json` and added nanosecond `statSync` dev caching in `verifyCheckedRelease` to remove multi-model policy read latency spikes.
- Refused archived table/field public name or label reuse immediately during schema compilation without breaking already-live replacement IDs from `0.3.0`.
- Enforced the 768 KiB import preview byte limit both upfront and after `recordId`/`ifVersion` enrichment before `kernel_validate_change_set_dry_run`.
- Caught plain-decimal duplicate `number` `matchBy` values, mixed explicit-`recordId` + `matchBy` duplicate keys, and duplicate resolved `recordId`s across exotic numeric spellings during preview.
- Unified stale-schema read, work-session, and write errors, reported allowed ranges on `history` and query `limit`/`offset` errors, added `record a new agent run with a new runId` guidance to `agent_run_schema_mismatch`, and narrowed `kernel_apply_idempotency_mismatch` diagnostics to core structural categories without echoing stored values.

### Changed
- `ErrorDetail.path?: string` is now optional in `arrusted/errors` so structured error details without a field path match the runtime shape (previously typed as required `path: string`).
- Creating new local `pg_dump` restore points (and running Neon `NEON_UNDO_MODE=pg_dump` undo) now requires PostgreSQL client tools (`psql`, `pg_dump`, `pg_restore`) matching the server's major version, auto-resolved from `PATH` or standard versioned install directories. Existing `0.3.0` archives created by newer `pg_dump` majors remain restorable as long as a compatible newer `pg_restore`/`psql` major is installed.

## [0.3.0] - 2026-12-23

### Breaking changes and upgrades
- Import document, PDF, merge-template and rich-text components and types from `arrusted/ui/documents`. All 57 document exports previously available through `arrusted/ui` moved there. For registry rendering, call `registerDocumentCompositions(compositionRegistry)`.
- Rebuild generated clients and review grants, existing-record import versions, retired gateway and query APIs, and database prerequisites before migrating. Follow the [0.2.1 upgrade guide](packages/arrusted/arrusted/README.md#upgrading-to-03).

### Added
- Explore published records, follow relationships and inspect changes at an effective date.
- Stage new records, edits and deletions with a connected agent. Inspect saved drafts and grant separate permissions to submit, revise, approve or publish.
- Correct selected draft fields, resolve conflicts and compare revisions. Review identifies agent contributions and distinguishes direct publication from approval.
- Correct repeated import issues together and explicitly submit ready rows while retaining the remaining rows in the open importer.
- Standalone `arrusted create` scaffolding flow and agent-neutral `.agents/skills` (for Claude Code, Codex, and Cursor).
- Neon API branch-snapshot undo support without requiring local `libpq`.
- Org-chart DAG flowchart layout mode with multi-parent support.
- `nextAppConfig` `trustedPublicOrigin` validation unit tests and OSS repository files (`CONTRIBUTING.md`, `CHANGELOG.md`, GitHub issue templates).

### Changed
- Documented the install command, supported platforms, first approver sign-in, the upgrade steps from 0.2.1 and the limits on seeds, advisory rules, timeouts and payloads.
- Aligned the setup guides, starter roles and connected-agent permissions with current behavior. Added guidance for one-off amounts with a separate currency and for creating a parent with its dependent records in one change.
- Unified `createSingleOrganizationAuth` (`arrusted/auth/agent`) with `createAppAuth` (`arrusted/auth`): closed sign-ups by default (`allowSignUp = false`), `sendResetPassword` / `onPasswordReset` hooks, bounded token TTL validation, and `on conflict do nothing` member insertion.
- Scoped `canvasFrameOrigins` in Better Auth `trustedOrigins` strictly to `CANVAS_AUTH_ENDPOINTS` so third-party MCP frame origins cannot be used as password-reset redirect targets.
- Retired the legacy Rust PostgreSQL storage engine (`packages/kernel/src/db.rs`, `facade.rs`, `postgres-engine` feature), making `packages/kernel` pure Rust and deduplicating CI PostgreSQL execution.
- Pruned legacy v1 PaaS auth, provisioning, integration-runtime, microfrontends, and unused workspace packages and dependencies.

## [0.2.1] - 2026-12-17

### Added
- Published `arrusted` npm package with `@arrusted/cli-*` platform binaries (`schema-compiler` + `cue`).
- Self-service password reset, CLI people management (`arrusted auth people`), and `AUTH_SCHEMA` multi-app schema isolation.
- CUE schema support for `mutable: false` (write-once fields), entity `many_relations`, and `relation_paths_equal` constraints.
- Canvas draft review, editable grid, history, and MCP work-session tooling.
