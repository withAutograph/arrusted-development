import { expect, test } from "vite-plus/test";
import type { DataDefinition } from "../data";

const policyDefinition = {
  formatVersion: 1,
  schemaVersion: "policy-v1",
  models: [],
  capabilities: { authorization: true },
  authorization: {
    version: 1,
    membership: {
      required: true,
      identity: "exact_principal_app_customer_actor_role",
      roles: "current_active_memberships",
    },
    grants: {
      fieldEvaluation: "per_matching_record_predicate",
      recordPredicates: ["all", "actor_equals_field"],
      history: "current_policy_all_or_error_temporal_images",
      historyMetadata: ["$historyActorId", "$historyNotes"],
    },
    supported: [
      "create",
      "get",
      "list",
      "update",
      "delete",
      "count",
      "countBy",
      "history",
      "relation_list",
      "work_sessions",
      "draft_lifecycle",
      "revert_lifecycle",
      "change_set_diff",
      "recent_activity",
      "agent_run_endpoints",
    ],
    unsupported: [
      "legacy_raw_sql",
      "legacy_prepared_query",
      "native_request_endpoints",
      "lookup_lifecycle",
      "lookup_hydration",
      "lookup_reference_count",
    ],
  },
} as const satisfies DataDefinition;

const rejectedAuthorizationMetadata = {
  formatVersion: 1,
  schemaVersion: "policy-v1",
  models: [],
  authorization: {
    // @ts-expect-error Authorization catalog versions are a generated compatibility contract.
    version: 2,
    membership: {
      required: true,
      identity: "exact_principal_app_customer_actor_role",
      roles: "current_active_memberships",
    },
    grants: {
      fieldEvaluation: "per_matching_record_predicate",
      recordPredicates: ["all"],
      history: "current_policy_all_or_error_temporal_images",
      // @ts-expect-error History metadata capability identifiers are a closed generated inventory.
      historyMetadata: ["$approver"],
    },
    supported: ["create"],
    // @ts-expect-error Unsupported endpoint names are a closed generated inventory.
    unsupported: ["raw_sql"],
  },
} as const satisfies DataDefinition;

const priorPolicyDefinitionWithoutHistoryMetadata = {
  formatVersion: 1,
  schemaVersion: "policy-v1",
  models: [],
  capabilities: { authorization: true },
  authorization: {
    version: 1,
    membership: {
      required: true,
      identity: "exact_principal_app_customer_actor_role",
      roles: "current_active_memberships",
    },
    grants: {
      fieldEvaluation: "per_matching_record_predicate",
      recordPredicates: ["all", "actor_equals_field"],
      history: "current_policy_all_or_error_temporal_images",
    },
    supported: ["history"],
    unsupported: ["legacy_raw_sql"],
  },
} as const satisfies DataDefinition;

test("policy authorization metadata is accepted as a generated definition contract", () => {
  expect(policyDefinition.authorization.membership.required).toBe(true);
  expect(policyDefinition.authorization.grants.historyMetadata).toEqual([
    "$historyActorId",
    "$historyNotes",
  ]);
  expect(priorPolicyDefinitionWithoutHistoryMetadata.authorization.grants.history).toBe(
    "current_policy_all_or_error_temporal_images",
  );
  expect(rejectedAuthorizationMetadata.schemaVersion).toBe("policy-v1");
});
