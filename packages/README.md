# Frontend Packages

This folder follows `docs/frontend-architecture.md`.

- `design-systems/` contains tokens, components, compositions, and stories.
  It has no substrate or domain knowledge.
- `contracts/` contains shared TypeScript data and client contracts such as
  `ErrorEnvelope`, `KernelClient`, and `TenantScope`. It has no runtime state,
  rendering, fetching implementation, app-owned shell behavior, or domain semantics.
- `kernel-client/` contains the optional fetch-backed `KernelClient`
  implementation and wire-error normalization. Apps may use it or provide their
  own transport.
- `auth/` contains shared Better Auth configuration, Better Auth UI
  provider/query helpers, client helpers, and fail-closed session/tenant guards.
  Apps and future route handlers consume it at their boundaries; it must not
  import apps, modules, kernel-client, or domain code. Better Auth organization
  ids map directly to kernel `customer_id` values.
- `engines/` contains pure reusable non-UI logic. Engines may know generic
  row-version shapes, but they do not fetch, render, or own workflow state.
- `modules/` contains job-shaped reusable workflow surfaces. Modules own
  substrate workflow plumbing and may render design-system compositions.

The consumable tracks are contracts, auth, kernel-client, UI, and engines. Apps
may use them. Modules may use contracts type-only and UI. Modules receive
clients through props instead of importing `kernel-client`. Lower layers do not
import upward.

There is intentionally no runtime manifest system, no mode registry, and no
first-class extension layer.

Dependency direction is one-way by layer. UI flows from tokens to components to
compositions; engines are a sibling pure-logic track; modules and apps may
consume both. Runtime packages and apps must not import design-system stories.
