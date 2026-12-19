# `arrusted/ui` Public Theme Token Contract

This document defines the public CSS custom property contract shipped by `arrusted/ui/styles.css` (a precompiled, CSS-layered standalone stylesheet built from `packages/design-systems/core/tokens/theme.css`, `packages/auth/styles.css`, `packages/modules/editable-grid/*.css`, and `packages/modules/org-chart/*.css`).

## Stability Guarantee

- **Public tokens:** Every CSS custom property listed in this reference is part of the public `arrusted/ui` theming contract. **Renaming or removing a listed public token is a breaking change** and will not happen without a breaking release and migration note. `arrusted/ui/styles.css` is precompiled with Tailwind v4 `@theme static` inside `@layer theme`, so every listed public token is emitted unconditionally in `:root` with its default value while remaining overridable by consumer styles.
- **Additive changes:** New public tokens may be added in minor/alpha releases with sensible defaults.
- **Private / unlisted tokens:** Any CSS custom property not listed here (including internal AG Grid `--ag-*` bridge mappings or component-local helper properties) is private and may change between releases without notice.

## Applying a Custom Theme

`arrusted/ui/styles.css` is precompiled standalone CSS using standard CSS cascade layers (`@layer theme, base, components, utilities;`) with no Preflight reset:

- **In Tailwind CSS v4 apps:** Import `arrusted/ui/styles.css` **before** `@import "tailwindcss";` (and before your theme override stylesheet) so your app's Tailwind `@theme` tokens and utilities win cleanly:

```css
/* app/globals.css (Tailwind CSS v4) */
@import "arrusted/ui/styles.css";
@import "tailwindcss";
@import "./theme.css";
```

- **In non-Tailwind apps:** Import the opt-in Preflight reset `arrusted/ui/base.css` before `arrusted/ui/styles.css`:

```css
/* app/globals.css (without Tailwind CSS) */
@import "arrusted/ui/base.css";
@import "arrusted/ui/styles.css";
@import "./theme.css";
```

```css
/* app/theme.css */
:root {
  --color-action-primary: #1d4ed8;
  --color-action-primary-hover: #1e40af;
  --color-action-primary-ink: #1e3a8a;
  --color-bg-page: #ffffff;
  --font-ui: "Brand Sans", ui-sans-serif, system-ui, sans-serif;
  --radius-control: 6px;
}
```

### Built-in Theme Presets

Theme presets live in `@layer theme`, so import a preset **after** `arrusted/ui/styles.css` and **before** any app `@theme` or `:root` overrides — your app's tokens always win cleanly:

```css
/* Warm porcelain surfaces, mineral petrol primary, signal vermilion marks */
@import "arrusted/ui/styles.css";
@import "arrusted/ui/themes/instrument.css";
@import "tailwindcss";
```

In non-Tailwind apps, import `arrusted/ui/themes/instrument.css` after `arrusted/ui/styles.css`.

### Dark Mode / Color Scheme Hook

`arrusted/ui/styles.css` ships an opt-in dark palette in `@layer theme` at uniform `(0, 1, 0)` specificity:
- Set `data-theme="dark"` or add the `.dark` class on `<html>` (or any CSS-styled subtree container; canvas charts resolve theme tokens from `<html>`) to force dark mode.
- Set `data-theme="system"` on `<html>` to follow `@media (prefers-color-scheme: dark)`.
- Omit `data-theme` (or set `data-theme="light"`) to stay in the default light theme.
- Auth UI variables (`packages/auth/styles.css`) alias directly onto canonical `--color-*` and `--radius-*` tokens from `theme.css`, so light, dark, and custom brand themes apply uniformly across app, canvas, and auth surfaces.
- Because consumer `@theme` overrides also live in `@layer theme` after `arrusted/ui/styles.css`, apps that override light surface/text tokens in `@theme` and also enable dark mode should pair them with `.dark, [data-theme="dark"]` overrides.

### Minimal Theme (~30 Semantic Tokens)

Most brand themes only need to override this compact semantic tier; component-level tokens derive from these by default:

- **Surfaces (5):** `--color-bg-page`, `--color-bg-surface`, `--color-bg-subtle`, `--color-bg-muted`, `--color-bg-selected`
- **Text (4):** `--color-text-primary`, `--color-text-secondary`, `--color-text-muted`, `--color-text-inverse`
- **Borders (2):** `--color-border-subtle`, `--color-border-strong`
- **Actions & links (5):** `--color-action-primary`, `--color-action-primary-hover`, `--color-action-primary-ink`, `--color-link`, `--color-link-hover`
- **Status (12):** `--color-status-{success,warning,danger,info}` plus their `-bg` and `-ink` variants
- **Typography & geometry (4):** `--font-ui`, `--font-ui-mono`, `--radius-control`, `--radius-panel`

### CI Token Guard

`.config/mise/scripts/repository/check-design-system-branding.ts` runs in `hk check` and CI, failing if any non-test component or composition file under `packages/design-systems/core/` introduces a raw hex/RGB/HSL/OKLCH color literal outside `tokens/` (unless explicitly annotated with `// token-guard-ignore:` for a runtime fallback).

### Custom & Self-Hosted Fonts

The default stacks expect **`Schibsted Grotesk`** (`--font-ui`) and **`IBM Plex Mono`** (`--font-ui-mono`). In Next.js apps (such as `app/app/layout.tsx`), load them with `next/font/google`, attach their `.variable` classes to `<html>`, and bind their CSS variables in `styles.css` with an inline fallback inside `var(...)`:

```tsx
// app/layout.tsx
import { IBM_Plex_Mono, Schibsted_Grotesk } from "next/font/google";
const schibstedGrotesk = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-schibsted-grotesk",
  display: "swap",
});
const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${schibstedGrotesk.variable} ${ibmPlexMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
```

```css
:root {
  --font-ui: var(--font-schibsted-grotesk, "Schibsted Grotesk"), ui-sans-serif, system-ui, sans-serif;
  --font-ui-mono: var(--font-ibm-plex-mono, "IBM Plex Mono"), ui-monospace, "SFMono-Regular", "Menlo", monospace;
}
```

Or define `@font-face` rules for any self-hosted font and point `--font-ui` / `--font-ui-mono` to your family.

---

## 1. Value / Palette Tokens

Base color values that semantic tokens reference by default (note: `--color-action-primary*`, `--color-bg-selected`, and `--color-status-info*` default to literal hex values rather than `var(--color-blue-*)` so Tailwind CSS v4's default `--color-blue-*` palette does not overwrite Arrusted's accent color). Overriding the remaining palette tokens at root scope (`:root` or `@theme`) updates every semantic token that points to them; if you override a palette token inside a nested subtree, redeclare any semantic aliases in that subtree as well.

| Token                       | Default   | Role                                      |
| --------------------------- | --------- | ----------------------------------------- |
| `--color-blue-500`          | `#2c4a6e` | Primary accent base (deep slate-blue)     |
| `--color-blue-600`          | `#223b59` | Primary accent hover                      |
| `--color-blue-700`          | `#1b2f47` | Primary accent dark ink                   |
| `--color-blue-50`           | `#eef3f8` | Primary accent soft tint                  |
| `--color-ink-900`           | `#18181b` | Primary ink / foreground                  |
| `--color-ink-700`           | `#52525b` | Secondary ink                             |
| `--color-ink-500`           | `#6b7280` | Muted ink                                 |
| `--color-ink-300`           | `#a1a1aa` | Disabled ink                              |
| `--color-canvas`            | `#f8f9fa` | Page canvas background                    |
| `--color-surface`           | `#ffffff` | Elevated surface background               |
| `--color-border`            | `#e5e7eb` | Subtle hairline border                    |
| `--color-ink-border-strong` | `#d1d5db` | Strong border                             |
| `--color-success`           | `#1f7a5a` | Success accent                            |
| `--color-success-bg`        | `#eaf6f0` | Success soft surface                      |
| `--color-success-ink`       | `#155840` | Success text ink                          |
| `--color-warning`           | `#b4690e` | Warning accent                            |
| `--color-warning-bg`        | `#fef4e6` | Warning soft surface                      |
| `--color-warning-ink`       | `#854d0e` | Warning text ink                          |
| `--color-danger`            | `#c43d2b` | Danger / error accent                     |
| `--color-danger-bg`         | `#fdeceb` | Danger soft surface                       |
| `--color-danger-ink`        | `#992a1c` | Danger text ink                           |
| `--color-signal`            | `#d9532f` | Urgent attention / live impact-delta mark |
| `--color-chart-yellow`      | `#d19428` | Chart series palette (yellow)             |
| `--color-chart-green`       | `#1f7a5a` | Chart series palette (green)              |
| `--color-chart-blue`        | `#2c4a6e` | Chart series palette (slate-blue)         |
| `--color-chart-coral`       | `#d9532f` | Chart series palette (signal vermilion)   |

---

## 2. Semantic Color Tokens

Components reference these tokens directly. Prefer overriding semantic tokens when re-theming surfaces, text, actions, borders, and statuses.

| Token                            | Default                          | Role                                                             |
| -------------------------------- | -------------------------------- | ---------------------------------------------------------------- |
| `--color-bg-page`                | `var(--color-canvas)`            | App / page background                                            |
| `--color-bg-surface`             | `var(--color-surface)`           | Card, panel, and input surface                                   |
| `--color-bg-subtle`              | `#f4f5f7`                        | Subtle secondary / recessed instrument surface                   |
| `--color-bg-selected`            | `#eef3f8`                        | Selected row / option fill                                       |
| `--color-bg-hover`               | `rgba(24, 24, 27, 0.04)`         | Interactive hover tint                                           |
| `--color-bg-muted`               | `#eceef2`                        | Muted control fill                                               |
| `--color-bg-accent-soft`         | `var(--color-bg-selected)`       | Soft accent highlight                                            |
| `--color-bg-pill-subtle`         | `rgba(24, 24, 27, 0.05)`         | Subtle pill / badge fill                                         |
| `--color-bg-skeleton`            | `rgba(24, 24, 27, 0.08)`         | Skeleton placeholder fill                                        |
| `--color-bg-toggle-off`          | `rgba(24, 24, 27, 0.16)`         | Off-state toggle track                                           |
| `--color-bg-overlay`             | `rgba(24, 24, 27, 0.22)`         | Modal / sheet backdrop                                           |
| `--color-bg-canvas-grid`         | `color-mix(in srgb, var(--color-bg-subtle) 96%, transparent)` | Canvas workspace background                                      |
| `--color-canvas-grid-dot`        | `rgba(156, 163, 175, 0.28)`      | Canvas background dot grid                                       |
| `--color-bg-translucent-surface` | `color-mix(in srgb, var(--color-bg-surface) 94%, transparent)` | Translucent floating surface                                     |
| `--color-text-primary`           | `var(--color-ink-900)`           | Primary body & heading text                                      |
| `--color-text-secondary`         | `var(--color-ink-700)`           | Secondary labels & subtitles                                     |
| `--color-text-muted`             | `var(--color-ink-500)`           | Muted metadata & captions                                        |
| `--color-text-disabled`          | `var(--color-ink-300)`           | Disabled control text                                            |
| `--color-text-inverse`           | `#ffffff`                        | Text on dark / accent fills                                      |
| `--color-action-primary`         | `#2c4a6e`                        | Primary button / focus accent                                    |
| `--color-action-primary-hover`   | `#223b59`                        | Primary button hover                                             |
| `--color-action-primary-ink`     | `#1b2f47`                        | Primary accent text on soft tint                                 |
| `--color-link`                   | `var(--color-action-primary)`    | Inline text link color                                           |
| `--color-link-hover`             | `var(--color-action-primary-hover)` | Inline text link hover color                                  |
| `--color-border-subtle`          | `var(--color-border)`            | Default divider / card border                                    |
| `--color-border-strong`          | `var(--color-ink-border-strong)` | Emphasized / input border                                        |
| `--color-status-success`         | `var(--color-success)`           | Success indicator                                                |
| `--color-status-success-bg`      | `var(--color-success-bg)`        | Success banner / badge fill                                      |
| `--color-status-success-ink`     | `var(--color-success-ink)`       | Success text                                                     |
| `--color-status-warning`         | `var(--color-warning)`           | Warning indicator                                                |
| `--color-status-warning-bg`      | `var(--color-warning-bg)`        | Warning banner / badge fill                                      |
| `--color-status-warning-ink`     | `var(--color-warning-ink)`       | Warning text                                                     |
| `--color-status-danger`          | `var(--color-danger)`            | Error / danger indicator                                         |
| `--color-status-danger-bg`       | `var(--color-danger-bg)`         | Error banner / invalid cell fill                                 |
| `--color-status-danger-ink`      | `var(--color-danger-ink)`        | Error text                                                       |
| `--color-status-info`            | `#475569`                        | Informational indicator                                          |
| `--color-status-info-bg`         | `#f1f5f9`                        | Informational banner / badge fill                                |
| `--color-status-info-ink`        | `#334155`                        | Informational text                                               |
| `--color-chart-1`                | `var(--color-chart-blue)`        | Chart series 1                                                   |
| `--color-chart-2`                | `var(--color-chart-green)`       | Chart series 2 (categorical / secondary series)                  |
| `--color-chart-3`                | `var(--color-chart-yellow)`      | Chart series 3                                                   |
| `--color-chart-4`                | `var(--color-chart-coral)`       | Chart series 4                                                   |
| `--color-chart-line`             | `#155840`                        | High-contrast overlaid line series (e.g. `CombinedBarLineChart`) |

---

## 3. Editable-Grid Surface Tokens

Tokens specific to `EditableRowVersionGrid` staging annotations and bulk-filter indicators.

| Token                                    | Default   | Role                                        |
| ---------------------------------------- | --------- | ------------------------------------------- |
| `--color-bg-edit-strip`                  | `var(--color-bg-selected)`       | Staged row-meta annotation strip background |
| `--color-bg-filter-indicator`            | `var(--color-status-warning-bg)` | Active bulk-filter banner background        |
| `--color-border-filter-indicator`        | `#e6c48a`                        | Active bulk-filter banner border            |
| `--color-border-filter-indicator-strong` | `#c99d4e`                        | Active bulk-filter banner strong border     |
| `--color-text-filter-indicator`          | `var(--color-status-warning-ink)` | Active bulk-filter banner text             |
| `--color-text-filter-indicator-strong`   | `#5c3409` | Active bulk-filter banner emphasized text   |

---

## 4. Typography Tokens

| Token                           | Default                                                               | Role                                                                                              |
| ------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `--font-ui`                     | `"Schibsted Grotesk", ui-sans-serif, system-ui, sans-serif`           | Primary UI font stack (non-colliding with Tailwind's default `--font-sans`)                       |
| `--font-ui-mono`                | `"IBM Plex Mono", ui-monospace, "SFMono-Regular", "Menlo", monospace` | Primary UI monospace / code / ID font stack (non-colliding with Tailwind's default `--font-mono`) |
| `--font-sans`                   | `var(--font-ui)`                                                      | Compatibility font token (Arrusted UI components read `--font-ui`)                                |
| `--font-mono`                   | `var(--font-ui-mono)`                                                 | Compatibility monospace token (Arrusted UI components read `--font-ui-mono`)                      |
| `--font-weight-normal`          | `400`                                                                 | Regular weight                                                                                    |
| `--font-weight-medium`          | `500`                                                                 | Medium weight                                                                                     |
| `--font-weight-semibold`        | `600`                                                                 | Semibold weight                                                                                   |
| `--text-micro`                  | `11px`                                                                | Micro labels                                                                                      |
| `--text-caption`                | `12px`                                                                | Captions & helper text                                                                            |
| `--text-control-xs`             | `12px`                                                                | Extra-small control text                                                                          |
| `--text-control-sm`             | `13px`                                                                | Small control text                                                                                |
| `--text-control-md`             | `14px`                                                                | Default control text                                                                              |
| `--text-control-lg`             | `15px`                                                                | Large control text                                                                                |
| `--text-body`                   | `14px`                                                                | Body copy                                                                                         |
| `--text-badge-xs`               | `10px`                                                                | Compact badge text                                                                                |
| `--text-record-detail-meta`     | `10px`                                                                | Record detail metadata                                                                            |
| `--text-record-detail-title`    | `24px`                                                                | Record detail heading                                                                             |
| `--text-title`                  | `16px`                                                                | Card / panel title                                                                                |
| `--text-section-title`          | `18px`                                                                | Section heading                                                                                   |
| `--text-page-title`             | `32px`                                                                | Page title                                                                                        |
| `--text-display-sm`             | `32px`                                                                | Compact display figure                                                                            |
| `--leading-micro`               | `16px`                                                                | Line height for `--text-micro`                                                                    |
| `--leading-caption`             | `20px`                                                                | Line height for `--text-caption`                                                                  |
| `--leading-body`                | `20px`                                                                | Line height for `--text-body`                                                                     |
| `--leading-badge-xs`            | `12px`                                                                | Line height for `--text-badge-xs`                                                                 |
| `--leading-record-detail-meta`  | `12px`                                                                | Line height for record detail metadata                                                            |
| `--leading-record-detail-title` | `36px`                                                                | Line height for record detail heading                                                             |
| `--leading-prose`               | `24px`                                                                | Line height for multi-line prose                                                                  |
| `--leading-title`               | `24px`                                                                | Line height for `--text-title`                                                                    |
| `--leading-section-title`       | `28px`                                                                | Line height for `--text-section-title`                                                            |
| `--leading-page-title`          | `48px`                                                                | Line height for `--text-page-title`                                                               |
| `--tracking-normal`             | `0`                                                                   | Default letter spacing                                                                            |
| `--tracking-label`              | `0.06em`                                                              | Uppercase label tracking                                                                          |
| `--tracking-micro`              | `0.08em`                                                              | Micro uppercase tracking                                                                          |
| `--tracking-ui-tight`           | `-0.02em`                                                             | Tight display / title tracking (non-colliding with Tailwind's default `--tracking-tight`)         |
| `--tracking-tight`              | `-0.02em`                                                             | Compatibility tight tracking token (Arrusted UI components read `--tracking-ui-tight`)            |
| `--label-letter-spacing`        | `var(--tracking-micro)`                                               | Letter spacing for `Typography` `micro` labels                                                    |
| `--label-text-transform`        | `uppercase`                                                           | Text transform for `Typography` `micro` labels (`uppercase`, `none`, etc.)                        |

---

## 5. Spacing, Radius, Elevation, Focus Ring & Z-Index Tokens

### Spacing

| Token               | Default          |
| ------------------- | ---------------- |
| `--space-px`        | `1px`            |
| `--space-0`         | `0`              |
| `--space-0-5`       | `2px`            |
| `--space-1`         | `4px`            |
| `--space-1-5`       | `6px`            |
| `--space-2`         | `8px`            |
| `--space-2-5`       | `10px`           |
| `--space-3`         | `12px`           |
| `--space-4`         | `16px`           |
| `--space-5`         | `20px`           |
| `--space-6`         | `24px`           |
| `--space-8`         | `32px`           |
| `--space-control-x` | `var(--space-3)` |
| `--space-control-y` | `var(--space-2)` |

### Border Radii

| Token                          | Default  | Role                                                                                  |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------- |
| `--radius-ui-xs`               | `4px`    | Tight controls & inline chips (non-colliding with Tailwind's default `--radius-xs`)   |
| `--radius-xs`                  | `4px`    | Compatibility extra-small radius token (Arrusted UI components read `--radius-ui-xs`) |
| `--radius-badge`               | `var(--radius-control)`           | Badges, status pills, and KPI pills                                                   |
| `--radius-tag`                 | `var(--radius-badge)`             | Tag chips (`Tag` component; defaults to `--radius-badge`)                             |
| `--radius-control`             | `6px`                             | Buttons, inputs, selects                                                              |
| `--radius-panel`               | `10px`                            | Popovers, menus                                                                       |
| `--radius-shell`               | `calc(var(--radius-panel) * 1.2)` | App shell containers                                                                  |
| `--radius-card`                | `var(--radius-panel)`             | Standard cards                                                                        |
| `--radius-banner`              | `calc(var(--radius-panel) * 1.2)` | Status & summary banners                                                              |
| `--radius-card-lg`             | `calc(var(--radius-panel) * 1.4)` | Large dashboard cards                                                                 |
| `--radius-record-detail-panel` | `calc(var(--radius-panel) * 1.2)` | Record detail drawer / panel                                                          |
| `--radius-pill`                | `9999px` | Circular dots, avatars, switches, and rounded pill chips                              |

### Shadows

| Token                     | Default                                                                     | Role                                  |
| ------------------------- | --------------------------------------------------------------------------- | ------------------------------------- |
| `--shadow-subtle`         | `0 1px 2px rgba(24, 24, 27, 0.05)`                                          | Hairline surface lift                 |
| `--shadow-control`        | `0 1px 2px rgba(27, 47, 71, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.14)` | Primary control emphasis              |
| `--shadow-control-raised` | `0 1px 2px rgba(24, 24, 27, 0.08)`                                          | Raised button / segmented control     |
| `--shadow-raised`         | `0 1px 2px rgba(24, 24, 27, 0.05), 0 8px 24px -12px rgba(24, 24, 27, 0.12)` | Floating popovers & elevated surfaces |
| `--shadow-card`           | `0 10px 30px rgba(41, 41, 41, 0.08)`                                        | Modals & elevated cards               |
| `--shadow-card-soft`      | `0 1px 12px 1px rgba(68, 102, 136, 0.04)`                                   | Soft dashboard card lift              |
| `--shadow-banner`         | `0 1px 6px rgba(68, 102, 136, 0.04)`                                        | Soft banner lift                      |

### Border Widths

| Token                     | Default | Role                                                                |
| ------------------------- | ------- | ------------------------------------------------------------------- |
| `--border-width-default`  | `1px`   | Default hairline border width (`Surface`, `Badge`, `StatusPill`)    |
| `--border-width-emphasis` | `2px`   | Emphasized active indicator width (`PageTabs` active tab underline) |

### Focus Ring & Z-Index

| Token                 | Default                                                          | Role                                                                          |
| --------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `--focus-ring-color`  | `color-mix(in srgb, var(--color-action-primary) 30%, transparent)` | Component focus ring color (`focusRing` utility)                              |
| `--focus-ring-width`  | `2px`                                                            | Focus ring width (`focusRing` utility and global `:focus-visible` fallback)   |
| `--focus-ring-offset` | `0px`                                                            | Component focus ring offset (`focusRing` utility)                             |
| `--ring-focus-width`  | `var(--focus-ring-width)`                                        | Compatibility alias for global `:focus-visible` outline width                 |
| `--ring-focus-offset` | `2px`                                                            | Global `:focus-visible` outline offset                                        |
| `--z-popover`         | `40`                                                             | Popovers, menus, pickers                                                      |
| `--z-overlay`         | `50`                                                             | Modals, drawers, sheets                                                       |

### Pill Style & Icon Overrides

- **Pill style switch:** `Badge` and `StatusPill` accept `variant="soft" | "outline"` (default `"soft"`). To flip all default soft pills to hairline outlines across an app or subtree without passing `variant="outline"` at every call site, set `data-pill-style="outline"` on `<html>` or any ancestor container.
- **Icon overrides (`IconProvider`):** Every semantic icon rendered by `arrusted/ui` components reads `IconProvider` context. Wrap your app (or a subtree) in `<IconProvider icons={{ Check: MyCheckIcon, Search: MySearchIcon }}>` to swap any subset of icons (e.g., Lucide, Phosphor, or custom SVGs); omitted icons fall back to any parent `IconProvider` or the bundled Heroicons defaults. `ICON_NAMES` lists all supported semantic icon keys.

### Motion

| Token                | Default                           | Role                                                                    |
| -------------------- | --------------------------------- | ----------------------------------------------------------------------- |
| `--duration-fast`    | `120ms`                           | Quick state & exit transitions                                          |
| `--duration-press`   | `120ms`                           | Button press & hover transitions                                        |
| `--duration-tooltip` | `150ms`                           | Tooltip enter/exit transition                                           |
| `--duration-popover` | `160ms`                           | Popover enter transition                                                |
| `--duration-medium`  | `200ms`                           | Modal enter & standard surface transitions                              |
| `--duration-sheet`   | `220ms`                           | Sheet slide-in transition                                               |
| `--ease-standard`    | `cubic-bezier(0.2, 0.8, 0.2, 1)`  | Legacy standard easing curve                                            |
| `--ease-out`         | `cubic-bezier(0.23, 1, 0.32, 1)`  | Decisive deceleration for enters, exits, popovers, and press feedback   |
| `--ease-in-out`      | `cubic-bezier(0.77, 0, 0.175, 1)` | Symmetric curve for on-screen morphs (e.g. sliding segmented indicator) |

---

## 6. Component Sizing & Layout Tokens

These component-level sizing and grid-track tokens are also stable across non-breaking releases:

- **Controls & inputs:** `--size-control-xs` (`24px`), `--size-control-sm` (`32px`), `--size-control-md` (`40px`), `--size-control-lg` (`48px`), `--size-input-xs` (`28px`), `--size-input-sm` (`32px`), `--size-input-md` (`40px`), `--size-input-lg` (`48px`), `--size-checkbox` (`16px`), `--size-status-dot` (`8px`), `--size-divider` (`1px`), `--size-timeline-dot` (`10px`).
- **Toggles & icons:** `--size-toggle-track-width` (`44px`), `--size-toggle-track-height` (`24px`), `--size-toggle-thumb` (`16px`), `--size-icon-xs` (`12px`), `--size-icon-sm` (`14px`), `--size-icon-md` (`16px`), `--size-icon-lg` (`20px`), `--size-icon-xl` (`24px`), `--size-avatar-md` (`40px`), `--size-avatar-lg` (`48px`).
- **Grid editors & row chrome:** `--size-editor-amount` (`110px`), `--size-editor-money-currency` (`120px`), `--size-editor-money-period` (`140px`), `--size-editor-bool-option-min` (`60px`), `--size-editor-value-select-min` (`192px`), `--size-editor-popover-sm` (`280px`), `--size-editor-popover-md` (`360px`), `--size-editor-popover-lg` (`520px`), `--size-editor-money-rate` (`420px`), `--size-editor-options-max-height` (`240px`), `--size-row-meta-height` (`28px`), `--size-row-meta-indent` (`48px`).
- **Layout containers & panels:** `--size-agent-panel-width` (`380px`), `--size-step-index` (`36px`), `--size-form-column-min` (`260px`), `--size-detail-label-column` (`140px`), `--size-record-detail-label-column` (`160px`), `--size-detail-value-column` (`160px`), `--size-chart-bar-height` (`12px`), `--size-chart-control-min-width` (`128px`), `--size-skeleton-line` (`12px`), `--size-skeleton-short` (`160px`), `--size-skeleton-long` (`256px`), `--size-org-chart-node` (`240px`), `--size-nav-side-width` (`256px`), `--size-popover-min-width` (`224px`), `--size-modal-sm` (`512px`), `--size-modal-md` (`768px`), `--size-modal-lg` (`1024px`), `--size-modal-max-height` (`90vh`), `--size-sheet-width` (`480px`), `--size-sheet-max-width` (`calc(100vw - 2 * var(--space-4))`), `--size-toast-width` (`360px`), `--size-toast-max-width` (`calc(100vw - 2 * var(--space-4))`), `--size-progress-ring` (`88px`), `--size-step-marker` (`32px`), `--size-date-cell` (`36px`), `--size-date-nav-button` (`32px`), `--size-date-action-slot` (`64px`), `--size-date-picker-popover` (`min(20rem, calc(100vw - 2rem), calc(100vh - 2rem))`), `--size-as-of-date-calendar` (`min(20rem, calc(100vw - 2rem), calc(100vh - 6rem))`).
- **Grid track templates:** `--layout-chart-row` (`140px 1fr 72px`), `--layout-filter-row` (`1fr 140px 1fr`), `--layout-date-picker-month` (`auto 1fr auto`).
