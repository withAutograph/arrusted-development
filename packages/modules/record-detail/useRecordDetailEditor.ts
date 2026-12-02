import { useCallback, useEffect, useRef, useState } from "react";

import type { RecordDetailValue } from "@autograph/compositions";

export type RecordDetailValues = Readonly<Record<string, RecordDetailValue>>;

export type RecordDetailFieldErrors = Readonly<Record<string, string>>;

export type RecordDetailEditorMode = "read" | "edit";

export type RecordDetailEditorStatus = "idle" | "saving" | "invalid" | "conflict" | "error";

export type RecordDetailSaveResult =
  | { status: "saved"; values: RecordDetailValues }
  | { status: "invalid"; fieldErrors: RecordDetailFieldErrors; message?: string }
  | { status: "conflict"; message: string }
  | { status: "error"; message: string };

export type UseRecordDetailEditorConfig = {
  recordKey: string;
  values: RecordDetailValues;
  onSave: (values: RecordDetailValues) => RecordDetailSaveResult | Promise<RecordDetailSaveResult>;
};

export type UseRecordDetailEditorResult = {
  mode: RecordDetailEditorMode;
  status: RecordDetailEditorStatus;
  values: RecordDetailValues;
  originalValues: RecordDetailValues;
  fieldErrors: RecordDetailFieldErrors;
  message?: string;
  isDirty: boolean;
  dirtyFieldIds: readonly string[];
  beginEdit: () => void;
  setValue: (fieldId: string, value: RecordDetailValue) => void;
  revertField: (fieldId: string) => void;
  revertAll: () => void;
  cancel: () => void;
  save: () => Promise<RecordDetailSaveResult>;
  clearOutcome: () => void;
};

type EditorSession = {
  recordKey: string;
  generation: number;
  mode: RecordDetailEditorMode;
  status: RecordDetailEditorStatus;
  latestValues: RecordDetailValues;
  inFlightStartSnapshot?: RecordDetailValues;
  inFlightObservedSnapshots?: readonly RecordDetailValues[];
  savedValuesAwaitingAcknowledgement?: {
    values: RecordDetailValues;
    previousSnapshots: readonly RecordDetailValues[];
  };
  originalValues: RecordDetailValues;
  draftValues: RecordDetailValues;
  fieldErrors: RecordDetailFieldErrors;
  message?: string;
};

const EMPTY_ERRORS: RecordDetailFieldErrors = Object.freeze({});

/**
 * Ephemeral controller for inspecting and editing one record's primitive fields.
 * Owns draft state, dirty tracking, save lifecycle, and session changes; the
 * host owns reads, permissions, schema mapping, persistence, and UI chrome.
 */
export function useRecordDetailEditor(
  config: UseRecordDetailEditorConfig,
): UseRecordDetailEditorResult {
  const { recordKey, values: controlledValues } = config;
  const [session, setSession] = useState<EditorSession>(() => freshSession(config));
  const sessionRef = useRef(session);
  const nextGenerationRef = useRef(session.generation);
  const onSaveRef = useRef(config.onSave);
  const inFlightByGenerationRef = useRef<Map<number, Promise<RecordDetailSaveResult>> | null>(null);

  const advance = useCallback((next: EditorSession) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  useEffect(() => {
    onSaveRef.current = config.onSave;
  }, [config.onSave]);

  useEffect(() => {
    let current = sessionRef.current;
    if (current.recordKey !== recordKey) {
      nextGenerationRef.current += 1;
      advance(freshSession({ recordKey, values: controlledValues }, nextGenerationRef.current));
      return;
    }

    if (current.savedValuesAwaitingAcknowledgement) {
      const acknowledgement = current.savedValuesAwaitingAcknowledgement;
      if (valuesEqual(acknowledgement.values, controlledValues)) {
        const values = copyValues(controlledValues);
        advance({
          ...current,
          savedValuesAwaitingAcknowledgement: undefined,
          ...(current.status === "saving"
            ? {
                inFlightObservedSnapshots: [...(current.inFlightObservedSnapshots ?? []), values],
              }
            : {}),
        });
        return;
      }
      if (acknowledgement.previousSnapshots.some((prev) => valuesEqual(prev, controlledValues))) {
        return;
      }
      current = { ...current, savedValuesAwaitingAcknowledgement: undefined };
    }

    if (valuesEqual(current.latestValues, controlledValues)) return;

    const values = copyValues(controlledValues);
    if (current.status === "saving") {
      const observed = current.inFlightObservedSnapshots ?? [];
      advance({
        ...current,
        latestValues: values,
        inFlightObservedSnapshots: [...observed, values],
      });
      return;
    }

    const dirtyIds = dirtyFieldIds(current.originalValues, current.draftValues);
    if (current.mode === "read" || dirtyIds.length === 0) {
      advance({
        ...current,
        status: "idle",
        latestValues: values,
        originalValues: values,
        draftValues: values,
        fieldErrors: EMPTY_ERRORS,
        message: undefined,
      });
      return;
    }

    advance({ ...current, latestValues: values });
  }, [advance, controlledValues, recordKey]);

  const beginEdit = useCallback(() => {
    const current = sessionRef.current;
    if (current.status === "saving" || current.mode === "edit") return;
    advance({
      ...current,
      mode: "edit",
      status: "idle",
      originalValues: copyValues(current.latestValues),
      draftValues: copyValues(current.latestValues),
      fieldErrors: EMPTY_ERRORS,
      message: undefined,
    });
  }, [advance]);

  const setValue = useCallback(
    (fieldId: string, value: RecordDetailValue) => {
      const current = sessionRef.current;
      if (current.mode !== "edit" || current.status === "saving") return;
      if (Object.is(current.draftValues[fieldId], value)) return;
      const fieldErrors = omitKey(current.fieldErrors, fieldId);
      advance(
        reconcileCleanDraft({
          ...current,
          status: "idle",
          draftValues: { ...current.draftValues, [fieldId]: value },
          fieldErrors,
          message: undefined,
        }),
      );
    },
    [advance],
  );

  const revertField = useCallback(
    (fieldId: string) => {
      const current = sessionRef.current;
      if (current.mode !== "edit" || current.status === "saving") return;
      const nextDraft = { ...current.draftValues };
      if (Object.hasOwn(current.originalValues, fieldId)) {
        nextDraft[fieldId] = current.originalValues[fieldId]!;
      } else {
        delete nextDraft[fieldId];
      }
      const fieldErrors = omitKey(current.fieldErrors, fieldId);
      advance(
        reconcileCleanDraft({
          ...current,
          status: "idle",
          draftValues: nextDraft,
          fieldErrors,
          message: undefined,
        }),
      );
    },
    [advance],
  );

  const revertAll = useCallback(() => {
    const current = sessionRef.current;
    if (current.mode !== "edit" || current.status === "saving") return;
    advance({
      ...current,
      status: "idle",
      originalValues: copyValues(current.latestValues),
      draftValues: copyValues(current.latestValues),
      fieldErrors: EMPTY_ERRORS,
      message: undefined,
    });
  }, [advance]);

  const cancel = useCallback(() => {
    const current = sessionRef.current;
    if (current.status === "saving") return;
    advance({
      ...current,
      mode: "read",
      status: "idle",
      originalValues: copyValues(current.latestValues),
      draftValues: copyValues(current.latestValues),
      fieldErrors: EMPTY_ERRORS,
      message: undefined,
    });
  }, [advance]);

  const save = useCallback((): Promise<RecordDetailSaveResult> => {
    const current = sessionRef.current;
    const inFlightByGeneration =
      inFlightByGenerationRef.current ??
      (inFlightByGenerationRef.current = new Map<number, Promise<RecordDetailSaveResult>>());
    const existingRequest = inFlightByGeneration.get(current.generation);
    if (existingRequest) return existingRequest;
    if (current.mode !== "edit") {
      return Promise.resolve({ status: "error", message: "Record detail is not in edit mode." });
    }

    const recordKey = current.recordKey;
    const generation = current.generation;
    const submittedValues = copyValues(current.draftValues);
    const submit = onSaveRef.current;
    advance({
      ...current,
      status: "saving",
      inFlightStartSnapshot: copyValues(current.latestValues),
      inFlightObservedSnapshots: [],
      fieldErrors: EMPTY_ERRORS,
      message: undefined,
    });

    const request = Promise.resolve()
      .then(() => submit(submittedValues))
      .catch((error: unknown): RecordDetailSaveResult => ({
        status: "error",
        message: errorMessage(error),
      }))
      .then((result) => {
        const live = sessionRef.current;
        if (live.recordKey !== recordKey || live.generation !== generation) return result;

        if (result.status === "saved") {
          const canonicalValues = copyValues(result.values);
          const observed = live.inFlightObservedSnapshots ?? [];
          const acknowledgedInFlight = observed.some((snapshot) =>
            valuesEqual(snapshot, canonicalValues),
          );
          const alreadyAcknowledged =
            acknowledgedInFlight ||
            (!live.savedValuesAwaitingAcknowledgement &&
              valuesEqual(live.latestValues, canonicalValues));
          const preSaveSnapshots: RecordDetailValues[] = [];
          if (!alreadyAcknowledged) {
            for (const snapshot of [
              ...(live.savedValuesAwaitingAcknowledgement?.previousSnapshots ?? []),
              ...(live.inFlightStartSnapshot ? [live.inFlightStartSnapshot] : []),
              ...observed,
              live.latestValues,
            ]) {
              if (
                !valuesEqual(snapshot, canonicalValues) &&
                !preSaveSnapshots.some((prev) => valuesEqual(prev, snapshot))
              ) {
                preSaveSnapshots.push(copyValues(snapshot));
              }
            }
          }
          const nextValues = acknowledgedInFlight ? copyValues(live.latestValues) : canonicalValues;
          advance({
            ...live,
            mode: "read",
            status: "idle",
            latestValues: nextValues,
            inFlightStartSnapshot: undefined,
            inFlightObservedSnapshots: undefined,
            savedValuesAwaitingAcknowledgement:
              alreadyAcknowledged || preSaveSnapshots.length === 0
                ? undefined
                : {
                    values: canonicalValues,
                    previousSnapshots: preSaveSnapshots,
                  },
            originalValues: nextValues,
            draftValues: nextValues,
            fieldErrors: EMPTY_ERRORS,
            message: undefined,
          });
          return result;
        }

        if (result.status === "invalid") {
          advance({
            ...live,
            status: "invalid",
            inFlightStartSnapshot: undefined,
            inFlightObservedSnapshots: undefined,
            fieldErrors: { ...result.fieldErrors },
            message: result.message,
          });
          return result;
        }

        advance({
          ...live,
          status: result.status,
          inFlightStartSnapshot: undefined,
          inFlightObservedSnapshots: undefined,
          fieldErrors: EMPTY_ERRORS,
          message: result.message,
        });
        return result;
      })
      .finally(() => {
        if (inFlightByGeneration.get(generation) === request) {
          inFlightByGeneration.delete(generation);
        }
      });

    inFlightByGeneration.set(generation, request);
    return request;
  }, [advance]);

  const clearOutcome = useCallback(() => {
    const current = sessionRef.current;
    if (current.status === "saving") return;
    advance({ ...current, status: "idle", fieldErrors: EMPTY_ERRORS, message: undefined });
  }, [advance]);

  const renderedSession =
    session.recordKey === recordKey
      ? session
      : freshSession({ recordKey, values: controlledValues });
  const changedFields = dirtyFieldIds(renderedSession.originalValues, renderedSession.draftValues);
  return {
    mode: renderedSession.mode,
    status: renderedSession.status,
    values: renderedSession.draftValues,
    originalValues: renderedSession.originalValues,
    fieldErrors: renderedSession.fieldErrors,
    message: renderedSession.message,
    isDirty: changedFields.length > 0,
    dirtyFieldIds: changedFields,
    beginEdit,
    setValue,
    revertField,
    revertAll,
    cancel,
    save,
    clearOutcome,
  };
}

function freshSession(
  config: Pick<UseRecordDetailEditorConfig, "recordKey" | "values">,
  generation = 0,
): EditorSession {
  const values = copyValues(config.values);
  return {
    recordKey: config.recordKey,
    generation,
    mode: "read",
    status: "idle",
    latestValues: values,
    originalValues: values,
    draftValues: values,
    fieldErrors: EMPTY_ERRORS,
  };
}

function reconcileCleanDraft(session: EditorSession): EditorSession {
  if (
    !valuesEqual(session.originalValues, session.draftValues) ||
    valuesEqual(session.originalValues, session.latestValues)
  ) {
    return session;
  }
  const values = copyValues(session.latestValues);
  return { ...session, originalValues: values, draftValues: values };
}

function copyValues(values: RecordDetailValues): RecordDetailValues {
  return { ...values };
}

function dirtyFieldIds(original: RecordDetailValues, draft: RecordDetailValues): string[] {
  const keys = new Set([...Object.keys(original), ...Object.keys(draft)]);
  return [...keys].filter((key) => !Object.is(original[key], draft[key])).sort();
}

function valuesEqual(left: RecordDetailValues, right: RecordDetailValues): boolean {
  return dirtyFieldIds(left, right).length === 0;
}

function omitKey(values: RecordDetailFieldErrors, key: string): RecordDetailFieldErrors {
  if (!Object.hasOwn(values, key)) return values;
  const next = { ...values };
  delete next[key];
  return next;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Unable to save changes.";
}
