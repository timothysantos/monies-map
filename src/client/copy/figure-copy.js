// Words for openable figures (design.md "Openable figures"): the small menu
// a figure opens (figure-menu.js) and the Entries top when it shows the
// money behind one figure (entry_figure). Loaded with the Entries route and
// the menu's lazy chunk, never in the first screen.

// A figure's short name, as the Entries lead and the menu say it.
const names = {
  spending: "Spent",
  invested: "Invested",
  kept: "Kept",
  earned: "Earned",
  from_savings: "From savings",
  took_out: "Took out of investments",
  spent: "Spent",
  expenses: "Spent",
  transfers: "Transfers",
  outflow: "Outflow",
  difference: "Difference",
  plan: "Plan",
  splits: "Splits",
  // If this keeps up (pace-line.jsx): a range, not entries.
  pace: "If this keeps up",
  trip: "Trip or event",
  statement: "Statements",
  // A Money insights line (its menu has no title; this names it for screen readers).
  insight: "Insight"
};

export const figureCopy = {
  closeMenu: "Close figure actions",
  // The new look's phone sheet: its word to close it.
  close: "Close",
  names,
  // The Entries lead: "Invested · Jun 2025 – May 2026".
  eyebrow: (figure, periodLabel) => `${names[figure] ?? names.spent} · ${periodLabel}`,
  // The chip on Entries that says the list is narrowed to one figure or a
  // period of months; ✕ goes back to the month's whole list.
  chipLabel: (parts) => parts.join(" · "),
  clear: "Show all of this month's entries",
  // The menu: its title says what it opens ("Invested · Jun 2025 – May 2026").
  periodRange: (startLabel, endLabel) => `${startLabel} – ${endLabel}`,
  menuLabel: (name) => `${name}: what next`,
  viewEntries: "View entries",
  openPlan: "Open plan",
  openMonthPlan: (monthLabel) => `Open ${monthLabel} plan`,
  openSplits: "Open Splits",
  // A trip or event's own page (DOMAIN.md "Trip page"): "Open Seoul trip".
  openTrip: (name) => `Open ${name}`,
  openStatement: "Open the statement",
  openStatements: "Open the statements",
  ask: "Ask about this",
  thisMonth: "this month",
  // The period as a question says it: "in Sep 2026", "from Oct 2025 to Sep 2026".
  inMonth: (monthLabel) => `in ${monthLabel}`,
  inRange: (startLabel, endLabel) => `from ${startLabel} to ${endLabel}`,
  // Ask's questions. None holds an amount; with money hidden none says which
  // side of the plan or of income the money fell.
  questions: {
    spentOverPlan: (period) => `Why did I spend more than planned ${period}?`,
    spentMost: (period) => `What did I spend the most on ${period}?`,
    spentVsPlan: (period) => `How did my spending compare with the plan ${period}?`,
    spentMore: (period) => `Why did I spend more than I earned ${period}?`,
    spentVsIncome: (period) => `How did my spending compare with my income ${period}?`,
    invested: (period) => `How much did I invest ${period}?`,
    saved: (period) => `How much did I save ${period}?`,
    income: (period) => `How much did I earn ${period}?`,
    plan: (period) => `How did I do against the plan ${period}?`,
    category: (name, period) => `How much did I spend on ${name} ${period}?`,
    // Subscriptions and bills: the charge against its usual level (Ask's usual question).
    shop: (name, period) => `Is ${name} more than usual ${period}?`,
    owed: "Who owes whom?",
    trip: (name) => `How much did we spend on ${name}?`,
    investments: "How are my investments doing?",
    taxRelief: (period) => `How much did I put into tax reliefs ${period}?`,
    // If this keeps up: where the month's spending ends (Ask's pace answer).
    pace: (monthLabel) => `How will ${monthLabel} end if this keeps up?`
  }
};
