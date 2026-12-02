// Summary's Subscriptions and bills for a view and scope, read once the top
// summary is usable (AGENTS.md "Load the active screen first"). Its one
// store is the query cache under queryKeys.repeatingCharges(): a second
// visit joins the kept answer, and a save that can change a charge (an
// entry, an import, a choice) reads it again once it settles.
//
// - Read through the shell's required read (`fetchRequiredQuery`:
//   fetchQueryWithLease), handed in so this chunk imports no first-screen
//   module. A failure leaves no answer: the card shows nothing, never an
//   error screen.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { hashKey } from "@tanstack/react-query";

import { loadSummaryInsights } from "./money-insights-loader";
import { queryKeys } from "./query-keys";
import { requestRepeatingCharges, requestRepeatingMonth } from "./repeating-charges-api";
import { addMonths } from "../domain/money-signals/format";

export const REPEATING_CHARGES_MAX_AGE_MS = 5 * 60 * 1000;
const REFRESH_AFTER_SAVE_MS = 400;
// A page invalidated by a save: a charge may have changed.
const SAVE_QUERY_ROOTS = new Set(["entries-page", "imports-page", "month-page", "summary-page", "app-shell"]);

export function shouldFetchRepeatingCharges({ enabled, hasData, updatedAt, now }) {
  return enabled && (!hasData || now - updatedAt > REPEATING_CHARGES_MAX_AGE_MS);
}

/**
 * @param {{ queryClient: any, viewId: string, scope: string, enabled: boolean, fetchRequiredQuery: (options: any) => Promise<any> }} options
 */
export function useRepeatingCharges({ queryClient, viewId, scope, enabled, fetchRequiredQuery }) {
  const queryKey = useMemo(() => queryKeys.repeatingCharges(viewId, scope), [scope, viewId]);
  const hash = hashKey(queryKey);
  const subscribe = useCallback((listener) => queryClient.getQueryCache().subscribe((event) => {
    if (event?.query?.queryHash === hash) {
      listener();
    }
  }), [hash, queryClient]);
  const readAnswer = useCallback(() => queryClient.getQueryData(queryKey) ?? null, [queryClient, queryKey]);
  const readUpdatedAt = useCallback(() => queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0, [queryClient, queryKey]);
  const answer = useSyncExternalStore(subscribe, readAnswer, readAnswer);
  const updatedAt = useSyncExternalStore(subscribe, readUpdatedAt, readUpdatedAt);

  const read = useCallback((signal) => fetchRequiredQuery({
    queryKey,
    bypassCache: true,
    signal,
    abortMessage: "Subscriptions request aborted.",
    fetcher: ({ signal: querySignal }) => requestRepeatingCharges(viewId, scope, { signal: querySignal })
  }), [fetchRequiredQuery, queryKey, scope, viewId]);

  // Money insights' "Subscriptions and bills" reads this same answer, never
  // a read of its own (summary-signals.ts keepRepeatingMonths).
  useEffect(() => {
    if (!answer) {
      return;
    }
    loadSummaryInsights()
      .then((insights) => insights.keepRepeatingMonths({
        viewId: answer.viewId,
        scope: answer.scope,
        fromMonth: addMonths(answer.yearStartMonth, -1),
        toMonth: answer.focusMonth,
        months: answer.months ?? []
      }))
      .catch(() => {});
  }, [answer]);

  useEffect(() => {
    if (!shouldFetchRepeatingCharges({ enabled, hasData: Boolean(answer), updatedAt, now: Date.now() })) {
      return undefined;
    }
    const controller = new AbortController();
    read(controller.signal).catch(() => {
      // Optional: no answer means no card, and the next visit tries again.
    });
    return () => controller.abort();
    // A failed read changes neither value, so it is not retried in a loop.
  }, [answer, enabled, read, updatedAt]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let timer = 0;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event?.type === "updated" && event.action?.type === "invalidate" && SAVE_QUERY_ROOTS.has(event.query?.queryKey?.[0])) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          read(undefined).catch(() => {
            // The kept answer stays; a failed refresh shows nothing new.
          });
        }, REFRESH_AFTER_SAVE_MS);
      }
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled, queryClient, read]);

  return { answer, refresh: read };
}

// The listed repeating series behind one month's entries (GET
// /api/repeating-charges/month; DOMAIN.md "Repeating Charge"): Entries'
// quiet repeat mark on a row, an entry card's "Repeats" row and "of this
// repeats" on the Month plan's lines. Read once the page is on screen
// (`enabled`), through the shell's required read (fetchQueryWithLease,
// handed in), into one store: the query cache under repeatingMonthKey(). A
// save that can change a charge (an entry, an import, a mark) reads it
// again. A failure leaves no answer: no mark, "No", no plan figure; nothing
// errors. It lives in this module (not one of its own) so Entries and Month
// share a chunk the first screen already lists.
// Kept here, not in query-keys.js, so the first screen does not carry it.
export const repeatingMonthKey = (month, viewId, scope) => [
  "repeating-charges-month", month, viewId || "household", viewId && viewId !== "household" ? scope || "direct_plus_shared" : "direct_plus_shared"
];
const MONTH_SAVE_QUERY_ROOTS = new Set(["entries-page", "imports-page", "month-page", "repeating-charges"]);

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
      if (event?.type === "updated" && event.action?.type === "invalidate" && MONTH_SAVE_QUERY_ROOTS.has(event.query?.queryKey?.[0])) {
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
