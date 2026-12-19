# Arrusted contributor guide

This repository builds the public `arrusted` package and a standalone
[starter app](app/README.md). Consumer apps own their CUE, routes, UI and
agent instructions. Keep business-specific rules in the app. Preserve
effective dates, scoped access, draft review, audit history and safe retries
across the human and agent paths that share a record.

## Where to work

- Read the [documentation map](docs/README.md), [principles](docs/principles.md)
  and [contracts](docs/contracts.md). Update code and contracts together.
  Check the [roadmap](docs/roadmap.md) for package disposition and the
  [compatibility contract](docs/public-compatibility.md) for upgrade obligations.
- Follow the public package from [its export map](packages/arrusted/arrusted/package.json)
  to the owning source. An export can have external consumers even when the
  starter never imports it. Use the [package README](packages/arrusted/arrusted/README.md)
  for installation, supported entry points and upgrade notes.
- Check retained workspace packages such as `packages/currency-rates` and
  `packages/engines/*` separately. External apps or templates can use them
  directly even when no workspace imports them and `arrusted` does not
  re-export them. Check their disposition before removing code.
- Put repository operations in `.config/mise/tasks/` with substantial
  implementation in `.config/mise/scripts/repository/`. Keep starter tasks
  in `app/.config/mise/config.toml` and invoke them as `mise //app:<task>`.
  Do not add root scripts or app aliases. Follow
  [tooling ownership](docs/tooling-script-ownership.md) and run
  `mise run check:tooling-layout` when changing the task layout.
- Keep changes task-scoped. Commit completed changes with `HK=true` so
  repository hooks validate the staged tree.

## Product and package boundaries

- Prefer the cheapest product cut that still makes the fact visible. Show
  run facts (date, scope) where they are used. A fact the user works in,
  such as a canvas session's as-of date, may stay editable when changing it
  re-reads every view and leaves the work it affects for review at Save,
  never rewriting it silently. Otherwise set the fact at the start of the
  run and show it read-only.
- **Public `arrusted` package & OSS library invariants:**
  - `packages/arrusted/arrusted` must work in external Next.js apps both *with*
    and *without* Tailwind (`arrusted/ui/styles.css` layered cleanly; opt-in
    `arrusted/ui/base.css` for non-Tailwind apps) and must never leak
    `@autograph/*` workspace types in packed `.d.ts` files.
  - Pre-`1.0` hard cuts on persisted state, compiled SQL, or public exports must
    either fail loudly on upgrade or be explicitly documented in the package
    `README.md` upgrade section — never silently orphan data or break imports.
- Read [`docs/agent-tooling.md`](docs/agent-tooling.md) only when its tooling
  applies.
- Prefer maintained official packages and repository-owned components. Keep
  project-specific agent guidance in this repository and load detailed workflows
  only when the task needs them.

## Iteration and CI

Reproduce concrete failures locally when feasible through real serialization or
command paths and controlled test-owned fixtures. Make the smallest functional
repair with focused regressions before another hosted cycle. Follow
[local repair and hosted validation](docs/contracts.md#local-repair-and-hosted-validation):
reuse valid unchanged evidence, run integrated local validation once ready, and
reserve hosted checks for provider bindings, native deployment and authenticated
behavior. Preserve credential, tenant-isolation, approval and cancellation
boundaries.

`hk` hooks and read-only `fr mrr` reviews are static-only — they do not run
package builds or integration tests. Before marking a PR ready, run the
affected local tests (and `bun run build` in `packages/arrusted/arrusted` when
touching packaged code or configs); after marking a PR ready, watch `gh pr
checks` / `fr gate bots` until CI finishes and fix any failures before handing
the PR back to the developer.

Keep CI focused on observable functionality, actual command failures, and
credential, tenant-isolation and approval boundaries. React Doctor findings,
style preferences and design scores are advisory: retain their reports without
making them merge or delivery gates. Do not introduce speculative source, path,
layout, cache, receipt or version gates for normal app changes. Preserve actual
approval and credential bindings, and test behavior instead of exact
implementation details or incidental output.

Platform tests own their controlled schema, compiled release and application
fixtures. Do not copy mutable generated apps into platform fixtures or treat
an app's current roles, schema, workflow or release version as platform rules.
Compile minimal test-owned inputs for the platform behavior under test and
retain credential, tenant-isolation, approval and recovery assertions.
App-owned tests may assert that app's accepted product behavior; normal app
changes do not create a platform admission requirement.

## Project skill ownership

Use the official Vercel package described in
[`.config/codex-marketplace/README.md`](.config/codex-marketplace/README.md) for
React, Next.js, shadcn and Vercel-specific work. Keep platform packages
project-scoped. Use mise checks for validation. Use Vercel verification only
when the task requires a deployed provider flow.
