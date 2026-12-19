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
  // The desk (design.md "New Look", "Desktop"; the V8desk mocks' words).
  desk: {
    brand: "monies map",
    sideLabel: "What is open",
    sideEmpty: "open something on the left to see it here",
    sideNote: "Entries, sheets and forms open in this column on a computer, so the list stays in view.",
    cardsFor: (count) => `for either of you · ${count}`,
    cardNext: "next"
  },
  ask: {
    placeholder: "ask about this…",
    open: "Ask about this page",
    threads: (count) => (count === 1 ? "1 thread" : `${count} threads`),
    reopen: (words) => `Back to "${words}"`,
    // The layer's way back (owner report 2026-12-19): a row naming the page
    // under it, the round button's name, and a page with no word of its own.
    close: "Close Ask",
    backTo: (word) => `Back to ${word}`,
    backToWords: (word) => `back to ${word}`,
    thePage: "the page",
    // The thread lists in the layer (ask-threads-copy.js names the rest).
    archived: "Archived",
    yourThreads: "Your conversations",
    layerLabel: "Ask",
    // The page's Money insights from the ask field's left icon (owner
    // decision, 2026-12-18): a temporary thread until something is typed.
    insights: "Money insights for this page",
    insightsNew: "Changed since you last looked",
    insightsLabel: "This page's money insights",
    insightsOpener: "From this page's insights",
    send: "Send"
  },
  home: {
    leftToSpend: "left to spend",
    overPlan: "over the plan",
    spentNoPlan: "spent this month",
    // With money hidden: the same words over or under the plan.
    hiddenMoney: "this month",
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
    label: "Home",
    allClear: "all clear.",
    allClearSub: "nothing needs either of you",
    nothingWaiting: "nothing waiting",
    // The figures under the card (owner decision, 2026-12-19): the three
    // section names as the owner approved them, and Summary's lead's three
    // figures in Home's lower case.
    figures: {
      thisMonth: "this month",
      history: "the last 12 months",
      comingUp: "coming up · subscriptions and bills",
      names: { spent: "spent", in: "in", kept: "kept" }
    }
  },
  card: {
    position: (index, total) => `${index} of ${total}`,
    other: "other",
    later: "later",
    files: (count) => (count === 1 ? "1 waiting" : `${count} waiting`),
    folded: (count) => `${count} for you`,
    open: "· open",
    label: "Waiting for a decision"
  },
  done: {
    category: (count, yes) => (yes.changes ? `filed ${count} by their best guess` : `filed under ${yes.categoryName}`),
    split: (count) => (count === 1 ? "added to Splits" : `${count} added to Splits`),
    link: (count, _yes, skipped = 0) => `${count === 1 ? "linked as one transfer" : `${count} pairs linked`}${skipped ? ` · ${skipped === 1 ? "1 pair was" : `${skipped} pairs were`} not linked: they changed since` : ""}`,
    undo: "Undo",
    undone: "put back as it was",
    failed: "That could not be saved. Nothing changed.",
    undoFailed: "That could not be undone."
  },
  strip: {
    label: "Spending by category",
    spent: (amount) => `spent ${amount}`,
    more: (count) => `${count} more categories`,
    trailAll: "all",
    zoomedTop: (count, amount) => `${count} smaller categories, ${amount}`,
    // The Entries filters row with the strip's "+N more" as the filter
    // (owner wording, 2026-12-19).
    smallerCategories: (count) => `${count} smaller categories`,
    // The strip opened into a donut (owner decision, 2026-12-19).
    donutLabel: "Spending by category, every category",
    spentWord: "spent",
    // A filtered donut's middle: the picked total over the whole.
    ofWhole: (amount) => `of ${amount}`,
    close: "close",
    holding: "slide along it, let go to show only that one",
    empty: "No spending yet this month."
  }
};
