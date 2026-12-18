// The words on the To do cards at the top of Ask (docs/flows/
// reminders-flow.md; the section was "Reminders" until 2026-12-18). Fixed templates over the facts the rules found: no AI
// words anything here. It ships with the Ask route only, never the first
// screen (the Ask tab's cue has no words but its label). Plain words, no app
// jargon: AGENTS.md "Readability"; tests/reminders-copy-lint.test.mjs walks
// every string. A phrase about money takes the amount already formatted (or
// "••••" while money is hidden) and never says who owes whom while hidden.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dateParts(isoDate) {
  const [year, month, day] = String(isoDate ?? "").split("-").map(Number);
  if (!year || !month || !day) {
    return null;
  }
  return { year, month, day, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

// "Sun 18 Oct".
export function reminderDate(isoDate) {
  const parts = dateParts(isoDate);
  return parts ? `${WEEKDAYS[parts.weekday]} ${parts.day} ${MONTHS[parts.month - 1]}` : "";
}

// "6 Sep".
export function reminderShortDate(isoDate) {
  const parts = dateParts(isoDate);
  return parts ? `${parts.day} ${MONTHS[parts.month - 1]}` : "";
}

// "September" for 2026-09.
export function reminderMonthName(month) {
  const index = Number(String(month).slice(5, 7)) - 1;
  return LONG_MONTHS[index] ?? "";
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
// A pair named in one order on every title ("Ethan and Serene"), whoever
// owes whom; the sentence below says which way (Ask audit A17).
const pairNames = (first, second) => [first, second].sort((left, right) => left.localeCompare(right)).join(" and ");

// How often a price is charged, after the amount ("$12 a month").
const PRICE_EVERY = { monthly: "a month", quarterly: "every 3 months", half_yearly: "every 6 months", yearly: "a year" };
// One charge of each rhythm, for "its price for the 2 yearly charges before".
const PRICE_CHARGE = { quarterly: "charge", half_yearly: "charge", yearly: "yearly charge" };

export const remindersCopy = {
  heading: "To do",
  headingLabel: "To do",
  more: (count) => `${count} more`,
  fewer: "Show fewer",
  later: "Later",
  gotIt: "Got it",
  cancel: "Cancel",
  undo: "Undo",

  // When the list has nothing: one mint line (the waiting line alone is not something to do).
  empty: "Nothing needs you",

  // Card payments whose amount or shop the bank file will bring: never a To
  // do, never counted, one muted line at the end of the list.
  waitingOnBank: (count) => (count === 1
    ? "Waiting on the bank: 1 card payment will fill in when its statement comes in."
    : `Waiting on the bank: ${count} card payments will fill in when their statements come in.`),

  // Said when "This is fine" or a link could not be saved.
  saveFailed: "Could not save that. Nothing was changed. Try again.",

  cardBill: {
    title: (name, daysUntilDue) => {
      if (daysUntilDue > 1) return `${name} bill due in ${daysUntilDue} days`;
      if (daysUntilDue === 1) return `${name} bill due tomorrow`;
      if (daysUntilDue === 0) return `${name} bill due today`;
      if (daysUntilDue === -1) return `${name} bill was due yesterday`;
      return `${name} bill was due ${-daysUntilDue} days ago`;
    },
    // What has been paid since the statement, said without a figure while money is hidden.
    sentence: ({ dueText, overdue, paidText, hasPaid }) => {
      const due = overdue ? `Was due ${dueText}.` : `Due ${dueText}.`;
      if (!hasPaid) return `${due} Nothing paid to it since the statement.`;
      return `${due} ${paidText ? `${paidText} paid` : "Part of it paid"} since the statement.`;
    },
    open: "Open card",
    laterTitle: (name) => `${name} bill`,
    skip: { label: "Not for this bill", hint: "back for the next one" },
    elsewhere: { label: "Paid from another account", hint: "stops this bill's reminder" },
    laterNote: "This only hides it on this device. It goes away by itself once the payment shows in your records."
  },

  // Payments typed on the quick pad with only the amount, not described yet.
  quickWords: {
    title: (count, allToday) => `${count === 1 ? "1 payment" : `${count} payments`} from ${allToday ? "today" : "the last few days"} ${count === 1 ? "needs" : "need"} a few words`,
    sentence: "Only the amount was typed. Say what each one was in a few words, like: dinner.",
    open: "Add words",
    laterTitle: "Payments that need a few words",
    skip: { label: "Not for these", hint: "back for the next payment" },
    laterNote: "This only hides it on this device. It goes away once each payment has a few words, or after 3 days."
  },

  // The scheduled check, in Money insights' own words (DOMAIN.md "scheduled
  // check"): the latest statement balance can't cover the payments that
  // already repeat from the account. It never reassures.
  scheduledCheck: {
    title: ({ accountName, monthName, payee }) => `${accountName} won't cover ${monthName}'s ${payee} payments`,
    sentence: ({ dateText, shortText, shortDateText, hidden }) => (hidden
      ? `Going by the ${dateText} statement, it can't cover the payments due by ${shortDateText}.`
      : `Going by the ${dateText} statement, it is ${shortText} short for the payments due by ${shortDateText}.`),
    regular: "regular",
    open: "Open",
    laterTitle: (accountName) => `${accountName} payments`,
    laterNote: "This only hides it on this device. It goes away by itself once the payments fit."
  },

  // Check my books' Needs fixing (owner decision, 2026-12-18): the transfers
  // whose two sides are not linked, fixed here through the page's own dialog.
  needsFixing: {
    transfersTitle: (count) => (count === 1 ? "1 transfer is missing its other side" : `${count} transfers are missing their other side`),
    transfersSentence: "Money left one account and arrived in another. Linking keeps them out of spending.",
    link: (count) => (count === 1 ? "Link it" : count === 2 ? "Link both" : `Link all ${count}`),
    thisIsFine: "This is fine",
    open: "Open"
  },

  // Bank files sent from the share sheet that wait for Imports.
  waitingFiles: {
    title: (count) => (count === 1 ? "1 bank file you sent is waiting" : `${count} bank files you sent are waiting`),
    sentence: (dayText) => `Sent from your phone ${dayText}`,
    today: "today",
    yesterday: "yesterday",
    onDay: (dateText) => `on ${dateText}`,
    open: (count) => (count === 1 ? "Open it" : "Open them"),
    laterTitle: "Bank files you sent",
    laterNote: "This only hides it on this device. It goes away once the files are imported or removed."
  },

  // The Splits page's possible split links.
  splitLinks: {
    title: (count) => (count === 1 ? "1 bank row may already be on Splits" : `${count} bank rows may already be on Splits`),
    sentence: "Check them before they're added twice",
    open: "Review",
    laterTitle: "Bank rows that may be on Splits",
    laterNote: "This only hides it on this device. It goes away once each one is linked or set aside on Splits."
  },

  // Category suggestions in Settings (they used to be a number on the Settings tab).
  categorySuggestions: {
    title: (count) => (count === 1 ? "1 category suggestion to look at" : `${count} category suggestions to look at`),
    sentence: "From entries you've changed",
    open: "Review",
    laterTitle: "Category suggestions",
    laterNote: "This only hides it on this device. It goes away once each suggestion is added or set aside."
  },

  statement: {
    title: (name, monthName) => `${name}'s ${monthName} statement should be out`,
    sentence: (daysSinceExpected, expectedText, monthName) => (
      `It usually closes around ${expectedText}, about ${plural(daysSinceExpected, "day")} ago. Importing it checks ${monthName}'s spending.`
    ),
    open: "Import statement",
    laterTitle: (name, monthName) => `${name}'s ${monthName} statement`,
    skip: (nextMonthName) => ({ label: "Not for this statement", hint: `back for ${nextMonthName}'s` }),
    laterNote: "This only hides it on this device. It goes away by itself once the statement is imported."
  },

  splits: {
    settleUpTitle: ({ direction, otherName, fromName, toName, weeks }) => {
      const waiting = `waiting ${plural(weeks, "week")}`;
      return direction === "between"
        ? `Settle-up between ${pairNames(fromName, toName)} ${waiting}`
        : `Settle-up with ${otherName} ${waiting}`;
    },
    settleUpSentence: ({ direction, otherName, fromName, toName, dateText, hidden }) => {
      if (hidden) return `Agreed on ${dateText} to even out your shared costs.`;
      if (direction === "between") return `On ${dateText} ${fromName} agreed to pay ${toName} this to even out their shared costs.`;
      return direction === "you_owe"
        ? `On ${dateText} you agreed to pay ${otherName} this to even out your shared costs.`
        : `On ${dateText} ${otherName} agreed to pay you this to even out your shared costs.`;
    },
    balanceTitle: ({ direction, otherName, fromName, toName, weeks }) => {
      const waiting = `waiting ${plural(weeks, "week")}`;
      return direction === "between"
        ? `Shared costs between ${pairNames(fromName, toName)} ${waiting}`
        : `Shared costs with ${otherName} ${waiting}`;
    },
    balanceSentence: ({ direction, otherName, fromName, toName, groupName, dateText, hidden }) => {
      if (hidden) return `In ${groupName}, shared costs have been open since ${dateText}.`;
      if (direction === "between") return `In ${groupName}, ${fromName} owes ${toName} for costs open since ${dateText}.`;
      return direction === "you_owe"
        ? `In ${groupName}, you owe ${otherName} for costs open since ${dateText}.`
        : `In ${groupName}, ${otherName} owes you for costs open since ${dateText}.`;
    },
    open: "Open Splits",
    laterTitle: (name) => `Shared costs with ${name}`,
    laterTitleHousehold: "Shared costs",
    skip: { label: "Not for this balance", hint: "back if it changes" },
    laterNote: "This only hides it on this device. It goes away by itself once it is settled up."
  },

  price: {
    // Every 3 or 6 months reads "every 3 months" (owner decision, 2026-12-02:
    // the rhythm is the repeating charge's, in any category).
    title: ({ payeeName, newText, period, hidden }) => (
      hidden ? `${payeeName}'s price changed` : `${payeeName} now costs ${newText} ${PRICE_EVERY[period] ?? PRICE_EVERY.monthly}`
    ),
    sentence: ({ oldText, higher, priorCount, period, dateText, hidden }) => {
      if (hidden) return `Its first new charge was on ${dateText}.`;
      const before = period === "monthly" || !PRICE_EVERY[period] ? plural(priorCount, "month") : plural(priorCount, PRICE_CHARGE[period]);
      return `${higher ? "Up" : "Down"} from ${oldText}, its price for the ${before} before. First new charge on ${dateText}.`;
    },
    open: "See charges"
  },

  // December only: room left in a tax relief already started (DOMAIN.md
  // "Tax Relief"). It states the room and the deadline; it never says how
  // much tax a top-up saves and never tells anyone what to do.
  taxRelief: {
    title: (daysLeft) => (daysLeft <= 0 ? "Last day to use this year's tax reliefs" : `${plural(daysLeft, "day")} left to use this year's tax reliefs`),
    // One person's room, then the next: "Ethan: $9,300 more in SRS top-ups would still count."
    line: ({ name, parts, withName }) => `${withName ? `${name}: ` : ""}${parts.join(" and ")} would still count.`,
    part: (amountText, relief) => `${amountText} more in ${relief}`,
    reliefs: { srs: "SRS top-ups", cpf_self: "CPF cash top-ups for yourself", cpf_family: "CPF cash top-ups for family" },
    hiddenSentence: "Some of this year's tax relief limits are not full yet. Gifts and top-ups count when they are made by 31 Dec.",
    open: "Open Summary",
    laterTitle: "Tax reliefs",
    skip: { label: "Not for this year", hint: "back next December" },
    laterNote: "This only hides it on this device."
  },

  monthClose: {
    // Only what is left of a month whose statements are all in (month-done.ts).
    title: (monthName, allDone) => (allDone ? `${monthName} is all in` : `${monthName} is nearly done`),
    allInSentence: "Every statement is in and nothing is left to check.",
    sentence: (leftCount) => (leftCount === 1 ? "One thing is left. Everything else checks out." : `${leftCount} things are left. Everything else checks out.`),
    // Part of what is left is a Splits balance its own card already shows.
    sentenceSplitsElsewhere: (leftCount) => (leftCount === 1 ? "One thing is left here, and Splits has its own card." : `${leftCount} things are left here, and Splits has its own card.`),
    open: (monthName) => `Open ${monthName}`,
    laterTitle: (monthName) => `${monthName}'s checks`,
    skip: { label: "Not for this month", hint: "back for the next month" },
    laterNote: "This only hides it on this device.",
    checks: {
      other: {
        label: "Left in Other (no category)",
        value: (count) => (count === 0 ? "None" : plural(count, "entry", "entries"))
      },
      splits: {
        label: "Splits to settle",
        none: "Nothing to settle",
        many: (count) => `${count} to settle`,
        withName: (name) => `with ${name}`
      },
      estimates: { label: "Foreign currency estimates", value: (count) => `${count} not confirmed by the bank yet` }
    }
  },

  laterSheet: {
    title: "Remind me later",
    close: "Close",
    tomorrow: "Tomorrow",
    inThreeDays: "In 3 days",
    nextWeek: "Next week"
  },

  folded: {
    until: (dateText) => `Back on ${dateText}`,
    skipped: "Hidden on this device",
    gotIt: "Got it"
  },

  // Said in plain words while money is hidden: never the amount, never who owes.
  hiddenAmount: "••••"
};
