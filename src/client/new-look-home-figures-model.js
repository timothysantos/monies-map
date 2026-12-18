// The figures under the new look's Home (owner decision, 2026-12-19; design.md
// "New look", "Home"): "this month" (spent, in, kept), "the last 12 months"
// (the same three, one line a month) and "coming up · subscriptions and
// bills". Nothing here is read of its own: every month's figures are
// Summary's lead for that month, the lead a one-month Summary shows, from
// the Summary page the Home already has (`leadFor`, summary-panel.jsx's
// monthLeadInputs and buildSummaryLeadModel, handed in: importing
// summary-lead-model.js here would split it and the modules under it out of
// the Summary chunk into first-screen files of their own,
// scripts/check-initial-bundle.mjs), and Coming up is Summary's own
// buildComingUp answer. Pure, so the figures are tested without a page
// (tests/new-look-home-figures.test.mjs).

/**
 * @typedef {(month: string) => any} LeadFor a month's Summary lead
 *   (buildSummaryLeadModel's shape), or null when the page has no row for it
 */

/**
 * @typedef {{ key: "spent" | "in" | "kept", fig: string, plan: string | null, ask: string, minor: number, tone: string | null }} HomeFigure
 */

// One month's three figures as Summary's lead counts them. A month with a
// plan reads as Summary's Plan view (spent against the plan, each figure
// with Open plan); a month without one as its Simple view (spent against
// what came in, no plan to open). With money hidden no figure has a tone.
/** @returns {HomeFigure[] | null} */
function monthFigures(leadFor, month, moneyShown) {
  const lead = leadFor(month);
  if (!lead) return null;
  const { hasPlan } = lead;
  const spentTone = hasPlan ? lead.spent.tone : lead.simple.spent.tone;
  const tone = (value) => (moneyShown ? value : null);
  // The question a spent figure asks, as Summary's: over the plan, or more
  // than came in (figure-menu-model.js makes it neutral with money hidden).
  const spentAsk = hasPlan ? (lead.headroom?.isOver ? "spentOverPlan" : "") : spentTone === "short" ? "spentMore" : "";
  return [
    { key: "spent", fig: "spending", plan: hasPlan ? "" : null, ask: spentAsk, minor: lead.spent.amountMinor, tone: tone(spentTone) },
    { key: "in", fig: "earned", plan: hasPlan ? "income" : null, ask: "", minor: lead.income.amountMinor, tone: tone(lead.income.tone) },
    { key: "kept", fig: "kept", plan: hasPlan ? "" : null, ask: "", minor: lead.saved.amountMinor, tone: tone(lead.saved.tone) }
  ];
}

/**
 * "this month": the Home month's spent, in and kept; null until the page
 * has that month's row.
 * @param {LeadFor} leadFor
 * @param {string} month "YYYY-MM", the Home's month (newLookHomeMonth)
 * @param {{ moneyShown: boolean }} options
 */
export function buildHomeMonthFigures(leadFor, month, { moneyShown }) {
  const figures = monthFigures(leadFor, month, moneyShown);
  return figures ? { month, period: `${month}:${month}`, figures } : null;
}

/**
 * "the last 12 months": the page's months up to the Home's month, newest
 * first, at most 12, each with its own three figures and period.
 * @param {any} page the Summary page DTO
 * @param {LeadFor} leadFor
 * @param {string} month "YYYY-MM", the Home's month
 * @param {{ moneyShown: boolean, limit?: number }} options
 */
export function buildHomeHistory(page, leadFor, month, { moneyShown, limit = 12 }) {
  return (page?.months ?? [])
    .map((row) => row.month)
    .filter((key) => key <= month)
    .sort((left, right) => right.localeCompare(left))
    .slice(0, limit)
    .flatMap((key) => {
      const figures = monthFigures(leadFor, key, moneyShown);
      return figures ? [{ month: key, period: `${key}:${key}`, figures }] : [];
    });
}

/**
 * "coming up · subscriptions and bills": Summary's Coming up (buildComingUp,
 * the next 30 days by week) cut to the first `limit` charges, with how many
 * more there are by its last day. No total: a total of what has not happened
 * is a pace (DOMAIN.md "Pace"), and Home shows none. Null when nothing is
 * due, as Summary's Coming up tile.
 * @param {ReturnType<typeof import("./subscriptions-model").buildComingUp>} comingUp
 * @param {{ limit?: number }} [options]
 */
export function buildHomeComingUp(comingUp, { limit = 5 } = {}) {
  if (!comingUp?.count) return null;
  let left = limit;
  const weeks = [];
  for (const group of comingUp.groups) {
    const items = group.items.slice(0, Math.max(0, left)).map((item) => ({
      key: `${item.key}:${item.date}`,
      name: item.series?.name ?? "",
      date: item.date,
      lowMinor: item.lowMinor,
      highMinor: item.highMinor
    }));
    left -= items.length;
    if (items.length) weeks.push({ key: group.key, items });
  }
  const shown = weeks.reduce((sum, week) => sum + week.items.length, 0);
  return { weeks, more: comingUp.count - shown, endDate: comingUp.endDate };
}
