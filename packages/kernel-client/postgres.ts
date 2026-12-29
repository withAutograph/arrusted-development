import type {
  AppId,
  AppliedChangeSet,
  ApplyChangeSet,
  CustomerId,
  ActiveSchemaRevision,
  ChangeSetDiff,
  ChangeSetDiffRequest,
  RecentActivityEntry,
  RecentActivityRequest,
  VisibleRecord,
} from "../contracts/index";

export type KernelFailureEnvelope = {
  code: string;
  message: string;
  details?: readonly {
    code: string;
    message: string;
    path?: string;
    model_id?: string;
    record_id?: string;
    observed_order?: number;
    deleted?: boolean;
  }[];
};

export type KernelConstraintViolation = {
  readonly modelId: string;
  readonly constraintId: string;
  readonly fieldIds: readonly string[];
};

function formatKernelFailureMessage(envelope: KernelFailureEnvelope): string {
  const headline = typeof envelope?.message === "string" ? envelope.message : "";
  if (!Array.isArray(envelope?.details) || envelope.details.length === 0) return headline;
  const first = envelope.details[0];
  if (!first || typeof first !== "object" || typeof first.message !== "string") return headline;
  const detail = first.message.trim();
  if (!detail || detail === headline) return headline;
  const path = typeof first.path === "string" ? first.path.trim() : "";
  if (!headline) return path ? `${path}: ${detail}` : detail;
  return path ? `${headline} (${path}): ${detail}` : `${headline}: ${detail}`;
}
/** A canonical negative envelope, distinct from transport failure. */
export class KernelFailure extends Error {
  constructor(public readonly envelope: KernelFailureEnvelope) {
    super(formatKernelFailureMessage(envelope));
  }

  /** Schema identifiers from the canonical detail paths, in lexical field ID order. */
  get constraintViolation(): KernelConstraintViolation | undefined {
    const envelope = this.envelope;
    if (
      !envelope ||
      typeof envelope !== "object" ||
      Array.isArray(envelope) ||
      envelope.code !== "constraint_violation" ||
      typeof envelope.message !== "string" ||
      !Array.isArray(envelope.details)
    )
      return undefined;

    let modelId: string | undefined;
    let constraintId: string | undefined;
    const fieldIds = new Set<string>();
    for (const detail of envelope.details) {
      if (
        !detail ||
        typeof detail !== "object" ||
        typeof detail.path !== "string" ||
        typeof detail.code !== "string" ||
        typeof detail.message !== "string"
      )
        return undefined;
      const { path, code, message: id } = detail;
      if (path !== "model" && path !== "constraint" && path !== "field") continue;
      if (code !== envelope.code || !id.trim()) return undefined;
      if (path === "model") {
        if (modelId !== undefined) return undefined;
        modelId = id;
      } else if (path === "constraint") {
        if (constraintId !== undefined) return undefined;
        constraintId = id;
      } else {
        if (fieldIds.has(id)) return undefined;
        fieldIds.add(id);
      }
    }
    if (modelId === undefined || constraintId === undefined) return undefined;
    return { modelId, constraintId, fieldIds: [...fieldIds].sort() };
  }
}
export type QueryPort = {
  query(text: string, values?: unknown[]): Promise<{ rows: { result: unknown }[] }>;
};
export type KernelScope = { app_id: AppId; customer_id: CustomerId };
export type VisibleRecordsRequest = KernelScope & {
  model_id: string;
  as_of: string;
  record_ids?: string[];
};
export type CanonicalDryRunResult = { alreadyApplied: boolean };
/** Generated dry-run receipts use negative synthetic IDs; positive IDs are exact replays.
 * Normalize that canonical protocol here so consumers do not interpret ID conventions.
 */
export function canonicalDryRunResult(receipt: AppliedChangeSet): CanonicalDryRunResult {
  if (!Number.isSafeInteger(receipt?.id) || receipt.id === 0)
    throw new Error("Canonical dry-run receipt is missing or invalid");
  return { alreadyApplied: receipt.id > 0 };
}
export type CanonicalKernelOperations = {
  readVisibleRecords(request: VisibleRecordsRequest): Promise<VisibleRecord[]>;
  validateChangeSetDryRun(request: ApplyChangeSet): Promise<CanonicalDryRunResult>;
  applyChangeSet(request: ApplyChangeSet): Promise<AppliedChangeSet>;
  recentActivity(request: RecentActivityRequest): Promise<RecentActivityEntry[]>;
  changeSetDiff(request: ChangeSetDiffRequest): Promise<ChangeSetDiff>;
};

/** Transport only: generated kernel entrypoints retain validation, isolation, and replay authority. */
export async function kernelCall<T>(
  db: QueryPort,
  operation: string,
  request: unknown,
): Promise<T> {
  if (!/^kernel_[a-z_]+$/.test(operation)) throw new Error("Invalid generated entrypoint");
  const result = await db.query(
    `with response as materialized (select ${operation}($1::jsonb) as value)
    select case when value #> '{data,schema_revision_id}' is not null
      then jsonb_set(value, '{data,schema_revision_id}', to_jsonb(value #>> '{data,schema_revision_id}'))
      else value end as result from response`,
    [JSON.stringify(request)],
  );
  const envelope = result.rows[0]?.result as { ok: boolean; error: KernelFailureEnvelope; data: T };
  if (!envelope || typeof envelope.ok !== "boolean") throw new Error("Invalid kernel response");
  if (!envelope.ok) throw new KernelFailure(envelope.error);
  return envelope.data;
}

export function createPostgresKernelClient(db: QueryPort): CanonicalKernelOperations & {
  readActiveSchemaRevision(scope: KernelScope): Promise<ActiveSchemaRevision>;
} {
  return {
    readActiveSchemaRevision: (scope) =>
      kernelCall(db, "kernel_read_active_schema_revision", scope),
    readVisibleRecords: (request) => kernelCall(db, "kernel_read_visible_records", request),
    validateChangeSetDryRun: async (request) =>
      canonicalDryRunResult(
        await kernelCall<AppliedChangeSet>(db, "kernel_validate_change_set_dry_run", request),
      ),
    applyChangeSet: (request) => kernelCall(db, "kernel_apply_change_set", request),
    recentActivity: (request) => kernelCall(db, "kernel_recent_activity", request),
    changeSetDiff: (request) => kernelCall(db, "kernel_change_set_diff", request),
  };
}
