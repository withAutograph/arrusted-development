---
name: design-app
description: Interview a builder about a workflow they want, then build a clickable prototype as pages on sample data inside the app, run it locally and iterate until they say "build this". Use when someone describes a new workflow, a new section, or an idea that is not yet clear enough to become schema. Writing real tables is the add-section skill; going live is the deploy skill.
---

# Design App

The builder is semi-technical: good product instincts, no assumed knowledge of
databases, migrations or React. People often discover what they actually need
only by trying a version of it. So the order is always:

1. a short interview in plain language;
2. a prototype: real pages on sample data, no schema, running locally;
3. iterate on what they see;
4. only after they say **"build this"** (or an equivalent clear yes), hand off
   to the `add-section` skill to write the schema and point the pages at real
   data.

## How the app is laid out

There is one Next.js app at the app root (`app/` inside the monorepo). Run commands from the app root (`app/` inside the monorepo).

- `schema/app.cue`: the tables (models). Each table appears in the searchable
  Tables directory and gets a preview and Canvas entry point at `/tables/<model>`.
- `app/(sections)/`: signed-in pages. A custom section is a folder here (the example is `overview/page.tsx`) plus a
  `<SectionLink>` added by hand in `app/workspace/section-shell.tsx`.
- `features/<section>/`: the section's code outside the page. The starter
  table pages use the schema-driven entry panel and server actions in
  `features/records/`.
- `app/styles.css`: the app's styles, including `.page` and `.primary`.

Every workflow is a **section** of this one app. Never create a second app.
Reuse tables that already exist in `schema/app.cue` (shared People,
Vendors, ...) rather than inventing parallel ones in the prototype.

## 1. Interview

Read `references/questions.md` before asking anything.

- If the job to be done is missing, ask one question: "What is the person
  trying to accomplish with this?" Otherwise do not ask; infer.
- Only ask a question now if the answer changes **data** (what things are
  tracked and how they relate), **permissions** (who may see or change what),
  **workflow** (what happens in what order, who acts), or **irreversible
  behavior** (anything that sends, pays, deletes or notifies). Everything else
  becomes a stated default you show in the prototype.
- One question at a time; at most three together if they concern the same
  visible decision. Say what you will assume if they have no preference.
- Never ask about tables, columns, types, migrations, components, routes or
  deployment. Translate those yourself.
- Read `schema/app.cue` and the navigation first, so you can say "this will
  use your existing People table" instead of asking.
- If the builder mentions recurring CSV uploads or syncing data from an external
  tool (Stripe, HubSpot, Rippling, webhooks, etc.), note it in the summary as a
  follow-up for the `add-integration` skill after `add-section` builds the core
  tables — do not add `import_mapping`, `connection`, or `sync_log` tables during
  prototyping.

Then say back, in three to six lines: who uses it, what they do first, what
things it keeps track of, and the defaults you chose. Start building
immediately; do not wait for approval of the summary.

## 2. Build the prototype

Show the smallest useful workflow early. Do not block the first screen on a
full data model, integrations, permissions or delivery choices.

Where it lives (use Overview as the example of a custom route):

- Pages in `app/(sections)/<section>/`, with a link added to the
  navigation in `app/workspace/section-shell.tsx`, so the builder sees it in
  context. Do not use the `/tables` path; that belongs to Canvas.
- Sample data in `features/<section>/sample-data.ts`: realistic,
  internally consistent, typed with plain TypeScript types written next to it.
  These types are a sketch, not the schema.
- State in memory: a small client component or context in the section's
  `layout.tsx`, so edits survive moving between the section's pages during one
  session.

Hard limits while prototyping:

- No CUE, no change to `schema/`, no migrations, no database reads or
  writes, no server actions, API routes, auth changes, integrations, network
  calls or environment variables. Data comes from the sample-data file.
- Before writing JSX, read the [UI guide](references/ui-composition.md) and
  inspect the installed `arrusted/ui` exports. Map the planned controls to
  components in the brief and check the mapping when reviewing the prototype.
  Use semantic HTML for surrounding content and layout. Add a class only when
  nothing fits, reusing existing tokens. Keep the existing visual system.
  Do not import a component library that `package.json` does not already list.
- Desktop first: plan for resizable windows and panels, not phone layouts.

Read `references/information-composition.md` while composing any page and
`references/interactions.md` while wiring controls. In short:

- Compose around the person's task: identity, deciding evidence and the next
  action sit together; counts and sorting sit with their collection.
- Pick a structure by behavior: a list with a detail view for reviewing, a
  form for entry, an overview then detail for summarizing. A plain read-only
  table is not a review queue.
- Keep ordinary actions in context. Let someone correct an item in the
  inspector while the surrounding list stays visible. Group related details
  together and tuck secondary history into a disclosure. Use a separate
  record type when something needs its own identity or lifecycle. A fixed
  list of labels can usually be a choice field.
- If a list crowds its inspector, try four or five columns with related
  values on two lines. Keep the facts needed for a decision visible.
  Use `Tabs` and `TabPanel` only for distinct tasks. A supporting source
  can go in an `ExplainedValue` or `Disclosure` when space is tight.
- Where a page is just "see and edit the rows of a table", say that Canvas will
  provide it once the table is real, and do not build it.
- Every enabled control does something visible on the sample data. If the
  prototype cannot support an action, disable it with a product-facing reason.
  No no-op buttons, dead links or fake "saved" messages.
- When an action changes data, every dependent count, total, badge and list
  updates in the same interaction.
- Consequential actions (send, pay, approve, notify) are clearly simulated; do
  not imply anything left the prototype.
- Include the empty, first-use and error states that make the workflow clear.

## 3. Run it and iterate

- Run `bun run dev` from the app root (`app/` inside the monorepo) and open the section in the browser pane if
  one is available. The app needs a local database and sign-in to start (see
  `README.md`); if that is not set up yet, set it up first or say so.
- Click through every enabled control yourself before showing it: navigation,
  Back/Forward, forms (validate, submit, cancel), dialogs, filters. A
  successful compile is not proof that it works. Run `bun run check` for type
  errors. If you could not exercise something, say so.
- Check a 1280 × 800 window with the detail panel open and a long real-world
  label. Keep the primary action reachable. If the table crowds the panel,
  combine related values in a cell or move secondary details into the panel.
  Check both regions for horizontal overflow and repeat a navigation after
  the first load to catch slow transitions or lost selection.
- Show the builder the address, a walkthrough ("open Deals, pick one, log a
  call"), and the two or three assumptions most worth challenging.
- Anchor follow-up questions to what they can see: "Deals are grouped by
  stage here. Should each rep only see their own?" At most three per round.
- Keep a short running brief (see `references/build-brief.md`) in
  `features/<section>/BRIEF.md`: decisions they made, defaults you chose,
  open questions, and what each visible element will mean for real. Update it
  silently with each revision; do not ask them to approve it.
- Do not run design scoring or automatic polish loops unless asked.

## 4. Hand off on "build this"

"Build this" means: turn the prototype into real tables and real data.
Before handing off:

- Settle any remaining question that changes data, permissions, workflow or
  irreversible behavior (the build-blocking list in `references/questions.md`).
  Everything else may stay a default.
- Make sure `BRIEF.md` lists the things tracked, how they relate, which
  existing tables they map to, required versus optional fields, choice lists
  (e.g. deal stages), who can see and change what, any fields or tables being
  retired (which require explicit `--allow-retire` confirmation during
  migration), and which visible features are deferred.
- Then follow the `add-section` skill. Keep the prototype's pages,
  structure and interactions; replace sample data with real data rather than
  redesigning from the brief. Delete `sample-data.ts` once nothing imports it.

If the builder only wanted to explore, stop at the prototype and keep the brief
as the record. Nothing has touched their database.

## Talking to the builder

Use product words: "sections", "pages", "things it keeps track of", "who can
see it". Keep code paths and tooling out of the conversation unless they ask.
Report what they can now do, where to click, and the next meaningful choice.
