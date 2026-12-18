// The "Check my books" page's wording (docs/flows/check-flow.md). It ships with
// the lazy route, never with the first screen: src/client/copy/en-SG.js holds
// only the page's name in the menu. Plain words for a non-technical reader
// (AGENTS.md naming rule): say what happened to the money, then the number. No
// "finding", "detector", "tier", "evidence", "kind" or "dismiss" in anything
// shown (tests/check-copy-lint.test.mjs). The sentences that describe each
// problem come from the report itself (src/domain/ledger-checkup, already
// linted); this file words everything around them.

const plural = (count, one, many) => (count === 1 ? one : many);

export const checkCopy = {
  title: "Check my books",
  intro: "Finds things that look wrong. Nothing changes unless you fix it.",
  viewingHousehold: "Checking the whole household",
  viewingPerson: (name) => `Checking ${name} and anything shared`,

  checkAgain: "Check again",
  checking: "Checking…",
  checkingDetail: "This can take a few seconds.",
  checkedAt: (time) => `Checked ${time}`,
  announceChecking: "Checking your books.",
  announceDone: (summary) => `Check finished. ${summary}.`,

  summary: {
    needFixing: (count) => `${count} ${plural(count, "thing needs", "things need")} fixing`,
    worthChecking: (count) => `${count} worth checking`,
    goodToKnow: (count) => `${count} good to know`,
    allClear: "Everything checks out",
    allClearDetail: (time) => `Checked ${time}. Nothing looks wrong in your entries, statements, shared expenses or plans.`,
    partialClear: "Nothing found in the checks that ran",
    partialClearDetail: (time) => `Checked ${time}. Some checks could not run, so this is not a full all-clear.`
  },

  tiers: {
    high: { title: "Needs fixing", detail: "Your records show a problem here." },
    check: { title: "Worth checking", detail: "Something does not add up. It is often fine." },
    note: { title: "Good to know", detail: "Tidy-ups and heads-ups. Nothing urgent." }
  },

  // One heading per group of related problems.
  headings: {
    wrong_card: "Purchases that may be on the wrong card",
    duplicates: "Possible duplicates",
    transfers: "Transfers waiting for their other side",
    statements: "Missing statements",
    estimates: "Estimates the bank never confirmed",
    balances: "Balances that don't match",
    plan: "Plan problems",
    settle_up: "Settle-up mistakes",
    tidy: "Tidy-ups",
    // DOMAIN.md "Assistant Intake": a purchase another app sent that was not
    // saved, on no trip (one on a trip shows on its trip's page).
    sent: "Purchases from another app that need a look",
    // Friction fix 3 (DOMAIN.md "Not In Any Bank File").
    unlisted: "Not in any bank file"
  },

  group: {
    showMore: (count) => `Show ${count} more`,
    showFewer: "Show fewer",
    showing: (shown, total) => `Showing ${shown} of ${total}`,
    incomplete: "There may be more than shown",
    notListed: (count) => `${count} more ${plural(count, "is", "are")} not listed yet. Sort out the ones above first.`
  },

  item: {
    involved: (money) => `${money} involved`,
    thisIsFine: "This is fine",
    thisIsFineFor: (title) => `This is fine: ${title}`,
    fixFor: (label, title) => `${label}: ${title}`,
    // Money hidden: no amount and nothing that says which way it went.
    moneyHidden: "Money is hidden. Show money totals to read this.",
    planNeutralTitle: "The plan needs a look"
  },

  // "Link these N clear pairs" on the group "Transfers waiting for their other
  // side" (docs/flows/check-flow.md, "Link clear pairs"). A pair is two
  // entries that are the same money moving between two of the person's own
  // accounts; "clear" is explained once, in the group.
  clear: {
    // The grouped line the clear pairs make in place of one card each.
    groupTitle: (count) => (count === 1
      ? "1 payment between your own accounts is not linked"
      : `${count} payments between your own accounts are not linked`),
    groupSummary: "Each one left one of your accounts and arrived in another for the same amount, a day or two apart, and nothing else could be its other side. Until they are linked, each is counted on its own.",
    groupMore: (count, first, last) => `and ${count} more${first ? (first === last ? `, ${first}` : `, ${first} to ${last}`) : ""}`,
    // Under the cards that are not clear pairs.
    rest: (count) => (count === 1 ? "1 more needs a look on its own." : `${count} more each need a look one at a time.`),
    button: (count) => (count === 1 ? "Link this clear pair" : `Link these ${count} clear pairs`),
    buttonFor: (count) => (count === 1 ? "Link this clear pair of transfers" : `Link these ${count} clear pairs of transfers`),
    title: (count) => (count === 1 ? "Link 1 clear pair" : `Link ${count} clear pairs`),
    loading: "Looking at the pairs…",
    summary: (count, first, last) => `${count} ${plural(count, "pair", "pairs")}${first ? (first === last ? ` in ${first}` : `, ${first} to ${last}`) : ""}`,
    rowFrom: (from, to) => `${from} → ${to}`,
    more: (count) => `and ${count} more`,
    effect: "Each pair will become one move between your accounts. Nothing is deleted.",
    // The real limit, said plainly: pairs come apart one at a time.
    noUndoAll: "If a pair is wrong, open it in Entries and choose Break connection. Both sides then become ordinary entries, one pair at a time.",
    capNote: (shown, remaining) => `This links the first ${shown}. ${remaining} more ${plural(remaining, "pair is", "pairs are")} still waiting afterwards.`,
    confirm: (count) => `Link ${count} ${plural(count, "pair", "pairs")}`,
    working: "Linking…",
    cancel: "Cancel",
    close: "Close",
    none: "There are no clear pairs to link any more.",
    result: (linked, skipped) => (skipped === 0
      ? `Linked ${linked} ${plural(linked, "pair", "pairs")}. 0 skipped.`
      : `Linked ${linked} ${plural(linked, "pair", "pairs")}. ${skipped} changed since you looked and ${plural(skipped, "was", "were")} skipped.`),
    loadFailed: "Could not look at the pairs. Nothing was changed. Try again.",
    linkFailed: "Nothing was linked. Check your connection and try again."
  },

  // Fixing on the page itself (docs/flows/check-flow.md, "Fixing and coming
  // back"): the button that does it, and the quiet one that opens the page.
  inPlace: {
    label: {
      link_pair: "Link these two",
      transfer: "Open transfer details",
      correct_settled: "Correct this",
      // A transfer out with no other side (payee-sheet.jsx).
      say_what: "Say what this is"
    },
    openInEntries: "Open in Entries",
    openInSplits: "Open in Splits",
    fixFailed: "Could not save that. Nothing was changed. Try again.",
    // Only the words around the Transfer details dialog; the dialog's own
    // words are the ones Entries shows.
    transfer: {
      title: "Transfer details",
      loading: "Looking at this transfer…",
      loadFailed: "Could not look at this transfer. Nothing was changed. Try again.",
      notATransfer: "This is no longer a transfer, so there is nothing to match."
    },
    // The small dialog before two sides are linked.
    pair: {
      title: "Link these two?",
      loading: "Looking at the two entries…",
      effect: "They are the same money moving between your accounts, so they will become one move. Nothing is deleted. You can unlink them from their details.",
      out: "Money out",
      in: "Money in",
      confirm: "Link these two",
      working: "Linking…",
      cancel: "Cancel",
      close: "Close",
      loadFailed: "Could not look at the two entries. Nothing was changed. Try again.",
      changed: "These two cannot be linked from here any more. Open the transfer to choose.",
      linkFailed: "Nothing was linked. Check your connection and try again."
    }
  },

  // The line that replaces the "Checking ..." line for a few seconds after a
  // fix, whether it was made on the page or on the page the person came back
  // from. Worked out from how many problems the list had before and has now.
  change: {
    fixed: (left) => (left === 0 ? "Fixed. Nothing left." : `Fixed. ${left} ${plural(left, "thing", "things")} left.`),
    unchanged: "Nothing changed."
  },

  // Friction fix 3: "Not in any bank file" (DOMAIN.md "Not In Any Bank
  // File"). The line under the heading, the row's buttons, and what the
  // page says after a move.
  unlisted: {
    intro: "These came from Apple Pay or were added by hand. The statement for that card and date is in, and it doesn't list them. Usually the tap was on another card, or the shop cancelled it.",
    moveTo: (account) => `Move to ${account}`,
    moveNote: (account) => `Moving keeps its category, note and split, and confirms it against ${account}'s row.`,
    moveAnother: "Move to another card",
    remove: "Remove",
    actionFor: (label, title) => `${label}: ${title}`,
    moving: "Moving…",
    moved: (account) => `Moved to ${account}.`,
    undo: "Undo",
    undoFor: (account) => `Undo moving to ${account}`,
    moveFailed: "Could not move this. Nothing was changed. Try again.",
    undoFailed: "Could not undo the move. Try again.",
    removeFailed: "Could not remove this. Nothing was changed. Try again.",
    loadingSplit: "Looking at this entry…"
  },

  hidden: {
    toggle: (count) => `Show hidden (${count})`,
    toggleOff: (count) => `Hide hidden (${count})`,
    title: "Hidden by you",
    detail: "You marked these as fine. They come back if the records behind them change.",
    showAgain: "Show again",
    showAgainFor: (title) => `Show again: ${title}`,
    notice: "Hidden.",
    undo: "Undo",
    undoFor: (title) => `Undo hiding: ${title}`,
    hideFailed: "Could not hide this. Try again.",
    restoreFailed: "Could not show this again. Try again."
  },

  unavailable: {
    title: "Could not check this",
    retry: "Try again"
  },

  errors: {
    loadFailedTitle: "Could not check your books",
    loadFailedDetail: "Check your connection and try again. Nothing was changed.",
    retry: "Try again",
    againFailedTitle: "Could not check again",
    againFailedDetail: "Showing the result from before."
  }
};
