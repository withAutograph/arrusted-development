# Changelog

All notable changes to `arrusted` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] — Prepared for verification, unpublished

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
