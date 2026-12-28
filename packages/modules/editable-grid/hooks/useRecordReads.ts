// useRecordReads — load `VisibleRecord[]` for a model at the current asOf,
// reload when asOf changes. Stale-response guarded so a quick asOf change
// doesn't paint stale rows.

import { useCallback, useEffect, useRef, useState } from "react";

import type { KernelClient, ModelId, VisibleRecord } from "@contracts";

export type RecordReadsState = {
  records: VisibleRecord[];
  /** True when rows were omitted. Null until loaded or when a custom route returns only an array. */
  truncated: boolean | null;
  loading: boolean;
  error: unknown | null;
  loadedAsOf: string | null;
  reload: () => Promise<void>;
};

export function useRecordReads(
  client: KernelClient,
  modelId: ModelId,
  asOf: string,
): RecordReadsState {
  const [page, setPage] = useState<Pick<RecordReadsState, "records" | "loadedAsOf" | "truncated">>({
    records: [],
    truncated: null,
    loadedAsOf: null,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  // Stale-response guard: every load increments the seq; only the latest
  // response writes state.
  const seqRef = useRef(0);
  const reload = useCallback(async () => {
    const mySeq = seqRef.current + 1;
    seqRef.current = mySeq;
    const issued = { modelId, asOf };
    if (!issued.modelId) {
      setPage({ records: [], truncated: null, loadedAsOf: null });
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const url = `/api/records?model_id=${encodeURIComponent(issued.modelId)}&as_of=${encodeURIComponent(issued.asOf)}&include_truncation=true`;
      const payload = await client.getJson<
        VisibleRecord[] | { records: VisibleRecord[]; truncated: boolean }
      >(url);
      if (mySeq === seqRef.current) {
        setPage({
          records: Array.isArray(payload) ? payload : payload.records,
          truncated: Array.isArray(payload) ? null : payload.truncated,
          loadedAsOf: issued.asOf,
        });
      }
    } catch (e) {
      if (mySeq === seqRef.current) {
        setError(e);
      }
    } finally {
      if (mySeq === seqRef.current) setLoading(false);
    }
  }, [asOf, client, modelId]);

  useEffect(() => {
    void reload();
  }, [asOf, modelId, reload]);

  return { ...page, loading, error, reload };
}
