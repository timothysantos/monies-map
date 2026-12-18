// Words for the new look (owner-approved mocks, 2026-12-18; design.md "New
// look"). Lower case, as the mocks set them; plain words, never the app's
// own state. Loaded with the new look's chunk only.
export const newLookCopy = {
  peopleLabel: "Whose money",
  householdWord: "household",
  scopeLabel: (name) => `What to count for ${name}`,
  scopeHoldHint: "hold a name for what to count",
  pickMonth: "Pick a month",
  pagesLabel: "Pages",
  ask: {
    placeholder: "ask about this…",
    open: "Ask about this page",
    threads: (count) => (count === 1 ? "1 thread" : `${count} threads`),
    reopen: (words) => `Back to "${words}"`,
    back: "Back to the page",
    whereYouWere: "where you were · tap to go back",
    layerLabel: "Ask"
  },
  home: {
    leftToSpend: "left to spend",
    overPlan: "over the plan",
    spentNoPlan: "spent this month",
    perDay: (amount, days) => `about ${amount} a day for ${days === 1 ? "1 day" : `${days} days`}`,
    daysLeft: (days) => (days === 1 ? "1 day left" : `${days} days left`),
    monthRail: "the month",
    monthRailRight: (day, days) => `day ${day} of ${days}`,
    moneyRail: "the money",
    moneyRailRight: (amount) => `${amount} spent`,
    ahead: (points) => [["money is ", ""], [`${points} points ahead`, "rose"], [" of the month", ""]],
    behind: (points) => [["money is ", ""], [`${points} points behind`, "mint"], [" the month", ""]],
    inStep: [["money and the month are ", ""], ["in step", "mint"]],
    railsLabel: "Money against the month",
    allClear: "all clear.",
    allClearSub: "nothing needs either of you",
    nothingWaiting: "nothing waiting"
  },
  card: {
    position: (index, total) => `${index} of ${total}`,
    yesMeans: "yes means",
    files: (count) => (count === 1 ? "1 waiting" : `${count} waiting`),
    label: "Waiting for a decision"
  },
  orb: {
    yes: "yes",
    iPaid: "i paid",
    hint: (tap) => `tap: ${tap} · hold: more`,
    other: "other",
    later: "later",
    more: "More ways in",
    verbs: { iPaid: "i paid", split: "split", find: "find", settle: "settle up", howAmIDoing: "how am i doing" },
    verbsLabel: "Ways in"
  },
  done: {
    category: (name) => `filed under ${name}`,
    split: "added to Splits",
    link: "linked as one transfer",
    undo: "Undo",
    undone: "put back as it was",
    failed: "That could not be saved. Nothing changed.",
    undoFailed: "That could not be undone."
  },
  strip: {
    label: "Spending by category",
    spent: (amount) => `spent ${amount}`,
    everythingElse: (count) => `everything else · ${count}`,
    trailAll: "all",
    trailRest: "everything else",
    hint: "tap to show only that · hold to magnify",
    zoomedTop: (count, amount) => `${count} smaller categories, ${amount}`,
    holding: "slide along it, let go to show only that one",
    filter: (name) => `Show only ${name}`,
    empty: "No spending yet this month."
  }
};
