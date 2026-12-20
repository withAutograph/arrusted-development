"use server";
import { revalidatePath } from "next/cache";
import {
  applyRecordImport,
  prepareRecordImport,
  previewMappedImport,
  WorkSessionToolInputError,
  type RecordImport,
} from "arrusted/import/server";
import type { DataImporterPreviewPayload, DataImporterPreviewResult } from "arrusted/import/ui";
import { definition, withActionData } from "../../app/data/canvas";

function validationFailure(error: unknown): { error: string; stale?: true } {
  if (error instanceof WorkSessionToolInputError) {
    return { error: error.message };
  }
  if (error && typeof error === "object" && "envelope" in error) {
    const envelope = error.envelope as {
      code?: string;
      message?: string;
      details?: { message?: string }[];
    };
    if (envelope.code === "version_conflict" || envelope.code === "tombstoned_record") {
      return {
        stale: true,
        error:
          "A record changed or was deleted after preview. Preview the rows again before saving.",
      };
    }
    if (envelope.code === "authorization_denied") {
      return {
        error:
          "You do not have permission to complete this import. Check your access before trying again.",
      };
    }
    if (envelope.code === "idempotency_conflict") {
      return { error: "This request ID has already been used for a different save." };
    }
    if (
      [
        "contract_validation_failed",
        "record_target_missing",
        "schema_drift",
        "stale_base",
        "unique_field_conflict",
      ].includes(envelope.code ?? "")
    ) {
      return {
        error:
          [envelope.message, ...(envelope.details ?? []).map((detail) => detail.message)]
            .filter(Boolean)
            .join(" ") || "Check the record values and preview again.",
      };
    }
  }
  throw error;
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
      return validationFailure(error);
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
    return validationFailure(error);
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
        rows: result.preview.input.rows,
        frozenInput: result.preview.input,
        ...(result.resolvedLabels ? { resolvedLabels: result.resolvedLabels } : {}),
      };
    } catch (error) {
      const failed = validationFailure(error);
      return { ok: false as const, error: failed.error };
    }
  });
}
