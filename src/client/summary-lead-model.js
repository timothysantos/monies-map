import { flowTone, headroomTone, signTone, spendTone } from "../domain/money-tone";
import { isInvestmentsCategoryName, isSavingsCategoryName } from "../domain/money-jobs";
import { formatMonthLabel } from "./formatters";
import { splitMoneyUse } from "./money-jobs-model";
import { buildSummaryMetricCards } from "../domain/summary-metric-cards";

// The Summary top in the Lead · Support · Detail language (design.md): one
// lead card for spend against plan over the range, and two Support pills,
// Income (with planned income) and Saved (with the savings target). The
// figures start from the Summary page DTO's own metric cards
// (summary-projection.ts) and go through one split, splitMoneyUse
// (money-jobs-model.js; DOMAIN.md "Money job"): money filed under
// Investments or Savings was moved, not spent, and the savings target and
// the Investments plan rows are not spend plan. So the lead's "Spent" is the
// spend job's spending, its plan is the spend job's plan, its "under / over
// plan" agrees with the spend job, and Saved is the bar's "kept".
const CARD_LABELS = {
  plannedIncome: "Planned income",
  actualIncome: "Actual income",
  plannedSpend: "Planned spend",
  actualSpend: "Actual spend",
  savingsTarget: "Savings target",
  realizedSavings: "Realized savings"
};

// The money filed under Investments and under Savings in the period's
// category share (the same spending the Actual spend card counts).
function movedMoney(categoryShare) {
  let investedMinor = 0;
  let savedMovedMinor = 0;
  for (const slice of categoryShare ?? []) {
    if (isInvestmentsCategoryName(slice.label)) investedMinor += slice.valueMinor;
    else if (isSavingsCategoryName(slice.label)) savedMovedMinor += slice.valueMinor;
  }
  return { investedMinor, savedMovedMinor };
}

// Null when any of the six cards is missing (the page is still loading): the
// panel then shows the cards as they come. "Planned investments", the
// category share and the investment moves (the page's `investmentMoves`:
// transfers into and out of investment accounts, investment-moves.ts) are
// optional: without them nothing is invested or moved.
// `hasPlanRows` is the Month page's: a month with plan lines has a plan even
// when every line is zero.
export function buildSummaryLeadModel(metricCards = [], { categoryShare = [], investmentMoves = null, hasPlanRows = false } = {}) {
  const byLabel = new Map(metricCards.map((card) => [card.label, card]));
  const card = {};
  for (const [key, label] of Object.entries(CARD_LABELS)) {
    const found = byLabel.get(label);
    if (!found || typeof found.amountMinor !== "number") {
      return null;
    }
    card[key] = found;
  }

  const figures = splitMoneyUse({
    incomeMinor: card.actualIncome.amountMinor,
    spentMinor: card.actualSpend.amountMinor,
    ...movedMoney(categoryShare),
    movedIntoInvestmentsMinor: investmentMoves?.intoMinor ?? 0,
    takenFromInvestmentsMinor: investmentMoves?.outOfMinor ?? 0,
    plannedSpendMinor: card.plannedSpend.amountMinor,
    savingsTargetMinor: card.savingsTarget.amountMinor,
    plannedInvestMinor: byLabel.get("Planned investments")?.amountMinor ?? 0
  });
  const actualMinor = figures.spending;
  const plannedMinor = figures.spendPlan;
  const headroomMinor = plannedMinor - actualMinor;
  return {
    spent: { amountMinor: actualMinor, tone: spendTone(actualMinor, plannedMinor) },
    plannedSpendMinor: plannedMinor,
    percentOfPlan: plannedMinor > 0 ? Math.round((actualMinor / plannedMinor) * 100) : null,
    // Under plan (or exactly on it) is a met plan; over it, or spending with
    // no plan at all, is over. Nothing against nothing says neither.
    headroom: plannedMinor > 0 || actualMinor > 0
      ? { amountMinor: Math.abs(headroomMinor), isOver: headroomMinor < 0, tone: headroomTone(headroomMinor) }
      : null,
    income: { amountMinor: card.actualIncome.amountMinor, tone: card.actualIncome.tone, planMinor: card.plannedIncome.amountMinor },
    saved: { amountMinor: figures.kept, tone: signTone(figures.kept), planMinor: figures.savePlan },
    // Whether the period has any plan: it picks Plan or Simple until the
    // person chooses (lead-view.js).
    hasPlan: hasPlanRows || card.plannedIncome.amountMinor > 0 || card.plannedSpend.amountMinor > 0
      || figures.savePlan > 0 || figures.investPlan > 0,
    // The Simple view's lead, "Earned $x · Spent $y": the same split with no
    // plan. Spending is plain ink unless more went out than came in.
    simple: {
      earned: { amountMinor: figures.income, tone: flowTone(figures.income) },
      spent: { amountMinor: actualMinor, tone: spendTone(actualMinor, figures.income) }
    },
    // The split itself, for the savings bar and the money jobs.
    figures
  };
}

// "Oct 2025 – Sep 2026", or one month when the range is one month.
export function formatSummaryLeadRange(startMonth, endMonth) {
  if (!startMonth || !endMonth) {
    return "";
  }
  return startMonth === endMonth
    ? formatMonthLabel(startMonth)
    : `${formatMonthLabel(startMonth)} – ${formatMonthLabel(endMonth)}`;
}

// The change note after the lead's Spent figure: the same note, rule and words
// as under Spending mix's total (spend-change-model.js and change-note.js,
// which sit in the lazy Spending mix chunk). It is written out here, not
// imported, so that no module is shared between the first screen and that
// chunk (a shared module becomes a first-screen file of its own,
// scripts/check-initial-bundle.mjs); tests/summary-lead-model.test.mjs holds
// the two to the same answers.
const CHANGE_MIN_BASE_MINOR = 10_000;

/**
 * @param {{ months: number, currentMinor: number, previousMinor: number, partial: boolean } | undefined} spendChange
 * @param {{ hidden?: boolean }} [options]
 */
export function buildLeadChangeNote(spendChange, { hidden = false } = {}) {
  if (!spendChange || hidden) return null;
  const base = spendChange.previousMinor;
  const diff = spendChange.currentMinor - base;
  if (!(base >= CHANGE_MIN_BASE_MINOR) || !Number.isFinite(diff)) return null;
  const percent = Math.round((Math.abs(diff) / base) * 100);
  if (percent === 0 || diff === 0) return null;
  const up = diff > 0;
  return {
    arrow: up ? "▲" : "▼",
    percent,
    // Spending that went up is rose, down is mint.
    tone: up ? "rose" : "mint",
    words: `vs the ${spendChange.months === 1 ? "month" : `${spendChange.months} months`} before${spendChange.partial ? " (full months only)" : ""}`
  };
}

/**
 * What the lead reads on a Summary nobody chose a range for: the page keeps
 * 12 months for Money insights, the pace and Ask's brief, but opens on its
 * answer, the server's `focusMonth` (2026-12-18). The lead's cards, category
 * share and investment moves are that month's own, built from the page's
 * month rows by the range's sums (summary-metric-cards.ts), so they equal
 * the lead of a one-month range (tests/summary-focus-month.test.mjs).
 * Null on a named range.
 * @param {any} page the Summary page DTO
 */
export function focusLeadInputs(page) {
  return monthLeadInputs(page, page?.focusMonth);
}

/**
 * One month's lead inputs from the page's month rows, as focusLeadInputs
 * builds them; null when the page has no row for that month.
 * @param {any} page the Summary page DTO
 * @param {string | null | undefined} month
 */
export function monthLeadInputs(page, month) {
  const row = month ? (page?.months ?? []).find((item) => item.month === month) : null;
  if (!row) return null;
  const plannedInvestMinor = (page.plannedInvestByMonth ?? []).find((item) => item.month === month)?.plannedInvestMinor ?? 0;
  const moves = (page.investmentMovesByMonth ?? []).find((item) => item.month === month);
  const investmentMoves = moves ? Object.fromEntries(Object.entries(moves).filter(([key]) => key !== "month")) : null;
  return {
    month,
    metricCards: buildSummaryMetricCards([row], plannedInvestMinor),
    categoryShare: (page.categoryShareByMonth ?? []).find((item) => item.month === month)?.data ?? [],
    investmentMoves
  };
}

/**
 * The month the new look's Home is about (design.md "New look"): always one
 * calendar month, never a range, even with summary_start and summary_end in
 * the address. The page's focus month, else this month when the range holds
 * it, else the range's last month.
 * @param {any} page the Summary page DTO
 * @param {string} thisMonth "YYYY-MM" in the app's time zone
 */
export function newLookHomeMonth(page, thisMonth) {
  if (page?.focusMonth) return page.focusMonth;
  const months = (page?.months ?? []).map((item) => item.month);
  return months.includes(thisMonth) ? thisMonth : page?.rangeEndMonth ?? months.at(-1) ?? thisMonth;
}
