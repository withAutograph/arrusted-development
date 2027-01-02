"use server";
import { revalidatePath } from "next/cache";
import type { DataModel } from "arrusted/data";
import {
  applyRecordImport,
  prepareRecordImport,
  previewMappedImport,
  WorkSessionToolInputError,
  type RecordImport,
} from "arrusted/import/server";
import type { DataImporterPreviewPayload, DataImporterPreviewResult } from "arrusted/import/ui";
import { definition, withActionData } from "../../app/data/context";

const refusedImportMessages: Readonly<Record<string, string>> = {
  active_schema_missing: "The record schema is unavailable. Reload before previewing again.",
  authorization_denied:
    "You do not have permission to complete this import. Check your access before trying again.",
  constraint_violation:
    "A record violates an app rule. Correct the record values and preview again.",
  contract_validation_failed: "Check for missing or invalid record values and preview again.",
  idempotency_conflict: "This request ID has already been used for a different save.",
  immutable_field: "A value cannot be changed after creation. Remove that edit and preview again.",
  lookup_alias_collision: "A lookup alias conflicts. Check the lookup values and preview again.",
  lookup_alias_reserved: "A lookup alias is reserved. Choose another value and preview again.",
  record_key_conflict: "A record identifier is already in use. Check the rows and preview again.",
  record_target_missing:
    "A record or a related record is unavailable on the effective date. Check the rows and preview again.",
  schema_drift: "The record schema changed. Reload and preview the rows again.",
  stale_base: "A record changed after preview. Preview the rows again before saving.",
  stale_schema_revision: "The record schema changed. Reload and preview the rows again.",
  timeline_conflict:
    "A write conflicts with the record history. Check the dates and preview again.",
  unique_field_conflict: "A unique value is already in use. Correct the values and preview again.",
};

type RefusalDetail = { code?: string; path?: string; message?: string };

function refusalFieldLabels(
  modelId: string | undefined,
  code: string,
  details: readonly RefusalDetail[],
) {
  const model: DataModel | undefined = definition.models.find(
    (candidate) => candidate.id === modelId,
  );
  if (!model) return [];

  let fieldIds;
  if (code === "contract_validation_failed") {
    fieldIds = details.map(
      (detail) => /^writes\[\d+\]\.values\.([^.[\]]+)/u.exec(detail?.path ?? "")?.[1],
    );
  } else if (
    details.some(
      (detail) => detail?.code === code && detail.path === "model" && detail.message === model.id,
    )
  ) {
    fieldIds = details
      .filter((detail) => detail?.code === code && detail.path === "field")
      .map((detail) => detail.message);
  } else {
    return [];
  }

  return model.fields
    .filter((field) => fieldIds.includes(field.id))
    .map((field) => (typeof field.label === "string" ? field.label : field.name));
}

function validationFailure(
  error: unknown,
  modelId: string | undefined,
): { error: string; stale?: true } | undefined {
  if (error instanceof WorkSessionToolInputError) {
    return { error: error.message };
  }
  if (error && typeof error === "object" && "envelope" in error) {
    const envelope = error.envelope as { code?: string; details?: RefusalDetail[] } | undefined;
    const code = envelope?.code;
    if (code === "version_conflict" || code === "tombstoned_record") {
      return {
        stale: true,
        error:
          "A record changed or was deleted after preview. Preview the rows again before saving.",
      };
    }
    if (typeof code === "string" && Object.hasOwn(refusedImportMessages, code)) {
      const message = refusedImportMessages[code]!;
      const labels = Array.isArray(envelope?.details)
        ? refusalFieldLabels(modelId, code, envelope.details)
        : [];
      return { error: labels.length ? `Check ${labels.join(", ")}. ${message}` : message };
    }
  }
  return undefined;
}

export async function previewRecords(input: RecordImport, mode: "mainline" | "draft") {
  if (mode !== "mainline" && mode !== "draft") throw new Error("Choose how to save the records.");
  return withActionData(async (context) => {
    let prepared;
    try {
      prepared = prepareRecordImport(definition, input);
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Check the record values." };
    }
    try {
      const result = await applyRecordImport(definition, context, prepared.input, {
        preview: true,
        mode,
      });
      return result;
    } catch (error) {
      const failed = validationFailure(error, prepared.input.model);
      if (failed) return failed;
      throw error;
    }
  });
}

export async function saveRecords(
  input: RecordImport,
  mode: "mainline" | "draft",
  schemaRevisionId: string,
) {
  if (
    (mode !== "mainline" && mode !== "draft") ||
    typeof schemaRevisionId !== "string" ||
    !/^\d+$/.test(schemaRevisionId)
  )
    throw new Error("Preview the records before saving.");
  let receipt;
  try {
    receipt = await withActionData((context) =>
      applyRecordImport(definition, context, input, { mode, schemaRevisionId }),
    );
  } catch (error) {
    const failed = validationFailure(error, input?.model);
    if (failed) return failed;
    throw new Error("Could not confirm the save.", { cause: error });
  }
  revalidatePath("/", "layout");
  return receipt;
}

export async function previewMappedCsvRecords(
  payload: DataImporterPreviewPayload,
): Promise<DataImporterPreviewResult> {
  if (payload.mode !== "mainline" && payload.mode !== "draft") {
    return { ok: false, error: "Choose how to save the records." };
  }
  return withActionData(async (context) => {
    try {
      const result = await previewMappedImport(definition, context, {
        mapping: payload.mapping,
        rows: payload.rows,
        asOf: payload.asOf,
        mode: payload.mode,
      });
      if (!result.ok) {
        return {
          ok: false as const,
          error: result.transform.issues[0]?.message ?? "Check the column mapping.",
          issues: result.transform.issues,
        };
      }
      return {
        ok: true as const,
        schemaRevisionId: result.preview.schemaRevisionId,
        rows: result.preview.previewRows,
        writeRowNumbers: result.preview.writeRowNumbers,
        frozenInput: result.preview.input,
        ...(result.resolvedLabels ? { resolvedLabels: result.resolvedLabels } : {}),
        ...(result.resolvedLabelsByDate
          ? { resolvedLabelsByDate: result.resolvedLabelsByDate }
          : {}),
      };
    } catch (error) {
      const failed = validationFailure(error, payload.mapping?.model);
      if (!failed) throw error;
      return { ok: false as const, error: failed.error };
    }
  });
}
