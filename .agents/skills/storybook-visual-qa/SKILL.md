---
name: storybook-visual-qa
description: Run a visual QA sweep over Arrusted's Storybook stories using the existing `mise --cd .storybook screenshots` runner, inspect captured desktop and narrow screenshots for spacing, contrast, overflow, and hierarchy defects, and emit actionable fixes before opening a PR. Use after editing design-system tokens, primitives, or compositions.
---

# Storybook Visual QA Sweep

Use this workflow after changing `packages/design-systems/core`, `packages/modules/*`, or `theme.css` so spacing, contrast, overflow, and hierarchy regressions are caught on rendered pixels before review.

## 1. Run Storybook and capture screenshots

Start Storybook on `:6006` and capture stories using the repository's Playwright runner (`.config/mise/scripts/repository/storybook-screenshots.ts`):

```bash
# Terminal 1
mise --cd .storybook dev

# Terminal 2 — capture focused stories into a gitignored folder
CAPTURE_PATTERN="decision-inbox|primitives|segmentedcontrol|commandsurface|record-detail-panel|data-table|motion-craft" \
  OUT=.scratch/screenshots-qa \
  mise --cd .storybook screenshots
```

When adding or modifying a story that is not yet in `.config/mise/scripts/repository/storybook-screenshots.ts`, add an entry to `CAPTURES` (or confirm its exact ID in `.storybook/storybook-static/index.json` after `mise --cd .storybook build`).

Verified core story IDs (all registered in `CAPTURES` for focused sweeps):
- `design-system-compositions-decision-inbox--ranked-decision-inbox`
- `design-system-primitives--buttons`
- `design-system-primitives--form-controls`
- `design-system-primitives--display`
- `design-system-controls-segmentedcontrol--default`
- `design-system-overlays-commandsurface--spotlight-with-previews`
- `design-system-compositions-record-detail-panel--read-only`
- `design-system-compositions-data-table--selection-and-detail`
- `design-system-motion-craft--interactive-playground`

## 2. Inspect captured screenshots

Open each PNG in `.scratch/screenshots-qa/` and audit against six checks:

1. **Zero console/page errors & no missing stories** — confirm every capture rendered the intended story (not Storybook's missing-story screen) with no runtime errors.
2. **Overflow & clipping** — check desktop and narrow viewports for unintended horizontal scrollbars (`scrollWidth > clientWidth`), clipped text, or overlapping controls.
3. **Typography & spacing rhythm** — confirm `Schibsted Grotesk` and `IBM Plex Mono` loaded, tabular numerals align in numeric columns, and spacing stays consistent with the design-system scale (`--space-*`).
4. **Contrast & surface separation** — confirm muted text, labels, icons, and disabled/focus states stay legible against their surface (`--color-bg-page`, `--color-bg-surface`, `--color-bg-subtle`, `--color-bg-muted`).
5. **Hierarchy & visual noise** — flag redundant labels/pills, duplicate borders or hairlines, misaligned baselines, or competing primary accents.
6. **Interactive states** — when stories include setup steps (hover, open popover/drawer, edit mode), verify borders, shadows, and focus rings render cleanly.

## 3. Report and fix

Emit a concise list of actionable fixes with file paths and story IDs:

```text
Fix: <file> — <defect observed in screenshot> -> <concrete token/class change>
```

Apply fixes, re-capture affected stories with `CAPTURE_PATTERN`, and verify the updated PNGs before committing.
