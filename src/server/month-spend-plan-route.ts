// The calendar month plan (DOMAIN.md "Month Spend Plan").
//
// - GET  /api/month-plan/spend?view=&month=&scope=   the month's plan read (read-only)
// - POST /api/month-plan/funding                     what the month can spend
//                                                    ({ month, viewId, basis, amountMinor, scope? })
//
// The plan's lines (bills, saving, investing, categories) save through the
// existing plan commands (/api/month-plan/save, /api/month-plan/apply-changes);
// only the funding is new. A cross-site write never reaches here
// (cross-site-guard.ts).
import { MonthPlanFundingError, saveMonthPlanFunding } from "../domain/app-repository-month-plan-funding";
import { buildMonthSpendPlanDto, checkPlanMonth, MonthSpendPlanRequestError } from "../domain/pages/month-spend-plan";
import { todayInAppTimeZone } from "../lib/app-calendar";
import type { PersonScope } from "../types/dto";
import { json } from "./json";
import { readJsonObject, RequestBodyTooLargeError } from "./limited-body";

export const MONTH_SPEND_PLAN_PATH = "/api/month-plan/spend";
export const MONTH_PLAN_FUNDING_PATH = "/api/month-plan/funding";
const MAX_BODY_BYTES = 4 * 1024;
const SCOPES = new Set(["direct", "shared", "direct_plus_shared"]);

const scopeOf = (value: unknown): PersonScope => (typeof value === "string" && SCOPES.has(value) ? value as PersonScope : "direct_plus_shared");

export function isMonthSpendPlanPath(pathname: string) {
  return pathname === MONTH_SPEND_PLAN_PATH || pathname === MONTH_PLAN_FUNDING_PATH;
}

export async function handleMonthSpendPlanRoute(
  request: Request,
  url: URL,
  env: { DB: D1Database },
  page: (label: string, build: () => Promise<unknown>) => Promise<Response>
): Promise<Response> {
  if (url.pathname === MONTH_SPEND_PLAN_PATH) {
    if (request.method !== "GET") {
      return json({ ok: false, error: "The month plan only answers GET." }, 405, { Allow: "GET" });
    }
    // The household's day (Asia/Singapore), read once for the whole answer.
    const today = todayInAppTimeZone();
    const month = url.searchParams.get("month") || today.slice(0, 7);
    const view = url.searchParams.get("view") ?? "household";
    const scope = scopeOf(url.searchParams.get("scope"));
    try {
      // A bad month is refused here, before the page response wraps failures.
      checkPlanMonth(month, today);
    } catch (error) {
      if (error instanceof MonthSpendPlanRequestError) {
        return json({ ok: false, error: error.message }, error.status);
      }
      throw error;
    }
    return page("Month spend plan", () => buildMonthSpendPlanDto(env.DB, view, month, scope, today));
  }
  if (request.method !== "POST") {
    return json({ ok: false, error: "This route only answers POST." }, 405, { Allow: "POST" });
  }
  let body: Record<string, unknown>;
  try {
    body = await readJsonObject<Record<string, unknown>>(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ ok: false, error: error.message }, 413);
    }
    return json({ ok: false, error: "Send the funding as JSON." }, 400);
  }
  try {
    return json({
      ok: true,
      ...(await saveMonthPlanFunding(env.DB, {
        month: typeof body.month === "string" ? body.month : "",
        viewId: typeof body.viewId === "string" ? body.viewId : "",
        basis: typeof body.basis === "string" ? body.basis : "",
        amountMinor: body.amountMinor,
        scope: scopeOf(body.scope)
      }))
    });
  } catch (error) {
    if (error instanceof MonthPlanFundingError) {
      return json({ ok: false, error: error.message }, error.status);
    }
    throw error;
  }
}
