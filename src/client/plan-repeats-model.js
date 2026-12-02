// "$48 of this repeats" on a plan line (owner decision, 2026-12-02, stage 2:
// "the plan shows what is already spoken for"). Pure, so the figure is
// tested without a page.
//
// From the month's listed repeating charges in each category (the server's
// `planCharges`: recorded ones in the month, and ones Coming up places in
// it at their latest recorded amount), each plan line gets:
// - when it is its category's only line in the plan: all of them;
// - when the category has several lines (a line per subscription, say): the
//   recorded ones whose entries the line itself matched (its actual), never
//   a charge still to come, so one charge is never on two lines.
// Information only: it never changes a planned amount and is never a
// second budget. Each figure opens as `spent` narrowed to its entry ids
// (money-figures.ts planRepeatsFigureMinor), so View entries totals it.

const monthOf = (part) => part.month ?? "";

/**
 * @param {Array<{ id: string, categoryName?: string, actualEntryIds?: string[] }>} rows the month's plan lines (spending sections)
 * @param {Array<{ category: string, amountMinor: number, ids: string[], expected: boolean, month?: string }>} planCharges
 * @param {string} month the plan's month
 * @returns {Map<string, { amountMinor: number, ids: string[], period: string }>}
 */
export function repeatsByPlanLine(rows, planCharges, month) {
  const byLine = new Map();
  if (!Array.isArray(planCharges) || !planCharges.length) {
    return byLine;
  }
  const linesByCategory = new Map();
  for (const row of rows) {
    if (!row?.categoryName) continue;
    linesByCategory.set(row.categoryName, [...(linesByCategory.get(row.categoryName) ?? []), row]);
  }
  for (const [category, lines] of linesByCategory) {
    const parts = planCharges.filter((part) => part.category === category && part.amountMinor > 0);
    for (const line of lines) {
      const matched = new Set(line.actualEntryIds ?? []);
      const own = lines.length === 1
        ? parts
        : parts.filter((part) => !part.expected && part.ids.length && part.ids.every((id) => matched.has(id)));
      if (!own.length) continue;
      const months = own.map(monthOf).filter(Boolean).sort();
      byLine.set(line.id, {
        amountMinor: own.reduce((sum, part) => sum + part.amountMinor, 0),
        ids: own.flatMap((part) => part.ids),
        period: `${months[0] ?? month}:${month}`
      });
    }
  }
  return byLine;
}

/**
 * The words under a plan line: "All of this repeats" when the repeating
 * charges equal the line's whole planned amount to the cent ("$300 of this
 * repeats" under a $300 line says nothing new), else "$48 of this repeats".
 * The figure and what it opens are the same either way.
 * @param {{ amountMinor: number }} repeats
 * @param {number} plannedMinor the line's planned amount as shown
 * @param {{ repeats: (amount: string) => string, repeatsAll: string }} words
 * @param {(minor: number) => string} money
 */
export function repeatsWords(repeats, plannedMinor, words, money) {
  return Number.isFinite(plannedMinor) && repeats.amountMinor === plannedMinor
    ? words.repeatsAll
    : words.repeats(money(repeats.amountMinor));
}
