# Contributing to arrusted

Thanks for your interest in contributing to **arrusted**!

## Development setup

[mise](https://mise.jdx.dev) pins the repository's Bun, Node, Rust, CUE, and PostgreSQL tooling:

```sh
mise trust
mise install
mise exec -- bun install --frozen-lockfile
mise exec -- hk install --mise
```

For local PostgreSQL development and testing, PostgreSQL 16+ (17 recommended) is required.

## Repository layout

- `app/` — starter Next.js 16 app used to verify end-to-end flows
- `packages/arrusted/arrusted` — published `arrusted` npm package & CLI
- `packages/kernel` — pure-Rust schema/wire contracts and validation
- `packages/schema-compiler` — CUE-to-PostgreSQL compiler and generated SQL runtime
- `packages/auth` — Better Auth integration (single-org email/password, OAuth 2.1 agent grants, Canvas device auth)
- `packages/canvas`, `packages/canvas-host`, `packages/work-session-tools` — editable grids, draft review, history, and MCP work-session tools
- `docs/` — implementation contracts ([`docs/principles.md`](docs/principles.md), [`docs/contracts.md`](docs/contracts.md), [`docs/README.md`](docs/README.md))

## Running checks and tests

```sh
# Workspace checks and tests
mise run check
mise run test

# Rust kernel & compiler (pure Rust, no database required)
mise run kernel:check
mise exec -- cargo test --workspace

# Live PostgreSQL generated-SQL runtime suite
KERNEL_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres mise run schema:test-parity
```

## Making changes

1. Keep changes task-scoped and update relevant contracts in `docs/` alongside code changes.
2. Commit with `HK=true` so repository hooks validate formatting, linting, types, and boundary rules on staged files:
   ```sh
   HK=true git commit -m "fix(scope): short description"
   ```
3. Open a pull request against `main` with a brief summary and the verification commands you ran.

## Security

Please do not open public issues for security vulnerabilities. Follow the reporting instructions in [SECURITY.md](SECURITY.md).
