// The listed repeating series behind one month's entries (GET
// /api/repeating-charges/month; DOMAIN.md "Repeating Charge"), for Entries'
// quiet repeat mark on a row and an entry card's "Repeats" row. Read once
// the Entries list is on screen (`enabled`), through the shell's required
// read (fetchQueryWithLease, handed in), into one store: the query cache
// under repeatingMonthKey(). A save that can change a charge (an
// entry, an import, a mark) reads it again. A failure leaves no answer: the
// rows show no mark and the card's row says "No"; nothing errors.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { hashKey } from "@tanstack/react-query";

import { requestRepeatingMonth } from "./repeating-charges-api";
import { REPEATING_CHARGES_MAX_AGE_MS } from "./use-repeating-charges";

const REFRESH_AFTER_SAVE_MS = 400;
// Kept here, not in query-keys.js, so the first screen does not carry it.
export const repeatingMonthKey = (month, viewId, scope) => [
  "repeating-charges-month", month, viewId || "household", viewId && viewId !== "household" ? scope || "direct_plus_shared" : "direct_plus_shared"
];
const SAVE_QUERY_ROOTS = new Set(["entries-page", "imports-page", "month-page", "repeating-charges"]);

/**
 * @param {{ queryClient: any, month: string, viewId: string, scope: string, enabled: boolean, fetchRequiredQuery: (options: any) => Promise<any> }} options
 */
export function useRepeatingMonth({ queryClient, month, viewId, scope, enabled, fetchRequiredQuery }) {
  const queryKey = useMemo(() => repeatingMonthKey(month, viewId, scope), [month, scope, viewId]);
  const hash = hashKey(queryKey);
  const subscribe = useCallback((listener) => queryClient.getQueryCache().subscribe((event) => {
    if (event?.query?.queryHash === hash) {
      listener();
    }
  }), [hash, queryClient]);
  const readAnswer = useCallback(() => queryClient.getQueryData(queryKey) ?? null, [queryClient, queryKey]);
  const readUpdatedAt = useCallback(() => queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0, [queryClient, queryKey]);
  const readInvalid = useCallback(() => Boolean(queryClient.getQueryState(queryKey)?.isInvalidated), [queryClient, queryKey]);
  const answer = useSyncExternalStore(subscribe, readAnswer, readAnswer);
  const updatedAt = useSyncExternalStore(subscribe, readUpdatedAt, readUpdatedAt);
  const invalid = useSyncExternalStore(subscribe, readInvalid, readInvalid);

  const read = useCallback((signal) => fetchRequiredQuery({
    queryKey,
    bypassCache: true,
    signal,
    abortMessage: "Repeating charges request aborted.",
    fetcher: ({ signal: querySignal }) => requestRepeatingMonth(month, viewId, scope, { signal: querySignal })
  }), [fetchRequiredQuery, month, queryKey, scope, viewId]);

  const usable = enabled && /^\d{4}-\d{2}$/.test(month || "");
  useEffect(() => {
    if (!usable || (answer && !invalid && Date.now() - updatedAt <= REPEATING_CHARGES_MAX_AGE_MS)) {
      return undefined;
    }
    const controller = new AbortController();
    read(controller.signal).catch(() => {
      // Optional: no answer means no marks; the next visit tries again.
    });
    return () => controller.abort();
  }, [answer, invalid, read, updatedAt, usable]);

  useEffect(() => {
    if (!usable) {
      return undefined;
    }
    let timer = 0;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event?.type === "updated" && event.action?.type === "invalidate" && SAVE_QUERY_ROOTS.has(event.query?.queryKey?.[0])) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          read(undefined).catch(() => {
            // The kept answer stays.
          });
        }, REFRESH_AFTER_SAVE_MS);
      }
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [queryClient, read, usable]);

  // The series an entry belongs to, or null.
  const seriesOf = useCallback((entryId) => {
    const key = answer?.entries?.[entryId];
    return key ? answer.series.find((series) => series.key === key) ?? null : null;
  }, [answer]);

  return { answer, seriesOf, refresh: read };
}
