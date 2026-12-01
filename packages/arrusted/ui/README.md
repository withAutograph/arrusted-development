# `@arrusted/ui`

Design-system primitives, temporal record hooks, and tiered `EditableRowVersionGrid` (`analytics="basic" | "advanced"`) for Arrusted applications.

## Grid Analytics Tiers

`EditableRowVersionGrid` requires an explicit `analytics` prop (`"basic"` or `"advanced"`):

- **`analytics="basic"` (AG Grid Community, MIT):** Call `bootstrapBasicGrid()` from `@arrusted/ui` (or `@arrusted/ui/grid-basic`). No license key or `ag-grid-enterprise` peer package is required.
- **`analytics="advanced"` (AG Grid Enterprise):** Install the exact matching peer dependency version and call `bootstrapAdvancedGrid()` from `@arrusted/ui/grid-advanced`:
  ```bash
  bun add ag-grid-enterprise@33.3.0
  ```
  Production builds (`NODE_ENV=production`) require a license key via `NEXT_PUBLIC_AG_GRID_LICENSE_KEY` or `bootstrapAdvancedGrid({ licenseKey })` and fail closed if neither is supplied.

## Theming & Public CSS Tokens

`@arrusted/ui/styles.css` is a Tailwind v4 stylesheet fragment. Import it inside your CSS entrypoint after `@import "tailwindcss";`, then load your theme overrides after it:

```css
@import "tailwindcss";
@import "@arrusted/ui/styles.css";
@import "./theme.css";
```

See the [`@arrusted/ui` Public Theme Token Contract](https://github.com/withAutograph/arrusted-development/blob/main/docs/ui-theme-tokens.md) for the full list of public tokens and the stability guarantee (renaming or removing a documented public token is a breaking change).
