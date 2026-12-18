---
name: storybook-visual-qa
description: Run a Tastelint-style visual QA sweep over Arrusted's Storybook stories (build static Storybook, capture desktop and narrow screenshots with Playwright, inspect for spacing/contrast/overflow/hierarchy defects, and emit actionable Fix items before opening a PR). Use after editing design-system tokens, primitives, or compositions.
---

# Storybook Visual QA (Tastelint Sweep)

Use this workflow after changing `packages/design-systems/core`, `packages/modules/*`, or `theme.css` so spacing, contrast, overflow, and hierarchy regressions are caught on rendered pixels before review.

## 1. Build and serve static Storybook

```bash
mise --cd .storybook build
python3 -m http.server 6014 --bind 127.0.0.1 --directory .storybook/storybook-static
```

## 2. Capture representative stories with Playwright

Use installed Chrome (`channel: "chrome"`) against `http://127.0.0.1:6014/iframe.html?id=<story-id>&viewMode=story` at desktop (`1280×860`) and constrained (`768×860`) viewports, waiting for `document.fonts.ready` before each screenshot.

Core sweep list (add any newly modified story):
- `design-system-compositions-decision-inbox--ranked-decision-inbox`
- `design-system-controls-button--all-intents`
- `design-system-controls-segmented-control--default`
- `design-system-controls-form-controls--default`
- `design-system-overlays-command-surface--default`
- `design-system-compositions-record-detail-panel--default`
- `design-system-compositions-data-table--default`
- `design-system-compositions-charts--breakdown`
- `design-system-compositions-workspace-templates--dashboard`

Also assert programmatically on every captured page:
- `console.error` count === 0 and `pageerror` count === 0
- `document.documentElement.scrollWidth <= window.innerWidth` (zero horizontal overflow)

## 3. Audit every screenshot against the 7 craft invariants

1. **Gestalt proximity:** Tight coupling inside a control group (e.g. slider label ↔ track = 6–8px, track ↔ scale ends = 2–4px) and generous separation between groups (20–28px). Never let a caption float equidistant between two controls.
2. **Surface & elevation discipline:** Border-first resting cards (`1px` subtle border + `--shadow-subtle`), equal-height aligned split panes (`topDiff = 0`, `bottomDiff = 0`), zero boxes-inside-boxes or frosted-glass readability loss.
3. **Typography & numeric rhythm:** `Schibsted Grotesk` + `IBM Plex Mono` loaded; no wrapped hero units (`$98,800 / yr` breaking onto two lines); no wide comma air-gaps; clear label vs. value hierarchy (muted regular labels, primary medium/semibold values).
4. **WCAG-AA contrast:** All text ≥ 4.5:1 (including 11px mono metadata and active tab counts on `--color-bg-subtle`), chart lines visually distinct from series 1 bars.
5. **Restraint on pills, icons & redundancy:** No duplicate headings, duplicate stats, widget-jargon badges (`SLIDER`/`A/B`), or redundant leading icons.
6. **Interactive alignment:** Active tab underlines sit flush on header dividers; focus rings visible; sticky/pinned footers never clip above-the-fold controls at `1280×860`.
7. **Zero console/layout errors:** No failed network requests, clipped placeholders, or mid-word button wraps.

## 4. Report defects in Tastelint format

For each defect found, report:
- **Title:** Short defect name (e.g. `Slider scale ends float equidistant between tracks`)
- **Story / Viewport:** Exact story ID and viewport size
- **Evidence:** Screenshot path or DOM bounding-box delta
- **Fix:** Concrete CSS/token/component change
