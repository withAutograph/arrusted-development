import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { DraftWithDiff } from "../helpers/cards";
import type { DraftsLoadState } from "./useDrafts";

const EMPTY: Pick<DraftsLoadState, "data" | "error"> & { loaded: boolean } = {
  data: [],
  error: null,
  loaded: false,
};

/** Read only while enabled, and keep all renderable state bound to the current data source. */
export function useReviewLoad(
  read: () => Promise<ReadonlyArray<DraftWithDiff>>,
  enabled: boolean,
  source: object = read,
  { clearOnError = false }: { clearOnError?: boolean } = {},
): DraftsLoadState {
  const active = useRef<{ read: typeof read; latest: number } | null>(null);
  const [state, setState] = useState<{
    source: object;
    data: ReadonlyArray<DraftWithDiff>;
    loading: boolean;
    error: unknown;
    loaded: boolean;
  } | null>(null);

  // A retained reload (e.g. from an action that started before a tab was
  // visited) follows the latest enablement, but only for its own reader.
  useLayoutEffect(() => {
    if (!enabled) return;
    active.current = { read, latest: 0 };
    return () => {
      active.current = null;
    };
  }, [read, enabled]);

  const reload = useCallback(async () => {
    const request = active.current;
    if (request?.read !== read) return;
    const attempt = ++request.latest;
    setState((previous) => ({
      ...(previous?.source === source ? previous : EMPTY),
      source,
      loading: true,
      error: null,
    }));
    try {
      const data = await read();
      if (active.current === request && request.latest === attempt) {
        setState({ source, data, loading: false, error: null, loaded: true });
      }
    } catch (error) {
      if (active.current === request && request.latest === attempt) {
        setState((previous) => ({
          ...(!clearOnError && previous?.source === source ? previous : EMPTY),
          source,
          loading: false,
          error,
        }));
      }
      // Action handlers distinguish a completed write from a failed refresh.
      throw error;
    }
  }, [read, source, clearOnError]);

  useEffect(() => {
    if (enabled) reload().catch(() => {});
  }, [reload, enabled]);

  const current = enabled && state?.source === source ? state : null;
  if (state !== current) setState(current);
  return {
    data: current?.data ?? EMPTY.data,
    error: current?.error ?? null,
    loading: current?.loading ?? enabled,
    loaded: current?.loaded ?? false,
    reload,
  };
}
