# Autograph Docs

These docs are the source of truth for Autograph.

## Reading Order

1. [Arrusted Roadmap](roadmap.md): single source of truth for the `0.2` / `0.3` / `1.0` roadmap, package keep/hold/cut posture, and GitHub Milestones.
2. [Principles](principles.md): durable architecture, invariants, and committed decisions.
3. [Contracts](contracts.md): schema lifecycle, row-version storage, write/read APIs, and layer boundaries.
4. [SQL Schema Compiler And Generated Runtime](schema-compiler.md): implemented compiler/runtime surface, integrated features, verification, and rollout steps.
5. [Generated Data Operations](generated-data-operations.md): typed model operations, server-only reads, app-owned Next Server Actions, and database-backed proof.
6. [Field Atlas](field-atlas.md): canonical map of records, identity (`uuid`/`ref`/`known_aliases`), the field-type vocabulary, and model-vs-enum-vs-reference-data. Tags concepts `[current]`, `[current gap]`, `[planned]`, or `[future]`.
7. [Frontend Architecture](frontend-architecture.md): UI layering, module/composition contracts, and AG2 port-over decisions.
8. [`arrusted/ui` Public Theme Token Contract](ui-theme-tokens.md): versioned CSS custom property contract, stability guarantee, and override / font guidance for `arrusted/ui/styles.css`.
9. [AG2 Reference](ag2-reference.md): product lessons and explicit non-port list.
10. [AG2 Baseline Vocabulary](ag2-baseline-vocabulary.md): headcount schema template, HC subset, and intentional departures.
11. [Import Principles](import-principles.md): public `arrusted/import*` contract for web-first CSV and integration imports, MCP App door, and drift handling.
12. [Known Footguns](known-footguns.md): bounded V0 risks with explicit hardening triggers — substrate / contract layer.
13. [Interaction Footguns](interaction-footguns.md): UX / interaction questions with multiple defensible answers; current behavior + deferred-debate triggers.
14. [Release Plan](release-plan.md): `1.0` product release bar and workstream overview (see [roadmap.md](roadmap.md) for current execution state).

## Operations and Tooling

- [Agent Tooling Reference](agent-tooling.md): the durable Actions contract:
  each pull request automatically creates only the change-aware `Check` run;
  the default branch automatically creates `CI` followed by `CD`.
- [Tooling Script Ownership](tooling-script-ownership.md): the task-first command
  contract for humans and agents, the prohibition on root `scripts/`, and the
  narrow package-local script boundary.

## Other References

- [Drafts and Agent Runs](guides/drafts-and-agent-runs.md): immutable draft replacement model (`drafts.replace` / `kernel_replace_draft_change_set`) and end-to-end typed agent-proposes, person-approves guide.

## Doc Roles

- `roadmap.md` is the live roadmap and package disposition reference.
- `principles.md`, `contracts.md`, and `field-atlas.md` are lasting reference docs for the substrate.
- `schema-compiler.md` is the lasting reference for compiler inputs, generated
  artifacts and runtime APIs, integrated features, verification, and rollout sequencing.
- `frontend-architecture.md` is the lasting reference doc for UI layering and the design-system port.
- `ui-theme-tokens.md` is the public CSS custom property contract and stability guarantee for `arrusted/ui/styles.css`.
- `ag2-reference.md` is the only place for AG2-specific rejected terms.
- `ag2-baseline-vocabulary.md` records AG2 baseline vocabulary and explicit Autograph departures.
- `import-principles.md` is the current contract for the agent-led CSV
  workspace: one transient human-editable draft, agent preparation, exact
  pending-Save recovery, one canonical atomic Save, and the public
  package/app/kernel authority split.
- `agent-tooling.md` defines the durable Actions topology: one automatic
  change-aware `Check` workflow for pull requests, and `CI` then `CD` for
  default-branch delivery. It also names the contract-test requirement for
  any intentional workflow-topology change.
- `known-footguns.md` is institutional memory of bounded risks and subtle edge cases, not unresolved architecture questions.
- Canonical docs retain decided contracts and product rulings; `roadmap.md` mirrors active GitHub Issues and Milestones.

## Decision Callouts

Docs use three labels:

- **Decision:** committed unless a future architecture PR explicitly changes it.
- **Decision, Revisit With Evidence:** default for V0; revisit only when a product flow proves pressure.
- **Open:** not decided; do not build substrate for it yet.
