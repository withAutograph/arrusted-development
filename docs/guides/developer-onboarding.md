# Developer onboarding

## Building an app

Start with the [package guide](../../packages/arrusted/arrusted/README.md).
Keep your CUE schema, access rules and application code in your own project.
Use the [compatibility contract](../public-compatibility.md) when upgrading an
existing app. It explains which files to regenerate and what to verify against
the installed database.

## Contributing to Arrusted

From the root of a fresh checkout, review the [tool configuration](../../.config/mise/config.toml)
and install the pinned tools and dependencies with [mise](https://mise.jdx.dev/).

```sh
mise trust
mise install
mise exec -- bun install --frozen-lockfile
```

1. Follow the [contributor guide](../../AGENTS.md) for ownership and
   local checks. Use the [docs map](../README.md) to find the contract for
   the area you are changing.
2. To exercise a running app from source, follow the
   [standalone starter instructions](../../app/README.md). Use separate
   database logins for migration and runtime. Keep the owner connection out
   of the app process.
3. Choose checks from the [tooling guide](../agent-tooling.md). For a public
   API change, also verify a consumer against the packed package. The starter
   can resolve workspace sources that an external app cannot import.
