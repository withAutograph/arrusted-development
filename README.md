# arrusted

Build apps where people and agents maintain records together. Arrusted keeps
the history behind the current answer. You can see what changed, who proposed
it, who approved it and what was true on a particular date.

Describe the app to your coding agent. It edits a CUE schema and a Next.js app
on your machine. Arrusted compiles the schema into PostgreSQL tables and
operations for access control, private edits, review and publication.
You choose where to run the app. The deployment guide uses Vercel and Neon.

## Quick start

Version 0.3.0 is not on npm yet. Until it is published, use
[the source setup](#working-from-source).

You need [Bun](https://bun.sh), Node.js, Git and a PostgreSQL 16+ server with
`pg_dump` on your PATH. This repository is tested with Node.js 24. Prebuilt
compiler binaries cover Apple silicon Macs and x64 Linux.

After 0.3.0 is published, one command creates the app.

```sh
bunx arrusted@0.3.0 create inventory --brief "Track equipment and the sites that use it" --agent codex --deploy no
```

Open the `inventory` folder in your coding agent. Ask it to follow `BRIEF.md`
and `AGENTS.md`. The generated README covers the database, the migration and
signing in as your first approver. Use `--agent claude` or `--agent cursor` for
a different coding agent.

### Working from source

The current npm release is 0.2.1. To try the new features
from this checkout, use the repository starter. You need
[mise](https://mise.jdx.dev), which pins Bun, Node, Rust and the other tools,
and a local PostgreSQL 16+ server with `pg_dump` on your PATH.

```sh
mise trust
mise install
mise exec -- bun install --frozen-lockfile
```

1. Follow the [starter guide](app/README.md) to set up its database, sign in and
   add a sample Note.
2. Open the repo in your coding agent and describe what your business needs to
   track. Ask it to follow
   [`design-app`](.agents/skills/design-app/SKILL.md). You review a clickable
   prototype before it becomes real tables.
3. Use [`add-section`](.agents/skills/add-section/SKILL.md) for later tables,
   fields and pages, and [`deploy`](.agents/skills/deploy/SKILL.md) when you
   are ready to go live.

Claude Code finds the same skills at `.claude/skills`. Run checks and tests
with `mise run check` and `mise run test`.

## Who can do what

- **Your coding agent** edits the app's source on your machine.
- **People** sign in to the app. A scaffolded app starts with Viewer, Drafter
  and Approver roles. Drafters submit changes for review. Approvers can also
  publish directly and decide drafts.
- **Connected agents** use the running app over MCP on behalf of a signed-in
  person. By default they read and stage private changes, and a person saves
  the work for an approver. Submitting, revising, approving and publishing are separate
  permissions the person can grant. See
  [agent permissions](app/README.md#connect-an-agent).

## What's inside

- `app/`: the starter Next.js app your agent builds on.
- `packages/schema-compiler`, `packages/kernel`: the CUE-to-Postgres compiler,
  and the Rust/Postgres kernel that enforces every write.
- `packages/auth`: Better Auth integration (email/password, plus OAuth for agents).
- `packages/canvas`, `packages/canvas-host`: grids, draft review and history.
- `packages/generated-app-runtime`, `packages/work-session-tools`: the runtime,
  MCP/work-session tools, and CSV/integration import core.

Architecture and rules:
- [AGENTS.md](AGENTS.md)
- [principles](docs/principles.md)
- [contracts](docs/contracts.md)
- [documentation map](docs/README.md)

## License

[MIT](LICENSE). The default grid and charts use the MIT Community editions of
AG Grid and AG Charts. The optional Enterprise features need a commercial
license from AG Grid.
