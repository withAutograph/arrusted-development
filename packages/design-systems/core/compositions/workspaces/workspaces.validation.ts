import { validateChartSpec, validateKpiStripSpec } from "../Charts.validation";
import { validateDataTableSpec } from "../DataTable.validation";
import { validatePageSectionList } from "../PageSections";
import { validateRecordDetailSpec } from "../RecordDetailPanel.validation";
import { optionalString, requireArray, requireObject, requireString } from "../spec";
import { assertUniqueIds, optionalTone, rejectUnknownKeys } from "../validation-helpers";
import type { DashboardChartSpec, DashboardWorkspaceSpec } from "./DashboardWorkspace";
import type { ListWorkspaceSpec, WorkspaceEmptyStateSpec } from "./ListWorkspace";
import type { ReviewQueueItemSpec, ReviewWorkspaceSpec } from "./ReviewWorkspace";

export function validateListWorkspaceSpec(value: unknown): ListWorkspaceSpec {
  const object = requireObject(value, "list_workspace.config");
  rejectUnknownKeys(
    object,
    ["title", "description", "table", "emptyState"],
    "list_workspace.config",
  );
  return {
    title: requireString(object.title, "list_workspace.title"),
    description: optionalString(object.description, "list_workspace.description"),
    table: validateDataTableSpec(object.table),
    emptyState: validateEmptyState(object.emptyState, "list_workspace.emptyState"),
  };
}

export function validateReviewWorkspaceSpec(value: unknown): ReviewWorkspaceSpec {
  const object = requireObject(value, "review_workspace.config");
  rejectUnknownKeys(
    object,
    ["title", "description", "queueLabel", "queue", "selectedItemId", "detail", "emptyState"],
    "review_workspace.config",
  );
  const queue = requireArray(object.queue, "review_workspace.queue", validateQueueItem);
  const selectedItemId = optionalString(object.selectedItemId, "review_workspace.selectedItemId");
  assertUniqueIds(queue, "review_workspace.queue");
  if (queue.length && !selectedItemId) {
    throw new Error("review_workspace.selectedItemId is required when the queue has items");
  }
  if (selectedItemId && !queue.some((item) => item.id === selectedItemId)) {
    throw new Error("review_workspace.selectedItemId must match a queue item");
  }
  return {
    title: requireString(object.title, "review_workspace.title"),
    description: optionalString(object.description, "review_workspace.description"),
    queueLabel: optionalString(object.queueLabel, "review_workspace.queueLabel"),
    queue,
    selectedItemId,
    detail: validateRecordDetailSpec(object.detail),
    emptyState: validateEmptyState(object.emptyState, "review_workspace.emptyState"),
  };
}

export function validateDashboardWorkspaceSpec(value: unknown): DashboardWorkspaceSpec {
  const object = requireObject(value, "dashboard_workspace.config");
  rejectUnknownKeys(
    object,
    ["title", "description", "kpis", "charts", "table", "sections", "emptyState"],
    "dashboard_workspace.config",
  );
  const charts =
    object.charts === undefined
      ? undefined
      : requireArray(object.charts, "dashboard_workspace.charts", validateDashboardChart);
  const sections =
    object.sections === undefined
      ? undefined
      : validatePageSectionList(object.sections, "dashboard_workspace.sections");
  assertUniqueIds(charts ?? [], "dashboard_workspace.charts");
  assertUniqueIds([...(charts ?? []), ...(sections ?? [])], "dashboard_workspace.sections");
  return {
    title: requireString(object.title, "dashboard_workspace.title"),
    description: optionalString(object.description, "dashboard_workspace.description"),
    kpis: object.kpis === undefined ? undefined : validateKpiStripSpec(object.kpis),
    charts,
    table: object.table === undefined ? undefined : validateDataTableSpec(object.table),
    sections,
    emptyState: validateEmptyState(object.emptyState, "dashboard_workspace.emptyState"),
  };
}

const REVIEW_BUCKETS = new Set(["needs_you", "in_progress", "closed"]);
const REVIEW_PRIORITIES = new Set(["high", "medium", "low"]);

function validateQueueItem(value: unknown, index: number): ReviewQueueItemSpec {
  const path = `review_workspace.queue[${index}]`;
  const object = requireObject(value, path);
  rejectUnknownKeys(
    object,
    ["id", "label", "description", "status", "bucket", "priority", "author", "updatedAt", "impact"],
    path,
  );
  const bucket = optionalString(object.bucket, `${path}.bucket`);
  if (bucket !== undefined && !REVIEW_BUCKETS.has(bucket)) {
    throw new Error(`${path}.bucket must be one of needs_you, in_progress, closed`);
  }
  const priority = optionalString(object.priority, `${path}.priority`);
  if (priority !== undefined && !REVIEW_PRIORITIES.has(priority)) {
    throw new Error(`${path}.priority must be one of high, medium, low`);
  }
  return {
    id: requireString(object.id, `${path}.id`),
    label: requireString(object.label, `${path}.label`),
    description: optionalString(object.description, `${path}.description`),
    status: validateStatus(object.status, `${path}.status`),
    bucket: bucket as ReviewQueueItemSpec["bucket"],
    priority: priority as ReviewQueueItemSpec["priority"],
    author: optionalString(object.author, `${path}.author`),
    updatedAt: optionalString(object.updatedAt, `${path}.updatedAt`),
    impact: optionalString(object.impact, `${path}.impact`),
  };
}

function validateStatus(value: unknown, path: string): ReviewQueueItemSpec["status"] {
  if (value === undefined) return undefined;
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["label", "tone"], path);
  return {
    label: requireString(object.label, `${path}.label`),
    tone: optionalTone(object.tone, `${path}.tone`),
  };
}

function validateDashboardChart(value: unknown, index: number): DashboardChartSpec {
  const path = `dashboard_workspace.charts[${index}]`;
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["id", "title", "description", "chart"], path);
  return {
    id: requireString(object.id, `${path}.id`),
    title: optionalString(object.title, `${path}.title`),
    description: optionalString(object.description, `${path}.description`),
    chart: validateChartSpec(object.chart),
  };
}

function validateEmptyState(value: unknown, path: string): WorkspaceEmptyStateSpec | undefined {
  if (value === undefined) return undefined;
  const object = requireObject(value, path);
  rejectUnknownKeys(object, ["title", "description"], path);
  return {
    title: requireString(object.title, `${path}.title`),
    description: optionalString(object.description, `${path}.description`),
  };
}
