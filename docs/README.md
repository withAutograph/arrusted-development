# Autograph Docs

These docs are the source of truth for Autograph.

## Reading Order

1. [Arrusted Roadmap](roadmap.md): single source of truth for the post-`0.1.0-alpha.2` roadmap, package keep/hold/cut posture, and GitHub Milestones.
2. [Principles](principles.md): durable architecture, invariants, and committed decisions.
3. [Contracts](contracts.md): schema lifecycle, row-version storage, write/read APIs, and layer boundaries.
4. [SQL Schema Compiler And Generated Runtime](schema-compiler.md): implemented compiler/runtime surface, integrated features, verification, and rollout steps.
5. [Generated Data Operations](generated-data-operations.md): typed model operations, server-only reads, app-owned Next Server Actions, and database-backed proof.
6. [Field Atlas](field-atlas.md): canonical map of records, identity (`uuid`/`external_key`/`ref`/`known_aliases`), the field-type vocabulary, and model-vs-enum-vs-reference-data. Tags concepts `[current]`, `[current gap]`, `[planned]`, or `[future]`.
7. [Frontend Architecture](frontend-architecture.md): UI layering, module/composition contracts, and AG2 port-over decisions.
8. [`arrusted/ui` Public Theme Token Contract](ui-theme-tokens.md): versioned CSS custom property contract, stability guarantee, and override / font guidance for `arrusted/ui/styles.css`.
9. [Component Port Tracker](component-port-tracker.md): reconciled component inventory, AG2 port status, acceptance gates, and AI-composition proof strategy.
10. [Agent Foundation](agent-foundation.md): canonical agent architecture, current-main implementation status, and ownership boundaries.
11. [AG2 Reference](ag2-reference.md): product lessons and explicit non-port list.
12. [AG2 Baseline Vocabulary](ag2-baseline-vocabulary.md): headcount schema template, HC subset, and intentional departures.
13. [Import Principles](import-principles.md): current agent-led CSV workspace contract, authority split, recovery semantics, and limits.
14. [CSV Import Integration Postmortem](csv-import-integration-postmortem.md): why Vendor CSV reuse expanded into an app-integration program, why the first vertical slices became too broad, and what the evidence-first rebuild changed.
15. [CSV Import App Integration Comparison](csv-import-app-integration-comparison.md): historical 2026-07-28 HC/Vendor side-by-side; not current architecture. Current contract is `import-principles.md`.
16. [Integrations](integrations/ampersand.md): Ampersand integration boundary and V0 storage model (retained alongside `packages/integration-runtime` until template/adapter extraction). The [local connection-management app](integrations/connection-management-app.md) records the fixture UI and authorization boundary. The [Xero readiness gate](integrations/vendor-xero-readiness.md) records U8 evidence; the [Xero supplier/AP integration](integrations/vendor-xero.md) owns U11 runtime and rollout.
17. [Known Footguns](known-footguns.md): bounded V0 risks with explicit hardening triggers — substrate / contract layer.
18. [Interaction Footguns](interaction-footguns.md): UX / interaction questions with multiple defensible answers; current behavior + deferred-debate triggers.
19. [Release Plan](release-plan.md): `1.0` product release bar and workstream overview (see [roadmap.md](roadmap.md) for current execution state).

## Operations and Tooling

- [Agent Tooling Reference](agent-tooling.md): the durable Actions contract:
  each pull request automatically creates only the change-aware `Check` run;
  the default branch automatically creates `CI` followed by `CD`.
- [Tooling Script Ownership](tooling-script-ownership.md): the task-first command
  contract for humans and agents, the prohibition on root `scripts/`, and the
  narrow package-local script boundary.

## QA Evidence

- [Integrations Design QA](qa/design-qa.md): historical visual, interaction, and
  accessibility verification record for the Vendor integrations experience.

## Other References

- [Drafts and Agent Runs](guides/drafts-and-agent-runs.md): immutable draft replacement model (`drafts.replace` / `kernel_replace_draft_change_set`) and end-to-end typed agent-proposes, person-approves guide.
- [Vendor Review Queue](vendor-review.md): app contract for server-owned
  review projections, durable decisions, and interaction semantics.

## Proposals

- [Integration proposals](integrations/proposals/README.md): preserved Merge assessment and integration architecture, decisions, implementation roadmap and acceptance criteria.

## Doc Roles

- `roadmap.md` is the live post-`0.1.0-alpha.2` roadmap and package disposition reference.
- `principles.md`, `contracts.md`, and `field-atlas.md` are lasting reference docs for the substrate.
- `schema-compiler.md` is the lasting reference for compiler inputs, generated
  artifacts and runtime APIs, integrated features, verification, and rollout sequencing.
- `frontend-architecture.md` is the lasting reference doc for UI layering and the design-system port.
- `ui-theme-tokens.md` is the public CSS custom property contract and stability guarantee for `arrusted/ui/styles.css`.
- `ag2-reference.md` is the only place for AG2-specific rejected terms.
- `ag2-baseline-vocabulary.md` records AG2 baseline vocabulary, the `packages/domain-libs/` headcount domain libraries, and the explicit Autograph departures.
- `import-principles.md` is the current contract for the agent-led CSV
  workspace: one transient human-editable draft, agent preparation, exact
  pending-Save recovery, one canonical atomic Save, and the public
  package/app/kernel authority split.
- `csv-import-integration-postmortem.md` records the Vendor CSV integration
  failure modes and delivery lessons; `csv-import-app-integration-comparison.md`
  is historical evidence of the removed Vendor CSV product path and does not
  select a new shared abstraction.
- `agent-tooling.md` defines the durable Actions topology: one automatic
  change-aware `Check` workflow for pull requests, and `CI` then `CD` for
  default-branch delivery. It also names the contract-test requirement for
  any intentional workflow-topology change.
- `integrations/ampersand.md`, `integrations/data-model.md`, and the provider integration docs document the retained Ampersand runtime and provider recipes.
- `known-footguns.md` is institutional memory of bounded risks and subtle edge cases, not unresolved architecture questions.
- `vendor-review.md` is the Vendor Review Queue product/data contract.
- `agent-foundation.md` is the canonical source for agent architecture.
- Canonical docs retain decided contracts and product rulings; `roadmap.md` mirrors active GitHub Issues and Milestones.

## Decision Callouts

Docs use three labels:

- **Decision:** committed unless a future architecture PR explicitly changes it.
- **Decision, Revisit With Evidence:** default for V0; revisit only when a product flow proves pressure.
- **Open:** not decided; do not build substrate for it yet.
