// What a month can spend, chosen in the plan's first step (DOMAIN.md "Month
// Spend Plan", owner decision 2026-12-18). One all-or-nothing command: read
// and check first, then the funding row and its audit event in one
// db.batch(). The funding is not part of a month's stored totals (they read
// plan rows and entries), so no month refresh marker is written.
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildAuditEventStatement } from "./app-repository-audit";
import { FUNDING_BASES, fundingOptionAmount, type FundingBasis } from "./month-spend-plan";
import { checkPlanMonth, fundingOptionsFor, loadFundingFacts } from "./pages/month-spend-plan";
import { effectiveScopeForView } from "./person-view-scope";
import { todayInAppTimeZone } from "../lib/app-calendar";
import type { PersonScope } from "../types/dto";

// A typed amount up to $10 million.
export const MAX_FUNDING_MINOR = 1_000_000_000;

export class MonthPlanFundingError extends Error {
  constructor(message: string, readonly status: 400 | 409 | 503 = 400) {
    super(message);
  }
}

const BASIS_WORDS: Record<FundingBasis, string> = {
  salaries: "the salaries that came in",
  usual: "what usually comes in",
  last_month: "last month's income",
  typed: "a typed amount"
};

/**
 * Saves the funding basis and amount for a month and view. A basis other
 * than "typed" must carry the amount the server works out for it now (the
 * options the plan read shows); a different amount means the entries
 * changed since the person looked, and nothing is written (409).
 */
export async function saveMonthPlanFunding(
  db: D1Database,
  input: { month: string; viewId: string; basis: string; amountMinor: unknown; scope?: PersonScope },
  today = todayInAppTimeZone()
): Promise<{ saved: true; funding: { month: string; viewId: string; basis: FundingBasis; amountMinor: number } }> {
  let month: string;
  try {
    month = checkPlanMonth(input.month, today);
  } catch (error) {
    throw new MonthPlanFundingError((error as Error).message);
  }
  if (!(FUNDING_BASES as readonly string[]).includes(input.basis)) {
    throw new MonthPlanFundingError("Choose what this month can spend: salaries, what usually comes in, last month's income or an amount.");
  }
  const basis = input.basis as FundingBasis;
  const amountMinor = input.amountMinor;
  if (typeof amountMinor !== "number" || !Number.isInteger(amountMinor) || amountMinor < 0 || amountMinor > MAX_FUNDING_MINOR) {
    throw new MonthPlanFundingError("Give an amount in cents, from $0 to $10,000,000.");
  }

  const { entries, people } = await loadFundingFacts(db, month, today);
  const viewId = input.viewId;
  if (viewId !== "household" && !people.some((person) => person.id === viewId)) {
    throw new MonthPlanFundingError("Choose a view of this household.");
  }
  if (basis !== "typed") {
    const options = fundingOptionsFor({ month, today, viewId, scope: input.scope ?? "direct_plus_shared", entries, people });
    const expected = fundingOptionAmount(options, basis);
    if (expected === null) {
      throw new MonthPlanFundingError(`There is nothing to go on for ${BASIS_WORDS[basis]} yet.`);
    }
    if (expected !== amountMinor) {
      throw new MonthPlanFundingError(`${BASIS_WORDS[basis][0].toUpperCase()}${BASIS_WORDS[basis].slice(1)} changed since you looked. Look again and choose.`, 409);
    }
  }

  const viewName = viewId === "household" ? "the household" : people.find((person) => person.id === viewId)!.name;
  // The scope the options were worked out in (a household view reads both).
  const scope = effectiveScopeForView(viewId, input.scope ?? "direct_plus_shared");
  const values = [DEFAULT_HOUSEHOLD_ID, Number(month.slice(0, 4)), Number(month.slice(5, 7)), viewId, basis, amountMinor];
  const audit = buildAuditEventStatement(db, {
    entityType: "month_plan",
    entityId: `${month}:${viewId}`,
    action: "month_plan_funding_set",
    detail: `What ${month} can spend for ${viewName}: ${BASIS_WORDS[basis]}, ${(amountMinor / 100).toFixed(2)}.`
  });
  try {
    await db.batch([
      db.prepare(`
        INSERT INTO month_plan_funding (household_id, year, month, view_id, basis, amount_minor, scope, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (household_id, year, month, view_id) DO UPDATE SET
          basis = excluded.basis,
          amount_minor = excluded.amount_minor,
          scope = excluded.scope,
          updated_at = CURRENT_TIMESTAMP
      `).bind(...values, scope),
      audit
    ]);
  } catch (error) {
    const message = String((error as Error)?.message ?? error);
    if (/no such table: month_plan_funding/i.test(message)) {
      throw new MonthPlanFundingError("What a month can spend can't be saved yet: the database needs its update first.", 503);
    }
    if (!/no column named scope|no such column: scope/i.test(message)) throw error;
    // An older table without the additive scope column: saved without it.
    await db.batch([
      db.prepare(`
        INSERT INTO month_plan_funding (household_id, year, month, view_id, basis, amount_minor, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (household_id, year, month, view_id) DO UPDATE SET
          basis = excluded.basis,
          amount_minor = excluded.amount_minor,
          updated_at = CURRENT_TIMESTAMP
      `).bind(...values),
      audit
    ]);
  }
  return { saved: true, funding: { month, viewId, basis, amountMinor } };
}
