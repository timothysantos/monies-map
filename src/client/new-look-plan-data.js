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
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { readSpendPlan, saveOutcome } from "./new-look-plan-model";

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

/**
 * The month's plan read for a view, month and scope, through the required
 * read lease. `reload()` reads it again past the cache (after a save, or a
 * 409 that says it changed).
 */
export function useSpendPlan({ viewId, month, scope, fetchRequiredQuery }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => spendPlanQueryKey(viewId, month, scope), [viewId, month, scope]);
  const hash = hashKey(queryKey);
  const subscribe = useCallback((listener) => queryClient.getQueryCache().subscribe((event) => {
    if (event?.query?.queryHash === hash) listener();
  }), [hash, queryClient]);
  const read = useCallback(() => /** @type {any} */ (queryClient.getQueryData(queryKey) ?? null), [queryClient, queryKey]);
  const plan = useSyncExternalStore(subscribe, read, read);
  const [failedKey, setFailedKey] = useState("");

  const load = useCallback((bypassCache = false) => {
    if (!fetchRequiredQuery || !month) return Promise.resolve();
    return fetchRequiredQuery({
      queryKey,
      bypassCache,
      abortMessage: "Month plan request aborted.",
      fetcher: ({ signal }) => loadSpendPlan({ viewId, month, scope, signal })
    }).then(() => setFailedKey("")).catch((error) => {
      if (error?.name !== "AbortError") setFailedKey(hash);
      throw error;
    });
  }, [fetchRequiredQuery, hash, month, queryKey, scope, viewId]);

  const failed = failedKey === hash;
  useEffect(() => {
    if (!plan && !failed) void load(false).catch(() => {});
  }, [failed, load, plan]);

  return {
    plan,
    failed,
    retry: () => { setFailedKey(""); },
    reload: () => load(true)
  };
}
