# Arrusted 0.4 public compatibility contract

Use this guide to decide what an app can depend on and what to check when
upgrading. It describes the compatibility boundary for 0.4. For availability
in a particular build, check the installed package's export map, declarations
and CLI, the app's compiled schema and the tools advertised by its server.
A roadmap entry alone makes no API available.

## What belongs to the app

`arrusted create` writes a starting point. You own your CUE, catalog, routes,
components, configuration, lockfile, skills and agent instructions. Review
starter changes like any other source change. Updating a dependency does
not update those copies. Avoid scaffolding over an existing app.

Keep `schema/app.cue` and any catalog under version control. Regenerate
`.generated/release/` with the app's installed `arrusted compile`. Keep the
generated types, runtime artifacts and installed SQL together. Hand edits to
generated files can disappear on the next compile. A change to compiler
output layout or SQL text need not change app behavior.

## What callers can depend on

| Surface | Use in an app | Check on upgrade |
| --- | --- | --- |
| Package imports | Import documented entry points from `arrusted`. For example, use `arrusted/data` for typed operations, `arrusted/server` for server setup and `arrusted/ui/styles.css` for styling. Keep server code and credentials out of the browser. | Check the [package guide](../packages/arrusted/arrusted/README.md) and [export map](../packages/arrusted/arrusted/package.json). Typecheck and build against the packed distribution with the peers your app uses. See the [theme contract](ui-theme-tokens.md) for CSS overrides. |
| Schema | Use the [documented CUE vocabulary](schema-compiler.md). Keep app, model, field, relation and option IDs stable when changing labels. | Compile the actual app. Treat a changed ID as a data migration until the upgrade path establishes continuity. Review retirement separately from renaming. |
| Generated operations | Depend on the [generated client](generated-data-operations.md) for the compiled schema, including its inputs, projections, result types and documented error codes for each operation. An operation's presence does not authorize a caller. | Regenerate and typecheck. Exercise reads and writes with real app roles, including a denied action. Use the typed codes where provided. CLI, tool and runtime errors do not yet share one format. Message wording and diagnostic formatting can change. |
| Records and history | Preserve tenant boundaries, record links, effective dates, pending drafts, published history and receipt identity through supported migrations. | Rehearse on a copy with existing data. Compare a historical and a current view, pending work, links and a previously applied receipt. Verify that denied data stays hidden. |
| Agent tools | Discover the connected server's tool names and input schemas. Depend on documented argument and structured result meanings, including session identity and revision. Hosts can enable different tools. | Reconnect and enumerate tools. Check a permitted edit, retry, human handoff and subsequent read. Use returned IDs, never display labels or chat text, to resume work. |

A coding agent editing app source, a session agent staging work and an app
service authorized to publish have different permissions. For example,
opening a Canvas or asking a person to Save does not prove a change was
published. Follow the returned work or change-set identity and check its
status. See [drafts and agent runs](guides/drafts-and-agent-runs.md) and
[import ownership](import-principles.md).

## What can change internally

Workspace paths, private `@autograph/*` imports, deep imports under `dist/`,
compiler internals, SQL object names, raw tables, fixture roles and starter
page layouts are implementation details. An internal SQL rename can still
require an upgrade for existing databases. Keep app queries on supported
interfaces. Do not infer an additional public API from a test fixture,
a transitive dependency or an implementation export.

An explicitly experimental feature can change while it is being evaluated.
Keep its use isolated and check the version's notes before adoption.
Pre-1.0 breaking changes to public imports, persisted state or compiled SQL
must be called out in the package upgrade notes or stop the upgrade with an
actionable error. Never silently discard or reinterpret existing records.

## Moving from 0.3

Follow the [0.4 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-from-030-to-040).
Rehearse on a database copy and check custom form callbacks, table row
selection and error details that may omit a field path.

## Moving from 0.2

1. Read the [0.3 upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-to-03)
   before changing dependencies. Replace arbitrary SQL workbench calls with
   typed reads. Move protected Gateway integrations to app-owned authentication.
   Finish any legacy lookup storage conversion on 0.2.x first.
2. Pin the candidate in a local branch. Compile and build the app, including
   any app-owned routes and agent tools. Inspect the migration and rehearse
   against a disposable copy. Resolve dependencies on retired SQL objects
   explicitly. Do not use cascading drops to force the installation.
3. Verify a usable recovery copy and plan the cutover before applying the
   migration with the owner connection. Keep that connection out of the app.
   Run the checks above using runtime credentials after migration.
4. If verification fails, stop further writes and assess changes since the
   recovery point. Reverting a business change and restoring a database are
   different operations. A database restore can discard intervening work.
   Prefer a forward migration to keep that work. If you choose a snapshot
   restore, drain writers, verify a recoverable current copy and matching
   code, and pass `--accept-data-loss`. Verify reads before resuming writes.
