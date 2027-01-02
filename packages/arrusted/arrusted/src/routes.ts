import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  createDataClient,
  type DataDefinition,
  type DataField,
  type DataModel,
} from "../../../generated-app-runtime/data";
import type { AppActorBinding } from "../../../generated-app-runtime/actor-binding";
import { KernelFailure } from "../../../generated-app-runtime/postgres";
import type { GeneratedAppRuntime } from "../../../generated-app-runtime/server";
import type {
  AppliedChangeSet,
  ErrorEnvelope,
  Field,
  FieldType,
  FieldValue,
  RowVersionWrite,
  Schema,
  VisibleRecord,
} from "../../../contracts/index";
import { isValidIsoDate } from "../../../work-session-tools/import/mapping";
import {
  createLabelIndex,
  encodeCell,
  fieldHeader,
  modelLabel,
} from "../../../work-session-tools/labels";

const SHOWN_FIELD_TYPES = new Set<string>([
  "text",
  "number",
  "bool",
  "date",
  "datetime",
  "relation",
  "text_list",
  "known_aliases",
  "json",
  "pdf",
  "markdown",
  "enum",
  "iso_country",
  "iso_currency",
  "money_rate",
]);

export type SchemaAuthorizationGrant = {
  role: string;
  model: string;
  operations: readonly string[];
  record?: {
    kind: string;
    field?: string;
    membership_model?: string;
    membership_field?: string;
    actor_field?: string;
  };
  read_fields?: readonly string[];
  write_fields?: readonly string[];
};

type ArtifactMetadata = {
  changeTypes: Schema["change_types"];
  grants: readonly SchemaAuthorizationGrant[] | undefined;
};

function loadArtifactMetadata(releaseDirectory?: string): ArtifactMetadata | undefined {
  const dir = releaseDirectory ?? path.resolve(process.cwd(), ".generated/release");
  const artifactPath = path.join(dir, "app-artifact.json");
  if (!existsSync(artifactPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(artifactPath, "utf8")) as {
      schema?: {
        change_types?: Schema["change_types"];
        authorization?: { grants?: SchemaAuthorizationGrant[] };
      };
      extras?: {
        authorization_policy?: { grants?: SchemaAuthorizationGrant[] };
      };
    };
    const rawGrants =
      parsed.extras?.authorization_policy?.grants ?? parsed.schema?.authorization?.grants;
    return {
      changeTypes: Array.isArray(parsed.schema?.change_types) ? parsed.schema.change_types : [],
      grants: Array.isArray(rawGrants) ? rawGrants : undefined,
    };
  } catch {
    return undefined;
  }
}

function shownModelFields(model: DataModel): DataField[] {
  return model.fields.filter(
    (field) =>
      SHOWN_FIELD_TYPES.has(field.type) &&
      field.storage !== "custom" &&
      field.lifecycle !== "retired" &&
      !field.aliasOf,
  );
}

function readableFieldIds(
  grants: readonly SchemaAuthorizationGrant[],
  modelId: string,
): Set<string> | null {
  const matching = grants.filter(
    (grant) => grant.model === modelId && grant.operations.includes("read"),
  );
  if (matching.length === 0) return null;
  // A grid needs one projection across all visible rows. Grants that match
  // the same rows combine. Other columns must be readable in every group.
  const groups = new Map<string, Set<string>>();
  for (const grant of matching) {
    const predicate =
      !grant.record || grant.record.kind === "all"
        ? "all"
        : JSON.stringify(grant.record, Object.keys(grant.record).sort());
    const ids = groups.get(predicate) ?? new Set<string>();
    for (const fieldId of grant.read_fields ?? []) ids.add(fieldId);
    groups.set(predicate, ids);
  }
  const unconditional = groups.get("all");
  if (unconditional) return unconditional;
  const [first, ...rest] = groups.values();
  return new Set([...first!].filter((id) => rest.every((group) => group.has(id))));
}

export function gridSchema(
  definition: DataDefinition,
  options?: {
    appId?: string;
    customerId?: string;
    role?: string;
    grants?: readonly SchemaAuthorizationGrant[];
    changeTypes?: Schema["change_types"];
  },
): Schema {
  const policyEnabled = definition.capabilities?.authorization === true;
  const role = options?.role?.trim() || undefined;
  if (policyEnabled && (!role || options?.grants === undefined)) {
    throw new KernelFailure({
      code: "authorization_denied",
      message: "Policy-enabled schemas require role and resolved authorization grants.",
      details: [],
    });
  }
  return projectedSchema(
    definition,
    options,
    role ? options?.grants?.filter((grant) => grant.role === role) : undefined,
  );
}

function projectedSchema(
  definition: DataDefinition,
  options: Parameters<typeof gridSchema>[1],
  grants: readonly SchemaAuthorizationGrant[] | undefined,
): Schema {
  const models: Schema["models"] = [];

  for (const model of definition.models) {
    const readableIds = grants ? readableFieldIds(grants, model.id) : undefined;
    if (readableIds === null || (readableIds && !readableIds.has("$id"))) continue;
    const fields = shownModelFields(model)
      .filter((field) => (readableIds ? readableIds.has(field.id) : true))
      .map((field): Field => ({
        id: field.id,
        label: fieldHeader(field),
        type: field.type as FieldType,
        required: field.required,
        ...(typeof field.target_model === "string" ? { target_model: field.target_model } : {}),
        ...(Array.isArray(field.option_set)
          ? {
              option_set: field.option_set.map((option) => ({
                id: option.id,
                label: typeof option.label === "string" ? option.label : option.id,
                ...(option.lifecycle === "active" || option.lifecycle === "retired"
                  ? { lifecycle: option.lifecycle }
                  : {}),
              })),
            }
          : {}),
      }));
    models.push({
      id: model.id,
      kind: model.kind === "lookup" ? "lookup" : "entity",
      ...(model.temporal ? { temporal: model.temporal } : {}),
      label: modelLabel(model),
      fields,
    });
  }

  return {
    app_id: options?.appId ?? "app",
    customer_id: options?.customerId ?? "default",
    version: definition.schemaVersion,
    change_types: options?.changeTypes ?? [],
    models,
  };
}

export function toVisibleRecord(
  definition: DataDefinition,
  model: DataModel,
  record: Record<string, unknown>,
  asOf: string,
): VisibleRecord {
  if (typeof record.id !== "string" || record.id.length === 0) {
    throw new KernelFailure({
      code: "authorization_denied",
      message: `Visible record for model '${model.id}' requires readable '$id'.`,
      details: [],
    });
  }
  const labels = createLabelIndex(definition);
  const values: Record<string, FieldValue> = {};
  for (const field of shownModelFields(model)) {
    const raw = record[field.name];
    if (raw === null || raw === undefined) continue;
    const encoded = encodeCell(labels, field, raw);
    if (encoded !== null) values[field.id] = encoded;
  }
  const effectiveStart =
    typeof record.effectiveStart === "string" && record.effectiveStart.length > 0
      ? record.effectiveStart
      : asOf;
  return {
    record_id: record.id,
    ...(typeof record.$version === "string" ? { version_id: record.$version } : {}),
    effective_start: effectiveStart,
    values,
    custom_fields: [],
  };
}

function deterministicCreateUuid(
  appId: string,
  customerId: string,
  idempotencyKey: string,
  writeIndex: number,
): string {
  const hex = createHash("sha256")
    .update(JSON.stringify([appId, customerId, idempotencyKey, writeIndex]))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function errorResponse(error: unknown): Response {
  if (error instanceof KernelFailure) {
    const code = error.envelope.code;
    const status =
      code === "authorization_denied" || code === "forbidden"
        ? 403
        : code === "record_target_missing"
          ? 404
          : code === "version_conflict" || code === "unique_field_conflict"
            ? 409
            : 400;
    return Response.json(error.envelope, { status });
  }
  if (error && typeof error === "object" && "status" in error) {
    const errRecord = error as Record<string, unknown>;
    if (
      (errRecord.status === 401 || errRecord.status === 403) &&
      (errRecord.code === "auth_required" || errRecord.code === "app_access_required")
    ) {
      const status = errRecord.status;
      const code = errRecord.code;
      const message =
        error instanceof Error && error.message
          ? error.message
          : status === 403
            ? "An active membership is required."
            : "Authentication required";
      const envelope: ErrorEnvelope = { code, message, details: [] };
      return Response.json(envelope, { status });
    }
  }
  if (error instanceof SyntaxError) {
    const envelope: ErrorEnvelope = {
      code: "bad_request",
      message: "Invalid JSON request body.",
      details: [],
    };
    return Response.json(envelope, { status: 400 });
  }
  const envelope: ErrorEnvelope = {
    code: "internal_error",
    message: "Request failed",
    details: [],
  };
  return Response.json(envelope, { status: 500 });
}

export type AppRoutesConfig = {
  runtime: GeneratedAppRuntime;
  definition: DataDefinition;
  session: (headers: Headers) => Promise<{ actorId: string; customerId: string }>;
  /** Canonical public app origin (e.g. https://crm.example.com) allowed on /api/apply CSRF checks; falls back to BETTER_AUTH_URL and request.url origin. */
  origin?: string;
  releaseDirectory?: string;
  /** Limit the page to this role’s columns. Defaults to the signed-in person’s current roles. */
  role?: string;
  grants?: readonly SchemaAuthorizationGrant[];
  /** Maximum records returned by recordsGET in a single request (default: 5000). */
  maxRecords?: number;
};

const DEFAULT_MAX_RECORDS = 5_000;

export function createAppRoutes(config: AppRoutesConfig) {
  const maxRecords = config.maxRecords ?? DEFAULT_MAX_RECORDS;
  if (!Number.isInteger(maxRecords) || maxRecords < 1) {
    throw new Error("App routes maxRecords must be a positive integer.");
  }
  let configuredOrigin: string | undefined;
  if (config.origin !== undefined) {
    const trimmedOrigin = config.origin.trim();
    if (!trimmedOrigin) {
      throw new Error("App routes origin must be a valid HTTP(S) origin.");
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmedOrigin);
    } catch {
      throw new Error("App routes origin must be a valid HTTP(S) origin.");
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.origin !== trimmedOrigin
    ) {
      throw new Error(
        "App routes origin must be an exact HTTP(S) origin without path, query, or hash.",
      );
    }
    configuredOrigin = parsed.origin;
  }
  const policyEnabled = config.definition.capabilities?.authorization === true;
  const role =
    config.role?.trim() || (!policyEnabled && process.env.APP_KERNEL_ROLE?.trim()) || undefined;
  const artifactMeta = loadArtifactMetadata(config.releaseDirectory);
  const resolvedGrants = config.grants ?? artifactMeta?.grants;
  const staticChangeTypeIds =
    (config.definition as { staticIds?: { changeTypes?: readonly string[] } }).staticIds
      ?.changeTypes ?? [];
  const declaredChangeTypeIds = new Set([
    ...(artifactMeta?.changeTypes ?? []).map((changeType) => changeType.id),
    ...staticChangeTypeIds,
  ]);

  const readContext = (actorId: string) =>
    config.runtime.dataContext({
      actorId,
      sourceKind: "human",
      authorize: async () => {},
    });

  async function pageGrants(context: ReturnType<typeof readContext>) {
    const limit = role ? resolvedGrants?.filter((grant) => grant.role === role) : undefined;
    if (!policyEnabled) return limit;
    if (resolvedGrants === undefined) {
      throw new KernelFailure({
        code: "authorization_denied",
        message: "Policy-enabled schemas require resolved authorization grants.",
        details: [],
      });
    }
    if (!resolvedGrants.length) return [];

    // Re-read membership for each request. APP_KERNEL_ROLE is a provisioning default.
    const candidates = new Set(
      resolvedGrants
        .filter((grant) => grant.operations.includes("read"))
        .map((grant) => grant.role),
    );
    return context.transaction(async (db) => {
      const active = new Set<string>();
      for (const candidate of candidates) {
        const binding = (await db.call("kernel_read_actor_binding", {
          role: candidate,
        })) as AppActorBinding | null;
        if (binding?.active && binding.role === candidate) active.add(candidate);
      }
      if (!active.size) {
        throw new KernelFailure({
          code: "authorization_denied",
          message: "An active role with read access is required.",
          details: [],
        });
      }
      const current = resolvedGrants.filter((grant) => active.has(grant.role));
      if (!limit) return current;
      // A page can cap the available columns, even for people with a different role.
      return limit.map((grant) => {
        const readable = readableFieldIds(current, grant.model);
        return {
          ...grant,
          read_fields: grant.read_fields?.filter((id) => readable?.has(id)) ?? [],
        };
      });
    });
  }

  const selectForModel = (
    model: DataModel,
    grants: readonly SchemaAuthorizationGrant[] | undefined,
  ): string[] | undefined => {
    if (!grants) return undefined;
    const readableIds = readableFieldIds(grants, model.id);
    if (readableIds === null || !readableIds.has("$id")) {
      throw new KernelFailure({
        code: "authorization_denied",
        message: "Read is not authorized by the current grants",
        details: [
          {
            path: "grants",
            code: "grant_not_authorized",
            message:
              readableIds === null
                ? `no applicable authorization grant permits reading model '${model.id}'`
                : `read grant on model '${model.id}' must include '$id'`,
          },
        ],
      });
    }
    const select: string[] = ["id"];
    if (
      readableIds.has("$version") &&
      config.definition.capabilities?.versionPreconditions === true
    ) {
      select.push("$version");
    }
    for (const field of shownModelFields(model)) {
      if (readableIds.has(field.id)) select.push(field.name);
    }
    return select;
  };

  return {
    async schemaActiveGET(request: Request): Promise<Response> {
      try {
        const { actorId, customerId } = await config.session(request.headers);
        if (customerId !== config.runtime.customerId) {
          return Response.json(
            { code: "forbidden", message: "Organization scope mismatch.", details: [] },
            { status: 403 },
          );
        }
        const schema = projectedSchema(
          config.definition,
          {
            appId: config.runtime.appId,
            customerId: config.runtime.customerId,
            ...(artifactMeta?.changeTypes ? { changeTypes: artifactMeta.changeTypes } : {}),
          },
          await pageGrants(readContext(actorId)),
        );
        return Response.json({ schema });
      } catch (error) {
        return errorResponse(error);
      }
    },

    async recordsGET(request: Request): Promise<Response> {
      try {
        const { actorId, customerId } = await config.session(request.headers);
        if (customerId !== config.runtime.customerId) {
          return Response.json(
            { code: "forbidden", message: "Organization scope mismatch.", details: [] },
            { status: 403 },
          );
        }
        const url = new URL(request.url);
        const modelId = url.searchParams.get("model_id")?.trim() ?? "";
        const asOf = url.searchParams.get("as_of")?.trim() ?? "";
        if (!modelId || !isValidIsoDate(asOf)) {
          return Response.json(
            {
              code: "contract_validation_failed",
              message: "Provide a model_id and a valid calendar date for as_of (YYYY-MM-DD).",
              details: [],
            },
            { status: 400 },
          );
        }
        const limitParam = url.searchParams.get("limit");
        let effectiveLimit = maxRecords;
        if (limitParam !== null) {
          if (!/^\d+$/.test(limitParam)) {
            return Response.json(
              {
                code: "contract_validation_failed",
                message: "Query parameter limit must be a positive integer.",
                details: [],
              },
              { status: 400 },
            );
          }
          const parsedLimit = Number.parseInt(limitParam, 10);
          if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
            return Response.json(
              {
                code: "contract_validation_failed",
                message: "Query parameter limit must be a positive integer.",
                details: [],
              },
              { status: 400 },
            );
          }
          effectiveLimit = Math.min(parsedLimit, maxRecords);
        }
        const model = config.definition.models.find((candidate) => candidate.id === modelId);
        if (!model) {
          return Response.json(
            {
              code: "record_target_missing",
              message: `Model '${modelId}' is not declared in active schema.`,
              details: [],
            },
            { status: 404 },
          );
        }
        const context = readContext(actorId);
        const client = createDataClient(config.definition, context) as Record<
          string,
          {
            list: (input: {
              asOf: string;
              select?: readonly string[];
              where?: readonly { field: string; op: "gt"; value: string }[];
              limit?: number;
            }) => Promise<unknown[]>;
          }
        >;
        const { rows, truncated } = await context.requestTransaction(async () => {
          const select = selectForModel(model, await pageGrants(context));
          const collected: Record<string, unknown>[] = [];
          let afterId: string | undefined;
          const pageSize = 100;
          let hasMore = false;
          while (collected.length <= effectiveLimit) {
            const remaining = effectiveLimit - collected.length;
            const requestLimit = Math.min(pageSize, remaining + 1);
            const page = (await client[model.name]!.list({
              asOf,
              ...(select ? { select } : {}),
              ...(afterId ? { where: [{ field: "id", op: "gt", value: afterId }] } : {}),
              limit: requestLimit,
            })) as Record<string, unknown>[];
            if (page.length > remaining) {
              if (remaining > 0) {
                collected.push(...page.slice(0, remaining));
              }
              hasMore = true;
              break;
            }
            if (remaining === 0) break;
            collected.push(...page);
            if (page.length < requestLimit) break;
            const tailId = page[page.length - 1]?.id;
            if (typeof tailId !== "string" || !tailId) break;
            afterId = tailId;
          }
          return { rows: collected, truncated: hasMore };
        });
        const visible = rows.map((row) => toVisibleRecord(config.definition, model, row, asOf));
        const body =
          url.searchParams.get("include_truncation") === "true"
            ? { records: visible, truncated }
            : visible;
        return Response.json(body, {
          headers: truncated ? { "X-Arrusted-Truncated": "true" } : undefined,
        });
      } catch (error) {
        return errorResponse(error);
      }
    },

    async applyPOST(request: Request): Promise<Response> {
      try {
        const originHeader = request.headers.get("origin");
        if (originHeader !== null || request.headers.has("cookie")) {
          if (!originHeader) {
            return Response.json(
              {
                code: "forbidden",
                message: "Origin header is required for cookie-authenticated mutations.",
                details: [],
              },
              { status: 403 },
            );
          }
          const allowedOrigins = new Set<string>([new URL(request.url).origin]);
          if (configuredOrigin) {
            allowedOrigins.add(configuredOrigin);
          }
          const envOrigin = process.env.BETTER_AUTH_URL?.trim();
          if (envOrigin) {
            try {
              allowedOrigins.add(new URL(envOrigin).origin);
            } catch {
              // Ignore malformed optional env origin; request.url and configured origin still apply.
            }
          }
          let parsedOrigin: string | undefined;
          try {
            parsedOrigin = new URL(originHeader).origin;
          } catch {
            parsedOrigin = undefined;
          }
          if (!parsedOrigin || !allowedOrigins.has(parsedOrigin)) {
            return Response.json(
              { code: "forbidden", message: "Cross-origin mutation rejected.", details: [] },
              { status: 403 },
            );
          }
        }
        const { actorId, customerId } = await config.session(request.headers);
        if (customerId !== config.runtime.customerId) {
          return Response.json(
            { code: "forbidden", message: "Organization scope mismatch.", details: [] },
            { status: 403 },
          );
        }
        const body = (await request.json()) as {
          idempotency_key?: unknown;
          mode?: unknown;
          dry_run?: unknown;
          schema_revision_id?: unknown;
          change_type_id?: unknown;
          notes?: unknown;
          writes?: unknown;
        };
        const dryRunParam = new URL(request.url).searchParams.get("dry_run");
        if (
          (dryRunParam !== null && dryRunParam !== "false" && dryRunParam !== "0") ||
          (body && typeof body === "object" && body.dry_run !== undefined && body.dry_run !== false)
        ) {
          return Response.json(
            {
              code: "unsupported_capability",
              message: "dry_run is not supported on /api/apply in arrusted.",
              details: [],
            },
            { status: 400 },
          );
        }
        if (
          body &&
          typeof body === "object" &&
          body.mode !== undefined &&
          body.mode !== "mainline"
        ) {
          return Response.json(
            {
              code: "unsupported_capability",
              message: "Only mode='mainline' is supported on /api/apply in arrusted.",
              details: [],
            },
            { status: 400 },
          );
        }
        if (
          !body ||
          typeof body !== "object" ||
          typeof body.idempotency_key !== "string" ||
          !body.idempotency_key.trim() ||
          !Array.isArray(body.writes) ||
          body.writes.length === 0 ||
          body.writes.some((write) => !write || typeof write !== "object" || Array.isArray(write))
        ) {
          return Response.json(
            {
              code: "contract_validation_failed",
              message: "Apply payload requires a non-empty idempotency_key and writes array.",
              details: [],
            },
            { status: 400 },
          );
        }
        const idempotencyKey = body.idempotency_key.trim();
        const schemaRevisionId =
          typeof body.schema_revision_id === "string" && body.schema_revision_id.trim().length > 0
            ? body.schema_revision_id.trim()
            : undefined;
        const writes = (body.writes as RowVersionWrite[]).map((write, index) => {
          if (!write.record_key && !write.new_record_id) {
            return {
              ...write,
              new_record_id: deterministicCreateUuid(
                config.runtime.appId,
                config.runtime.customerId,
                idempotencyKey,
                index,
              ),
            };
          }
          return write;
        });
        const changeTypeId =
          typeof body.change_type_id === "string" && declaredChangeTypeIds.has(body.change_type_id)
            ? body.change_type_id
            : undefined;
        const notes =
          typeof body.notes === "string" && body.notes.trim().length > 0 ? body.notes : undefined;

        const context = config.runtime.dataContext({
          actorId,
          sourceKind: "human",
          authorize: async () => {},
        });
        const applied = await context.transaction(async (db) => {
          await db.lockSchemaActivation?.();
          return (await db.call("kernel_apply_change_set", {
            actor_id: actorId,
            source_kind: "human",
            idempotency_key: idempotencyKey,
            mode: "mainline",
            ...(schemaRevisionId ? { schema_revision_id: schemaRevisionId } : {}),
            ...(changeTypeId ? { change_type_id: changeTypeId } : {}),
            ...(notes ? { notes } : {}),
            writes,
          })) as AppliedChangeSet;
        });
        return Response.json(applied);
      } catch (error) {
        return errorResponse(error);
      }
    },
  };
}
