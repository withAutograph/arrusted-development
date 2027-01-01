# Changelog

All notable changes to `arrusted` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.5] — 2027-01-01

### Upgrading from 0.4.4
- [Check saved view readers and refresh the app guides](packages/arrusted/arrusted/README.md#upgrading-from-044-to-045). No database migration is required.

### Added
- Preview and edit suggested filters before applying them. Choose Match all or Match any and save the choice with a table view.
- Turn a text request into one or more editable forms using your app's model. Save separately after checking the suggestions.
- Resolve related record labels in batches at the selected date using the signed-in person's permissions.

## [0.4.4] — 2026-12-31

### Upgrading from 0.4.3
- [Compile and migrate on a database copy](packages/arrusted/arrusted/README.md#upgrading-from-043-to-044) to install the history fix. Refresh your app's bundled guides with `bunx arrusted skills refresh`.

### Added
- Link table rows to charts on hover and focus, calculate subtotals and sort groups by them.
- Validate suggested filters and prefill editable forms. The bundled guides show how to ask an agent about a calculated cell using a record discussion.

### Fixed
- Read permitted history across deletion and restoration under ownership and membership grants.
- Show tooltips outside scrolling tables and let Escape dismiss the tooltip first.
- Parse pasted boolean values consistently in custom grids. Agent tools report staged creations and deletions and explain history limits.

## [0.4.3] — 2026-12-30

### Upgrading from 0.4.2
- Run `bunx arrusted skills refresh` for examples of membership grants, identifying fields and form validation.
- [Check required fields](packages/arrusted/arrusted/README.md#upgrading-from-042-to-043) in existing forms. The browser now enforces native constraints before submit.

### Added
- Distinguish records with the same title using ordered `identifying_fields` and permitted values at the selected date. Search by readable text identifiers in Canvas relationship pickers.
- Step between reporting periods in `AsOfDatePill` and keep shared controls in a responsive `AppWorkspace` header.
- Group `DataTable` rows under collapsible headings with subtotals. Use AG Grid Enterprise for nested groups and pivots.
- Choose local search fields, omit selection and compare decimal strings exactly in `OperationalDataTable`. Submit forms from a sheet footer.

## [0.4.2] — 2026-12-29

### Upgrading from 0.4.1
- Apps using Grid or Charts now supply compatible peer dependencies. [Pin them before upgrading](packages/arrusted/arrusted/README.md#upgrading-from-041-to-042), then compile and migrate on a database copy.

### Added
- Use one published membership list to authorize parent records and related records with separate `member_of` grants. Set `field: "$id"` on the parent grant. Revocation applies to subsequent operations, including historical reads and retries.
- Explain a stored value with `fieldHistory` and let connected agents request up to 100 permitted changes with `recent_activity`.
- Host-managed grids expose active validation, per-cell Revert, editable styling and the original version for conditional saves. Opt into single-column paste to validate the whole column before staging. Read-only grouped grids support `pivotBy`.
- Read a failed constraint's ID and affected fields through `KernelFailure.constraintViolation` and `toFormError`.
- Refresh bundled coding-agent guides with `arrusted skills refresh`. The guides direct agents to existing components before writing UI.

## [0.4.1] — 2026-12-29

### Upgrading from 0.4.0
- Recompile and migrate on a database copy first to install the updated activity filter. Review the [upgrade notes](packages/arrusted/arrusted/README.md#upgrading-from-040-to-041) for existing starter files, custom grids and forms.

### Added
- Set `APP_TIME_ZONE` to share one calendar day across starter views, Canvas, connected agents and background imports. Existing dates stay unchanged.
- Filter `drafts.recentActivity` by `sourceRef` before applying the result limit so newer, unrelated activity cannot hide a run's changes.
- Custom grids can detect incomplete results with `useRecordReads().truncated`.

### Fixed
- Changing the table, date or client hides the previous grid's rows while the new view loads. The records route returns HTTP 400 for invalid calendar dates.
- Named checkboxes submit their configured values and named relation pickers submit selected keys as JSON. Both `cells` and `renderCell` now use the table's `nullLabel` for missing or empty values.

### Documentation
- Clarified how to retry an agent write, correct evidence in a draft and identify field changes in record history.

## [0.4.0] - 2026-12-28

### Breaking changes and upgrades from 0.3.0
- Recompile and migrate on a copy first. Existing models remain dated. Review the [upgrade notes](packages/arrusted/arrusted/README.md#upgrading-from-030-to-040) for form events, table selection and optional error paths. The unpublished 0.3.1 changes are included here.

### Added
- Reference models can opt into a fixed first date of 1900-01-01. Edits and deletions retain their own effective dates, so a rename leaves past reports intact.
- Per-row effective dates in import preview and submission. Matching and related labels use the date on each row.
- Typed draft diffs can request proposed fields, agent involvement and Create or Update labels.
- Custom pages can use typed table rows, server-rendered cells, subtotal exclusions, row styling, selectable rows, linked tab panels, inline explanations, flat Markdown and router-aware workspace navigation.
- Single-team apps can acknowledge intentionally using no authorization policy during compilation.
- `listAll()` on the generated data client for reading up to 10,000 rows in one active `requestTransaction` or repeatable-read snapshot without silent truncation.
- `field: null` shorthand on `update` / `writes.update` for clearing optional non-`json` fields (`json` fields retain literal JSON `null` distinct from explicit `clear`).
- `toFormError(error, { fields })` and draft conflict extraction helpers for browser-safe validation, uniqueness, constraint, version, and authorization errors.
- `op: "in"` filtering on scalar `relation` fields (1–100 lowercase record UUIDs) and internal `is_unique` `number` `matchBy` batching in 50-key `op: "in"` reads and 100-row `$version` pages with exact `eq` fallback for exotic numeric spellings.
- `value?: boolean` support on `isNull` filters (`false` matches non-null rows).
- First-install single-role `APP_KERNEL_ROLE` inference during `arrusted migrate` (preserving the Better Auth trigger's installed default on existing databases; app-managed installs must keep setting `APP_KERNEL_ROLE`), multi-role mismatch warning during `arrusted compile`, and automatic PostgreSQL client major-version resolution (`pg_dump`, `pg_restore`, `psql`) for keg-only Homebrew and standard versioned install paths.
- Database-scoped `.local/credentials/` filenames so adding the same email across two databases never overwrites the first database's password file.
- `arrusted create` skips the initial commit gracefully (printing the follow-up commit command and exiting `0`) when git `user.name` / `user.email` is unset (without `--github`).
- Starter `tsconfig.json` now declares `"types": ["node", "bun"]` alongside `@types/bun` in `devDependencies`, and starter `next.config.ts` disables automatic Next.js 16.5 `AGENTS.md` mutation while adding a static pointer to `node_modules/next/dist/docs/`.
- Documentation and skill guides for reserved field IDs, `many_relations` + `lookup` multi-choice patterns, `known_aliases` semantics by model kind, exposing app domain saves as MCP tools, and checking writes against a throwaway database; `cue-patterns.md` examples now compile in CI.

### Fixed
- An identical retry of a generated client write by the same agent and actor can recover the original receipt across recorded runs on the same schema revision.
- Named form controls submit through native forms and FormModal. Header actions wrap to preserve the page title.
- Inlined `LANGUAGE plpgsql` `kernel_canonical_json` and added nanosecond `statSync` dev caching in `verifyCheckedRelease` to remove multi-model policy read latency spikes.
- Refused archived table/field public name or label reuse when compiling a migration against schema history without breaking already-live replacement IDs from `0.3.0`.
- Enforced the 768 KiB import preview byte limit both upfront and after `recordId`/`ifVersion` enrichment before `kernel_validate_change_set_dry_run`.
- Caught plain-decimal duplicate `number` `matchBy` values, mixed explicit-`recordId` + `matchBy` duplicate keys, and duplicate resolved `recordId`s across exotic numeric spellings during preview.
- Unified stale-schema read, work-session, and write errors, reported allowed ranges on `history` and query `limit`/`offset` errors, added `record a new agent run with a new runId` guidance to `agent_run_schema_mismatch`, and narrowed `kernel_apply_idempotency_mismatch` diagnostics to core structural categories without echoing stored values.

### Changed
- New apps surface published records and simpler navigation. Packaged guidance keeps routine edits and related writes together in the user's workflow.
- UI controls support `onValueChange`. A selectable table uses a stable row ID by default and leaves links and controls to handle their own clicks.
- `ErrorEnvelope["details"][number]` (`ErrorDetail`, with `ErrorEnvelope` exported from `arrusted`) now has optional `path?: string` so structured error details without a field path match the runtime shape (previously typed as required `path: string`).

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
