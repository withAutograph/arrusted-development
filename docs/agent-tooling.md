# Agent tooling

This is the contributor workflow for the Arrusted source repository.
For work in a consumer app, follow that app's scripts and the installed
[package guide](../packages/arrusted/arrusted/README.md). The repository's
[starter app](../app/README.md) has its own local setup.

## Local verification

Use the pinned tools through mise. Run `mise run` to discover available
tasks. See [task ownership](tooling-script-ownership.md) before adding one.
Start with the smallest test that reproduces the behavior.

| Change | Useful local proof |
| --- | --- |
| Auth and grants | `mise run test:auth` with local PostgreSQL tools available |
| Currency storage and conversion | `mise run test:currency-rates` |
| Agent session tools | `mise run test:work-session-tools` |
| Compiler or kernel semantics | The affected Rust tests and `mise run schema:test-parity` with the test database configured |
| Public package or build configuration | Run `bun run build` in `packages/arrusted/arrusted`. For exports, import from an unpacked tarball outside the workspace and check the declarations. |

Use disposable fixtures. Confirm that database tests actually ran when
their setup is optional. Use test-owned schemas and credentials. Keep app
secrets, owner connections and provider tokens out of logs and fixtures.
A static review or hook alone cannot demonstrate runtime behavior.

## Hosted verification

- [Check](../.github/workflows/check.yml) handles PR open, sync, reopen and
  ready-for-review events. Draft PRs skip the reusable CI job. Marking the
  PR ready starts validation. A skipped draft check proves nothing about
  the build.
- [Continuous Integration](../.github/workflows/ci.yml) runs for pushes to
  main, reusable workflow calls and manual dispatch. It covers repository
  quality, packages, fixtures, PostgreSQL, developer setup, security, kernel
  and parity. React Doctor and formatting reports are advisory.
  Inspect the aggregate Check and the logs for failed or missing jobs.
- [Release](../.github/workflows/release-arrusted.yml) is separately
  dispatched. By default it builds and verifies packages without publishing.
  Publication and registry tag changes require explicit authorization.
  Verify the published artifacts separately if publication is requested.

The repository workflows do not deploy consumer apps. A passing PR, a
published package and an authenticated flow on a deployed app each need
their own evidence. Preserve separation of migration and runtime credentials,
app scope and human approvals when testing a deployment.
