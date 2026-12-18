// The new look's Month page: its one read and its writes (design.md "New
// look", "Month"; DOMAIN.md "Month Spend Plan"). Only existing endpoints:
//
//   GET  /api/month-plan/spend?view=&month=&scope=   the month's plan read
//   POST /api/month-plan/funding                     what the month can spend (step 1)
//   POST /api/month-plan/apply-changes               the plan's lines (steps 2 and 3),
//                                                    all-or-nothing, 409 when a line
//                                                    changed since it was read
//
// The read is the screen's own required read (fetchQueryWithLease through
// fetchRequiredQuery), so a superseded answer never overwrites a newer one
// and a refresh after a save runs through runBackgroundRefresh.
import { QueryObserver, hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { readSpendPlan, rereadReason, saveOutcome } from "./new-look-plan-model";

const JSON_HEADERS = { "Content-Type": "application/json" };

export function spendPlanQueryKey(viewId, month, scope) {
  return ["new-look-month-plan", viewId || "household", month || "", scope || "direct_plus_shared"];
}

export async function loadSpendPlan({ viewId, month, scope, signal, fetchImpl = fetch }) {
  const params = new URLSearchParams({ view: viewId || "household", month, scope: scope || "direct_plus_shared" });
  const response = await fetchImpl(`/api/month-plan/spend?${params.toString()}`, { cache: "no-store", signal, headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`The month plan could not be read (${response.status}).`);
  }
  return readSpendPlan(await response.json());
}

async function postJson(fetchImpl, path, body) {
  let response;
  try {
    response = await fetchImpl(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
  } catch {
    return { kind: "refused", message: "" };
  }
  const payload = await response.json().catch(() => null);
  return saveOutcome(response.status, payload);
}

/** Step 1's save (saveMonthPlanFunding). */
export function saveFunding(body, { fetchImpl = fetch } = {}) {
  return postJson(fetchImpl, "/api/month-plan/funding", body);
}

/** Steps 2 and 3's save: the plan lines' changes in one batch. */
export function savePlanChanges(month, changes, { fetchImpl = fetch } = {}) {
  if (!changes.length) return Promise.resolve({ kind: "saved", message: "" });
  return postJson(fetchImpl, "/api/month-plan/apply-changes", { month, changes });
}

export const SPEND_PLAN_FAMILY = ["new-look-month-plan"];

/**
 * The plan read as the page sees it: a query observer (never fetching on its
 * own) keeps the cache entry alive while the page shows it, so the cache's
 * clean-up never takes it from under the setup; the last plan stays through
 * a removal until a newer read lands. `invalidated` and `updatedAt` say
 * whether to read again (rereadReason).
 * @param {import("@tanstack/react-query").QueryClient} queryClient
 * @param {readonly unknown[]} queryKey
 */
export function createSpendPlanSource(queryClient, queryKey) {
  const observer = new QueryObserver(queryClient, { queryKey, enabled: false });
  const hash = hashKey(queryKey);
  /** @type {{ plan: any, updatedAt: number, invalidated: boolean }} */
  let snapshot = { plan: null, updatedAt: 0, invalidated: false };
  const read = () => {
    const state = queryClient.getQueryState(queryKey);
    const next = {
      plan: state?.data ?? snapshot.plan,
      updatedAt: state?.data ? state.dataUpdatedAt : snapshot.updatedAt,
      invalidated: Boolean(state?.isInvalidated)
    };
    if (next.plan !== snapshot.plan || next.updatedAt !== snapshot.updatedAt || next.invalidated !== snapshot.invalidated) snapshot = next;
    return snapshot;
  };
  read();
  return {
    getSnapshot: () => snapshot,
    /** @param {() => void} listener */
    subscribe(listener) {
      const stopObserver = observer.subscribe(() => {
        read();
        listener();
      });
      // A removed entry: watch the one a later read puts in its place.
      const stopCache = queryClient.getQueryCache().subscribe((event) => {
        if (event?.query?.queryHash !== hash) return;
        if (event.type === "removed") observer.setOptions({ queryKey, enabled: false });
        const before = snapshot;
        if (read() !== before) listener();
      });
      return () => {
        stopObserver();
        stopCache();
      };
    }
  };
}

// The Month page reads each plan follows: a Month page read afresh (after
// an entry, import, split, Ask save or plan change cleared it) means the
// plan is read again too.
const followedPages = new WeakMap();
const hasFollowed = (page, hash) => Boolean(page && followedPages.get(page)?.has(hash));
const markFollowed = (page, hash) => {
  if (!page || typeof page !== "object") return;
  const hashes = followedPages.get(page) ?? new Set();
  hashes.add(hash);
  followedPages.set(page, hashes);
};

/**
 * The month's plan read for a view, month and scope (design.md "New look",
 * "Month"). The first read is the screen's required read: only its failure
 * shows the error. Every later read is a background refresh through
 * runBackgroundRefresh: a failure keeps the plan on screen and raises the
 * shell's retryable refresh notice. The plan is read again when the Month
 * page under it (`monthPage`) was read afresh, when the family was
 * invalidated (query-mutations.js), and when the page is shown again with
 * a stale read.
 */
export function useSpendPlan({ viewId, month, scope, monthPage, fetchRequiredQuery, runBackgroundRefresh }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => spendPlanQueryKey(viewId, month, scope), [viewId, month, scope]);
  const hash = hashKey(queryKey);
  const source = useMemo(() => createSpendPlanSource(queryClient, queryKey), [queryClient, queryKey]);
  const { plan, updatedAt, invalidated } = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  const [failedKey, setFailedKey] = useState("");
  const failed = failedKey === hash;

  const read = useCallback((bypassCache) => {
    if (!fetchRequiredQuery || !month) return Promise.resolve(null);
    return fetchRequiredQuery({
      queryKey,
      bypassCache,
      abortMessage: "Month plan request aborted.",
      fetcher: ({ signal }) => loadSpendPlan({ viewId, month, scope, signal })
    });
  }, [fetchRequiredQuery, month, queryKey, scope, viewId]);
  const refresh = useCallback(() => runBackgroundRefresh(() => read(true), () => read(true)), [read, runBackgroundRefresh]);
  const latest = useRef({ plan, updatedAt, invalidated, failed, refresh });
  latest.current = { plan, updatedAt, invalidated, failed, refresh };

  const decide = useCallback(() => {
    const current = latest.current;
    const reason = rereadReason({ hasPlan: Boolean(current.plan), invalidated: current.invalidated, updatedAt: current.updatedAt, now: Date.now(), pageSeen: hasFollowed(monthPage, hash) });
    markFollowed(monthPage, hash);
    if (reason === "first") {
      if (!current.failed) {
        read(false).then(() => setFailedKey("")).catch((error) => {
          if (error?.name !== "AbortError") setFailedKey(hash);
        });
      }
    } else if (reason) {
      void current.refresh();
    }
  }, [hash, monthPage, read]);

  const hasPlan = Boolean(plan);
  useEffect(() => {
    decide();
  }, [decide, failed, invalidated, hasPlan]);

  // Shown again (another app, another tab): a stale read is read again.
  useEffect(() => {
    const revisit = () => {
      if (document.visibilityState === "visible") decide();
    };
    document.addEventListener("visibilitychange", revisit);
    return () => document.removeEventListener("visibilitychange", revisit);
  }, [decide]);

  return {
    plan,
    failed,
    retry: () => { setFailedKey(""); },
    // After a save or a 409: a background refresh, never the error screen.
    refresh
  };
}
