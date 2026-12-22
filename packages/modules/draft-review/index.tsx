// @modules/draft-review — spec-driven review-surface module.
//
// Two-tab review UI (Drafts | Published) over a kernel substrate that
// exposes change_sets. Apps inject:
//   - a `KernelClient` + `scope` for substrate calls;
//   - the app's `schema` (the module reads `models[primaryModel].fields`
//     to label columns, and `change_types` to filter + label cards);
//   - `renderPrimaryCell(row)` — how the leftmost cell renders (e.g. an
//     avatar + title block for a `position`, a code + description block
//     for a `discount`);
//   - `relationLabel(fieldId, key, sourceModelId?)` — how the diff renderer resolves
//     relation cells. Module doesn't name HC-domain relations (e.g.
//     `department`, `manager`); the app's callback dispatches.
//
// Layer rules:
//   - Imports `@contracts` as type-only; `@autograph/components` for chrome;
//     does NOT import any app-generated client or app-narrowed surface.
//
// Hook + surface split mirrors @modules/editable-grid:
//   const controller = useDraftReview({ ... });
//   return <DraftReviewSurface controller={controller} renderPrimaryCell={...} />;
//
// The controller exposes everything the surface needs PLUS the action
// handlers (onDiscard / onPublish / onRevert), the tab state, the type
// filter state, and the loader states. Apps can read those to render
// custom chrome (e.g. an asOf-pill in the toolbar) and call the action
// handlers from their own affordances if they choose.

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button, EmptyState, Surface, Typography, useToast } from "@autograph/components";
import { customFieldDefinitionAsField } from "../../engines/custom-field-projection/index";
import type {
  AppId,
  ChangeType,
  ChangeTypeId,
  CustomerId,
  KernelClient,
  Model,
  ModelId,
  Schema,
} from "@contracts";

import {
  readReviewDiffs,
  useReviewAuthorLoader,
  type ReviewHistoryDecisions,
} from "./hooks/review-diffs";
import { useDrafts, type DraftsLoadState } from "./hooks/useDrafts";
import { useReviewLoad } from "./hooks/useReviewLoad";
import { usePublished } from "./hooks/usePublished";
import { useCorrections, type ProposalCorrections } from "./hooks/useCorrections";
import { decisionErrorCode, describeError, isUnknownOutcome } from "./helpers/errors";
import {
  buildDraftCards,
  buildPublishedCards,
  type ApprovalCard,
  type DraftWithDiff,
  type RelationLabelLookup,
} from "./helpers/cards";
import { FilterBar, ALL_TYPES, type ReviewTab } from "./components/filter-bar";
import {
  CardView,
  type AuthorLabel,
  type RenderCardFooter,
  type RenderDiffCell,
  type RenderPrimaryCell,
} from "./components/card-view";

// Re-export the helpers + hook + component types so apps consuming the
// barrel don't have to dig.
export {
  avatarInitials,
  buildDraftCards,
  buildPublishedCards,
  columnsForCard,
  formatEffectiveDate,
  formatFieldValue,
  isMaterialDiff,
  isNamedDraft,
  pluralizeChangeTypeLabel,
} from "./helpers/cards";
export type {
  ApprovalCard,
  CardRow,
  CardStatus,
  ColumnSpec,
  DraftWithDiff,
  RelationLabelLookup,
} from "./helpers/cards";
export type { ReviewHistoryDecisions } from "./hooks/review-diffs";
export type { ProposalCorrections } from "./hooks/useCorrections";
export { useDrafts } from "./hooks/useDrafts";
export type { DraftsLoadState } from "./hooks/useDrafts";
export { usePublished } from "./hooks/usePublished";
export type {
  AuthorLabel,
  RenderCardFooter,
  RenderPrimaryCell,
  RenderDiffCell,
} from "./components/card-view";
export type { ReviewTab } from "./components/filter-bar";

export type EmptyStateProps = {
  title: string;
  body?: string;
  cta?: { label: string; onClick: () => void } | null;
};

// ---------------------------------------------------------------------------
// Controller API
// ---------------------------------------------------------------------------

export type UseDraftReviewConfig = {
  /** Open only this proposal, independently of filters and queue pagination. */
  proposal?: {
    id: number;
    get: (
      id: number,
    ) => Promise<DraftWithDiff["draft"] & { status: "draft" | "mainline" | "discarded" }>;
  };
  client: KernelClient;
  scope: { appId: AppId; customerId: CustomerId };
  // App's schema. Module reads `models.find(id === primaryModel).fields`
  // for column labels and `change_types` for the type-filter dropdown.
  schema: Schema | null;
  // Which model's change_types to surface in the type filter. The module
  // narrows `schema.change_types` to entries whose `target_model` matches.
  // Card grouping itself is model-agnostic — cards are produced for every
  // change_set the loaders return.
  primaryModel: ModelId;
  // Fallback change_type id for drafts whose wire `change_type_id` is null.
  // Apps thread their catch-all type id here (e.g. HC's `position_update`).
  defaultChangeTypeId: ChangeTypeId;
  // Override the default business sources for a narrower Published feed.
  publishedSourceKinds?: ReadonlyArray<string>;
  // Cap on the recent_activity response for the Published tab. Defaults to 25.
  publishedLimit?: number;
  // Only drafts that change at least one of these models are listed and
  // counted (a draft is shown whole). Columns of every record are then
  // labelled from its own model in `schema`.
  models?: ReadonlyArray<ModelId>;
  // One card per draft, with its author, time and note. By default, unnamed
  // drafts with one version are grouped by change type.
  cardPerDraft?: boolean;
  // Lists pending drafts (the Drafts tab, its count and `pendingDrafts`).
  // On by default; off for an app whose Saves publish straight away, whose
  // review is then its published history. "when-any" lists them and shows the
  // tab only while drafts exist (e.g. drafts saved before the app switched to
  // direct Saves).
  pending?: boolean | "when-any";
  // Adds the Rejected tab: discarded drafts from `GET /api/drafts/rejected`
  // (same summary shape as `/api/drafts`), read-only with their notes. Off by
  // default, for apps whose API does not serve it. "when-any" shows it only
  // while rejected drafts exist.
  rejected?: boolean | "when-any";
  // Read history only when its tab first opens. A "when-any" Rejected tab
  // still reads eagerly so the controller can determine its visibility.
  deferHistory?: boolean;
  // Opt in to recorded decisions for Published and Rejected.
  historyDecisions?: ReviewHistoryDecisions;
  // Use Approve/Reject toast copy matching `DraftReviewSurface` `compactActions`.
  compactActions?: boolean;
  // Opt in to correcting pending proposals, for hosts that serve
  // `POST /api/draft/correct`. Returns whether the host accepts a new value for
  // the field. Only proposed text, number, yes/no, date and enum values on a
  // per-proposal card can be edited. A surface that is `readOnly` or has its
  // own `renderDiffCell` never offers it.
  canCorrectField?: (modelId: ModelId, fieldId: string) => boolean;
};

export type ReviewDecision = "publish" | "discard" | "revert";
type ReviewDecisionScope = { client: KernelClient; appId: AppId; customerId: CustomerId };
type PendingDecision = {
  scope: ReviewDecisionScope | undefined;
  id: number;
  action: ReviewDecision;
};

export type DraftReviewController = {
  singleProposal?: boolean;
  tab: ReviewTab;
  setTab: (next: ReviewTab) => void;
  drafts: DraftsLoadState;
  published: DraftsLoadState;
  // Empty and never loaded unless `rejected` is on.
  rejected: DraftsLoadState;
  // Whether the Drafts tab is shown (`pending`).
  draftsTab: boolean;
  // Whether the Rejected tab is shown.
  rejectedTab: boolean;
  // Compact ✓/✕ icon actions + Approve/Reject copy (single source of truth
  // shared by the controller toasts and `DraftReviewSurface`).
  compactActions: boolean;
  // Cards for the ACTIVE tab, already type-filtered. Apps render these
  // through the surface; reading them directly is fine for custom chrome
  // (e.g. count-only views).
  cards: ReadonlyArray<ApprovalCard>;
  // Counts per tab (pre-type-filter): records, or drafts with
  // `cardPerDraft`. The Drafts tab always displays `pendingDrafts`,
  // the number of distinct proposals awaiting a decision.
  draftsCount: number;
  publishedCount: number;
  rejectedCount: number;
  // Hide unknown history counts only for opt-in consumers.
  deferHistory?: boolean;
  // Pending drafts in scope (one per change set), e.g. for a badge.
  pendingDrafts: number;
  // Who saved each pending draft in scope (its actor id, when known), by
  // change set, so an app can count the drafts waiting on its viewer.
  pendingAuthors: ReadonlyMap<number, string | null>;
  // Re-reads enabled tabs, e.g. when the app hears that data changed.
  reload: () => Promise<void>;
  typeFilter: string;
  setTypeFilter: (next: string) => void;
  // Change_types narrowed to `primaryModel`. Apps that want a different
  // filter set can pull `schema.change_types` directly.
  primaryChangeTypes: ReadonlyArray<ChangeType>;
  // Resolved primary-model definition (or null until schema loads). Apps
  // that need to render a primary-cell using the model's `fields` (e.g.
  // dispatch on title vs name fieldId) read this from the controller
  // rather than re-deriving from `schema`.
  primaryModelDef: Model | null;
  // Action handlers RESOLVE to `true` when the kernel action succeeded
  // (regardless of whether the post-action reload also succeeded — a
  // reload failure narrates softer but the data DID change), and `false`
  // when the action itself failed (the toast already fired; callers
  // should NOT trigger app-specific follow-ups like data refetches).
  // If given, the non-empty discard note travels with the discard request.
  onDiscard: (change_set_id: number, note?: string) => Promise<boolean>;
  onPublish: (change_set_id: number) => Promise<boolean>;
  onRevert: (change_set_id: number) => Promise<boolean>;
  // Optional for custom controllers that predate pending decision support.
  pendingDecisions?: ReadonlyMap<number, ReviewDecision>;
  decisionScope?: ReviewDecisionScope;
  // Edits to pending proposals. Absent unless the host opts in.
  corrections?: ProposalCorrections;
};

function useProposal({ client, scope, proposal, historyDecisions }: UseDraftReviewConfig) {
  const { appId, customerId } = scope;
  const id = proposal?.id;
  // Hosts may supply an inline getter. Only a different proposal or
  // client/scope starts a new read, never a loading-state render.
  const getter = useRef(proposal?.get);
  useLayoutEffect(() => {
    getter.current = proposal?.get;
  }, [proposal?.get]);
  const includeDecision = historyDecisions !== undefined;
  const names = useReviewAuthorLoader(historyDecisions?.loadAuthorNames);
  const read = useCallback(async () => {
    const get = getter.current;
    if (!get || id === undefined) return [];
    let draft = await get(id);
    if (draft.id !== id) throw new Error("Could not load the requested proposal.");
    const [diff] = await readReviewDiffs({
      client,
      scope: { appId, customerId },
      ids: [id],
      includeDecision,
      loadAuthorNames: names.current,
    });
    // A teammate can decide the proposal between the summary and diff.
    // Refresh its reason and replacement link before showing any actions.
    if (draft.status === "draft" && diff?.decision) {
      draft = await get(id);
      if (draft.id !== id || draft.status === "draft") {
        throw new Error("The proposal changed during review. Reload to see the decision.");
      }
    }
    return [{ draft, ...diff! }];
  }, [client, appId, customerId, id, includeDecision, names]);
  // Keep a typed rejection reason during a same-target refresh. A failed
  // recheck must not leave the old card actionable, even during a retry.
  return useReviewLoad(read, proposal !== undefined, read, { clearOnError: true });
}

export function useDraftReview(config: UseDraftReviewConfig): DraftReviewController {
  const {
    client,
    scope,
    schema,
    primaryModel,
    defaultChangeTypeId,
    publishedSourceKinds,
    publishedLimit,
    models,
    cardPerDraft,
    compactActions = false,
    deferHistory = false,
  } = config;
  const loadsDrafts = config.pending !== false;
  const initialTab: ReviewTab =
    config.pending === "when-any" || !loadsDrafts ? "published" : "drafts";
  const requestScope = useMemo(
    () => ({ client, appId: scope.appId, customerId: scope.customerId }),
    [client, scope.appId, scope.customerId],
  );
  const initialView = {
    scope: requestScope,
    tab: initialTab as ReviewTab,
    published: initialTab === "published",
    rejected: false,
  };
  const [view, setView] = useState(initialView);
  const current = deferHistory && view.scope !== requestScope ? initialView : view;
  const setTab = useCallback((tab: ReviewTab) => {
    setView((previous) => ({
      ...previous,
      tab,
      published: previous.published || tab === "published",
      rejected: previous.rejected || tab === "rejected",
    }));
  }, []);
  const [typeFilter, setTypeFilter] = useState<string>(ALL_TYPES);
  // Toast surface is fired from inside the module so apps don't have to
  // wire pass-through callbacks for every action outcome. Pages must
  // mount a `<ToastProvider>` above the surface (App.tsx does this for
  // HC; storybook stories opt in via a decorator).
  const toast = useToast();

  const singleProposal = config.proposal !== undefined;
  const exact = useProposal(config);
  const status = exact.data[0]?.draft.status;
  const queueDrafts = useDrafts({ client, scope, enabled: !singleProposal && loadsDrafts });
  const queueRejected = useDrafts({
    client,
    scope,
    path: "/api/drafts/rejected",
    historyDecisions: config.historyDecisions,
    enabled:
      !singleProposal &&
      (config.rejected === "when-any" ||
        (config.rejected === true && (!deferHistory || current.rejected))),
  });
  const proposalTab: ReviewTab =
    status === "mainline" ? "published" : status === "discarded" ? "rejected" : "drafts";
  const drafts = singleProposal && proposalTab === "drafts" ? exact : queueDrafts;
  const rejected = status === "discarded" ? exact : queueRejected;
  // A "when-any" tab shows while it has drafts; a hidden tab is never active.
  const draftsTab = config.pending === "when-any" ? drafts.data.length > 0 : loadsDrafts;
  const rejectedTab =
    config.rejected === "when-any" ? rejected.data.length > 0 : config.rejected === true;
  const tab: ReviewTab = singleProposal
    ? proposalTab
    : (current.tab === "drafts" && !draftsTab) || (current.tab === "rejected" && !rejectedTab)
      ? "published"
      : current.tab;
  // A conditional tab can disappear without a click and open Published.
  const publishedVisited = current.published || tab === "published";
  if (deferHistory && (current !== view || publishedVisited !== current.published)) {
    setView({ ...current, published: publishedVisited });
  }
  const queuePublished = usePublished({
    client,
    scope,
    sourceKinds: publishedSourceKinds,
    models,
    limit: publishedLimit,
    historyDecisions: config.historyDecisions,
    enabled: !singleProposal && (!deferHistory || publishedVisited),
  });
  const published = status === "mainline" ? exact : queuePublished;

  const reviewModels = useMemo<ReadonlyArray<Model> | undefined>(() => {
    const definitions = schema?.custom_fields;
    if (!schema || !definitions?.length) return schema?.models;
    return schema.models.map((model) => {
      // An older draft can refer to fields that have since retired.
      const present = new Set(model.fields.map((field) => field.id));
      const custom = definitions.flatMap((definition) =>
        definition.model_id === model.id && !present.has(definition.field_id)
          ? [customFieldDefinitionAsField(definition)]
          : [],
      );
      return custom.length === 0 ? model : { ...model, fields: [...model.fields, ...custom] };
    });
  }, [schema]);
  const primaryModelDef = reviewModels?.find((model) => model.id === primaryModel) ?? null;

  const allChangeTypes = useMemo<ReadonlyArray<ChangeType>>(
    () => schema?.change_types ?? [],
    [schema],
  );

  const primaryChangeTypes = useMemo(
    () => allChangeTypes.filter((ct) => ct.target_model === primaryModel),
    [allChangeTypes, primaryModel],
  );

  const modelsKey = singleProposal || models === undefined ? null : JSON.stringify(models);
  const inScope = useMemo(() => {
    const ids = modelsKey === null ? null : new Set<string>(JSON.parse(modelsKey) as string[]);
    return (entries: ReadonlyArray<DraftWithDiff>) =>
      ids === null
        ? entries
        : entries.filter((entry) => entry.records.some((record) => ids.has(record.model_id)));
  }, [modelsKey]);
  const cardOptions = useMemo(
    () => ({
      primaryModel: primaryModelDef,
      changeTypes: allChangeTypes,
      defaultChangeTypeId,
      models: reviewModels,
      cardPerDraft: singleProposal || cardPerDraft,
    }),
    [
      primaryModelDef,
      allChangeTypes,
      defaultChangeTypeId,
      reviewModels,
      cardPerDraft,
      singleProposal,
    ],
  );

  const draftCards = useMemo(
    () => buildDraftCards({ ...cardOptions, drafts: inScope(drafts.data) }),
    [drafts.data, inScope, cardOptions],
  );
  const publishedCards = useMemo(
    () => buildPublishedCards({ ...cardOptions, entries: inScope(published.data) }),
    [published.data, inScope, cardOptions],
  );
  const rejectedCards = useMemo(
    () =>
      buildPublishedCards({ ...cardOptions, entries: inScope(rejected.data), status: "rejected" }),
    [rejected.data, inScope, cardOptions],
  );

  const cards = useMemo<ReadonlyArray<ApprovalCard>>(() => {
    const source =
      tab === "drafts" ? draftCards : tab === "published" ? publishedCards : rejectedCards;
    if (singleProposal || typeFilter === ALL_TYPES) return source;
    return source.filter((c) => c.change_type_id === typeFilter);
  }, [draftCards, publishedCards, rejectedCards, tab, typeFilter, singleProposal]);

  // Tab counts are records, or drafts when each draft is its own card.
  const count = (list: ReadonlyArray<ApprovalCard>) =>
    cardPerDraft ? list.length : list.reduce((acc, c) => acc + c.rows.length, 0);
  const draftsCount = count(draftCards);
  const publishedCount = count(publishedCards);
  const rejectedCount = count(rejectedCards);
  const pendingDrafts = new Set(draftCards.flatMap((c) => c.rows.map((r) => r.change_set_id))).size;
  const pendingAuthors = useMemo(() => {
    const pending = new Set(draftCards.flatMap((c) => c.rows.map((r) => r.change_set_id)));
    return new Map(
      inScope(drafts.data)
        .filter((entry) => pending.has(entry.draft.id))
        .map((entry) => [entry.draft.id, entry.draft.actor_id ?? null] as const),
    );
  }, [draftCards, drafts.data, inScope]);

  // Refresh enabled tabs in parallel so counts stay accurate across actions.
  // Await each attempt before the action handler reports a refresh failure.
  // A decision may finish after the model filter changes. Refresh the current
  // page, but never carry an old workspace's action into another workspace.
  const loaders = useRef({ requestScope, drafts, published, rejected });
  useLayoutEffect(() => {
    loaders.current = { requestScope, drafts, published, rejected };
  });
  const refetchAfterAction = useCallback(async () => {
    const active = loaders.current;
    if (!sameDecisionScope(active.requestScope, requestScope)) return;
    const settled = await Promise.allSettled([
      active.drafts.reload(),
      active.published.reload(),
      active.rejected.reload(),
    ]);
    const failed = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed.length === 0) return;
    // Compose into one Error so the caller's `catch` sees a single
    // rejection regardless of whether one or both loaders failed. The
    // describeError consumer (toast composition) reads `.message`, so
    // joining the underlying reasons preserves diagnostic content.
    const reasons = failed.flatMap((r) => {
      const reason = describeError(r.reason);
      return reason.length > 0 ? [reason] : [];
    });
    throw new Error(
      reasons.length > 0 ? `refetch failed: ${reasons.join("; ")}` : "refetch failed",
    );
  }, [requestScope]);

  const reload = useCallback(async () => {
    await refetchAfterAction().catch(() => {});
  }, [refetchAfterAction]);

  const reportDecisionError = useCallback(
    async (error: unknown, action: string): Promise<false> => {
      if (!sameDecisionScope(loaders.current.requestScope, requestScope)) return false;
      // Report the decision immediately. Keep the card guarded during recovery
      // without claiming that this read will be the latest one to render.
      if (isUnknownOutcome(error)) {
        toast.warning("Could not confirm the result. Check Review before trying again.");
      } else if (
        decisionErrorCode(error) === "stale_draft" &&
        (action === "Approve" || action === "Publish")
      ) {
        toast.error(
          `A record changed after this draft was saved. Compare it with the latest data before you ${action.toLowerCase()} a revision.`,
        );
      } else {
        toast.error(`${action} failed: ${describeError(error)}`);
      }
      try {
        await refetchAfterAction();
      } catch {
        if (sameDecisionScope(loaders.current.requestScope, requestScope)) {
          toast.warning("Refresh failed. Reload before acting again.");
        }
      }
      return false;
    },
    [refetchAfterAction, requestScope, toast],
  );

  const onRevert = useCallback(
    async (change_set_id: number): Promise<boolean> => {
      try {
        await client.postJson<{ ok: true }>("/api/revert", {
          app_id: scope.appId,
          customer_id: scope.customerId,
          change_set_id,
        });
      } catch (e) {
        return reportDecisionError(e, "Revert");
      }
      // Action landed; await the reload before firing the confident
      // success toast so the user doesn't see a green confirmation over
      // a still-rendering stale list. Reload failure narrates softer
      // but the action DID succeed — return true so callers can fire
      // their own post-action refresh.
      try {
        await refetchAfterAction();
        // No Undo: revert IS the undo for a publish; re-undoing would
        // invite a publish/revert ping-pong.
        toast.success("Reverted published change.");
      } catch {
        toast.warning("Reverted, but failed to refresh — try reloading.");
      }
      return true;
    },
    [client, scope.appId, scope.customerId, refetchAfterAction, reportDecisionError, toast],
  );

  const onDiscard = useCallback(
    async (change_set_id: number, note?: string): Promise<boolean> => {
      const reason = note?.trim() ?? "";
      try {
        // The reason travels with the discard, so it is saved only if the
        // discard lands; without a reason the body is as before.
        await client.postJson<{ ok: true }>(
          "/api/draft/discard",
          reason === "" ? { change_set_id } : { change_set_id, reason },
        );
      } catch (e) {
        return reportDecisionError(e, compactActions ? "Reject" : "Discard");
      }
      try {
        await refetchAfterAction();
        // No Undo: the kernel has no "restore discarded" endpoint.
        toast.success(compactActions ? "Rejected draft." : "Discarded draft.");
      } catch {
        toast.warning(
          `${compactActions ? "Rejected" : "Discarded"}, but failed to refresh — try reloading.`,
        );
      }
      return true;
    },
    [client, compactActions, refetchAfterAction, reportDecisionError, toast],
  );

  const onPublish = useCallback(
    async (change_set_id: number): Promise<boolean> => {
      try {
        await client.postJson<{ ok: true }>("/api/draft/approve", {
          change_set_id,
        });
      } catch (e) {
        return reportDecisionError(e, compactActions ? "Approve" : "Publish");
      }
      try {
        await refetchAfterAction();
        // No Undo on publish: `/api/revert` is audit-only (compensating
        // change_set, not draft restoration), so calling it from an
        // "Undo" affordance would mislead the user about restorability.
        // Intentional Revert lives on published cards.
        toast.success(compactActions ? "Approved draft." : "Published draft.");
      } catch {
        toast.warning(
          `${compactActions ? "Approved" : "Published"}, but failed to refresh — try reloading.`,
        );
      }
      return true;
    },
    [client, compactActions, refetchAfterAction, reportDecisionError, toast],
  );

  const corrections = useCorrections({
    client,
    scope: requestScope,
    schema,
    canCorrectField: config.canCorrectField,
    refetch: refetchAfterAction,
  });

  // Canvas keeps the controller mounted while Review itself is hidden.
  const decisions = useDecisionActions({ onPublish, onDiscard, onRevert }, requestScope);
  return {
    singleProposal,
    tab,
    setTab,
    drafts,
    published,
    rejected,
    draftsTab,
    rejectedTab,
    compactActions,
    cards,
    draftsCount,
    publishedCount,
    rejectedCount,
    deferHistory,
    pendingDrafts,
    pendingAuthors,
    reload,
    typeFilter,
    setTypeFilter,
    primaryChangeTypes,
    primaryModelDef,
    decisionScope: requestScope,
    corrections,
    ...decisions,
  };
}

// ---------------------------------------------------------------------------
// Surface component
// ---------------------------------------------------------------------------

export type DraftReviewSurfaceProps = {
  controller: DraftReviewController;
  // How to render the leftmost cell of a card row. The library doesn't
  // know what "primary" looks like for an app — apps supply this.
  renderPrimaryCell: RenderPrimaryCell;
  // Optional override for diff-cell rendering. Library default uses
  // `formatFieldValue` + the `relationLabel` callback below; apps pass
  // their own to inject custom display per field-id (e.g. a status pill
  // for a particular boolean). A deletion passes an optional operation
  // context so the renderer can show the previous value without diff marks.
  renderDiffCell?: RenderDiffCell;
  // Header copy for the leftmost column. Defaults to "Record".
  primaryColumnHeader?: string;
  // Resolves a relation diff's target key to a display label. The default
  // renderer passes the source row's model ID as the optional third argument.
  relationLabel: RelationLabelLookup;
  // Empty-state copy. Apps customize the wording + the CTA action.
  // Defaults below describe a generic review surface.
  emptyStateDrafts?: EmptyStateProps;
  emptyStatePublished?: EmptyStateProps;
  emptyStateRejected?: EmptyStateProps;
  // App content under each card's table, e.g. the draft's comment threads.
  renderCardFooter?: RenderCardFooter;
  // Names a draft's author from its actor id on per-draft cards; without it
  // the author is not shown (never the raw id).
  authorLabel?: AuthorLabel;
  // Discard asks first in a dialog that takes an optional note for the
  // author, saved on the draft before it is discarded.
  discardNote?: boolean;
  // Cards without Publish, Discard or Revert, for a viewer who may read the
  // review but not act on it. Off by default.
  readOnly?: boolean;
  // Optional slot rendered to the right of the toolbar (between the
  // filter bar and the right edge). Pages typically put an as-of date
  // pill here.
  toolbarTrailing?: ReactNode;
  // Optional slot rendered inside the filter bar, to the right of the
  // type select. Pages use this for app-specific filters (e.g. an Author
  // dropdown).
  filterBarTrailing?: ReactNode;
};

const DEFAULT_EMPTY_DRAFTS: EmptyStateProps = {
  title: "No pending changes",
  body: "Stage edits in the editing surface to see them here for review.",
};
const DEFAULT_EMPTY_PUBLISHED: EmptyStateProps = {
  title: "No published changes",
  body: "Approve a draft to see it appear in the published history.",
};
const DEFAULT_EMPTY_REJECTED: EmptyStateProps = {
  title: "No rejected drafts",
  body: "Drafts you discard stay here, with their notes.",
};

export function DraftReviewSurface(props: DraftReviewSurfaceProps): ReactNode {
  const { controller } = props;
  // A host may spread the controller and wrap or replace any action. Guard
  // the whole callback, including work before or after the built-in request.
  const actions = useDecisionActions(controller, controller.decisionScope);
  const pendingDecisions = new Map(controller.pendingDecisions);
  for (const [id, action] of actions.pendingDecisions) pendingDecisions.set(id, action);
  const active =
    controller.tab === "drafts"
      ? controller.drafts
      : controller.tab === "published"
        ? controller.published
        : controller.rejected;
  // An event can supersede the read started by Submit. Only the active
  // loader knows whether the latest comparison is ready for a decision.
  const isLoading =
    active.loading &&
    (active.data.length === 0 ||
      (controller.tab === "drafts" &&
        controller.corrections &&
        [...controller.corrections.sessions.values()].some(
          (session) => session.conflicts.length > 0,
        )));
  const loadError = active.error;
  const emptyState =
    controller.tab === "drafts"
      ? (props.emptyStateDrafts ?? DEFAULT_EMPTY_DRAFTS)
      : controller.tab === "published"
        ? (props.emptyStatePublished ?? DEFAULT_EMPTY_PUBLISHED)
        : (props.emptyStateRejected ?? DEFAULT_EMPTY_REJECTED);

  return (
    <div data-page="draft-review" className="flex h-full flex-col">
      <div
        data-page-toolbar
        className="flex items-center justify-between gap-[var(--space-3)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-6)] py-[var(--space-3)]"
      >
        {controller.singleProposal ? (
          <Typography variant="body">
            {active.loaded
              ? controller.tab === "drafts"
                ? "Awaiting review"
                : controller.tab === "published"
                  ? "Published"
                  : active.data[0]?.decision?.outcome === "replaced" ||
                      active.data[0]?.draft.replaced_by_change_set_id != null
                    ? "Replaced"
                    : "Discarded"
              : "Review"}
          </Typography>
        ) : (
          <FilterBar
            tab={controller.tab}
            onTabChange={controller.setTab}
            draftsCount={controller.draftsTab ? controller.pendingDrafts : null}
            publishedCount={
              controller.deferHistory && !controller.published.loaded
                ? null
                : controller.publishedCount
            }
            rejectedTab={controller.rejectedTab}
            rejectedCount={
              controller.deferHistory && !controller.rejected.loaded
                ? null
                : controller.rejectedCount
            }
            typeFilter={controller.typeFilter}
            onTypeFilterChange={controller.setTypeFilter}
            changeTypes={controller.primaryChangeTypes}
            extras={props.filterBarTrailing}
          />
        )}
        {props.toolbarTrailing ? (
          <div className="flex items-center gap-[var(--space-3)]">{props.toolbarTrailing}</div>
        ) : null}
      </div>
      <div
        className="flex-1 overflow-auto px-[var(--space-6)] py-[var(--space-4)]"
        style={{ background: "var(--color-bg-page)", minHeight: 0 }}
      >
        {isLoading ? (
          <Surface
            role="status"
            aria-busy="true"
            className="flex flex-col items-center justify-center gap-[var(--space-3)] p-[var(--space-6)] text-center"
          >
            <Typography variant="title" tone="primary">
              Loading…
            </Typography>
          </Surface>
        ) : loadError ? (
          <EmptyState
            tone="danger"
            role="alert"
            title={`Could not load: ${describeError(loadError)}`}
            actions={
              controller.singleProposal ? (
                <Button intent="secondary" size="sm" onClick={() => void controller.reload()}>
                  Retry loading proposal
                </Button>
              ) : undefined
            }
          />
        ) : controller.cards.length === 0 ? (
          <EmptyState
            title={emptyState.title}
            description={emptyState.body}
            actions={
              emptyState.cta ? (
                <Button
                  intent="secondary"
                  size="sm"
                  data-empty-state-cta
                  onClick={emptyState.cta.onClick}
                >
                  {emptyState.cta.label}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid gap-[var(--space-3)]">
            {controller.cards.map((card) => (
              <CardView
                key={`${card.status}:${card.key}`}
                card={card}
                renderPrimaryCell={props.renderPrimaryCell}
                renderDiffCell={props.renderDiffCell}
                primaryColumnHeader={props.primaryColumnHeader}
                relationLabel={props.relationLabel}
                pendingDecisions={pendingDecisions}
                onDiscard={actions.onDiscard}
                onPublish={actions.onPublish}
                onRevert={actions.onRevert}
                renderFooter={props.renderCardFooter}
                authorLabel={props.authorLabel}
                discardNote={props.discardNote}
                compactActions={controller.compactActions}
                readOnly={props.readOnly}
                corrections={controller.corrections}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sameDecisionScope(a: ReviewDecisionScope | undefined, b: ReviewDecisionScope | undefined) {
  return a?.client === b?.client && a?.appId === b?.appId && a?.customerId === b?.customerId;
}

function useDecisionActions(
  {
    onPublish,
    onDiscard,
    onRevert,
  }: Pick<DraftReviewController, "onPublish" | "onDiscard" | "onRevert">,
  scope?: ReviewDecisionScope,
) {
  // The ref excludes a second call before React renders the disabled controls.
  const active = useRef<PendingDecision[]>([]);
  const [pending, setPending] = useState<PendingDecision[]>([]);
  const pendingDecisions = new Map<number, ReviewDecision>();
  for (const entry of pending) {
    if (sameDecisionScope(entry.scope, scope)) pendingDecisions.set(entry.id, entry.action);
  }
  const run = useCallback(
    async (id: number, action: ReviewDecision, attempt: () => Promise<boolean>) => {
      if (
        active.current.some((entry) => entry.id === id && sameDecisionScope(entry.scope, scope))
      ) {
        return false;
      }
      const decision = { scope, id, action };
      active.current = [...active.current, decision];
      setPending(active.current);
      try {
        return await attempt();
      } catch {
        // A host wrapper may throw after the request committed. Avoid logging its data.
        console.error(`Review ${action} callback threw. Check the result before retrying.`);
        return false;
      } finally {
        active.current = active.current.filter((entry) => entry !== decision);
        setPending(active.current);
      }
    },
    [scope],
  );
  return {
    pendingDecisions,
    onPublish: useCallback(
      (id: number) => run(id, "publish", () => onPublish(id)),
      [run, onPublish],
    ),
    onDiscard: useCallback(
      (id: number, note?: string) => run(id, "discard", () => onDiscard(id, note)),
      [run, onDiscard],
    ),
    onRevert: useCallback((id: number) => run(id, "revert", () => onRevert(id)), [run, onRevert]),
  };
}
