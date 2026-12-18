// Words for the new look's Month page and its plan setup (owner-approved
// mocks, 2026-12-18; design.md "New look", "Month"). Lower case, as the
// mocks set them; plain words, never the app's own state. Loaded with the
// new look's Month chunk only (new-look-month.jsx).
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const SHORT = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "2026-12" → "december". */
export const monthWord = (month) => MONTHS[Number(String(month).slice(5, 7)) - 1] ?? "";
/** "2026-11-25" → "25 nov". */
export const dayWords = (date) => `${Number(String(date).slice(8, 10))} ${SHORT[Number(String(date).slice(5, 7)) - 1] ?? ""}`;
const days = (count) => (count === 1 ? "1 day" : `${count} days`);
const ordinal = (day) => {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${{ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th"}`;
};

export const newLookMonthCopy = {
  label: (month) => `${monthWord(month)} and its plan`,
  loading: "reading the month…",
  failed: "The month could not be read.",
  retry: "Try again",
  month: {
    leftToSpend: "left to spend",
    overPlan: "over the plan",
    // "of $4,400 · about $88 a day for 14 days" (owner decision: keep both).
    sub: (plan, perDay, count) => `of ${plan} · about ${perDay} a day for ${days(count)}`,
    subOver: (plan) => `of ${plan}`,
    daysLeft: (count) => `${days(count)} left`,
    railsLabel: "Money against the month",
    monthRail: "the month",
    monthRailRight: (day, total) => `day ${day} of ${total}`,
    monthRailEnded: "ended",
    monthRailNotStarted: (date) => `starts ${dayWords(date)}`,
    moneyRail: "the money",
    moneyRailRight: (amount) => `${amount} spent`,
    ahead: (points) => [["money is ", ""], [`${points} points ahead`, "rose"], [" of the month", ""]],
    behind: (points) => [["money is ", ""], [`${points} points behind`, "mint"], [" the month", ""]],
    inStep: [["money and the month are ", ""], ["in step", "mint"]],
    // The scheduled check's shortfall this month (DOMAIN.md "Month Spend Plan", cash timing).
    cashLine: (account, balance) => `${account} has ${balance}`,
    cashLineHidden: (account) => `${account} may run short`,
    cashSub: (payments, date) => `${payments} due ${dayWords(date)} · from the account check`,
    cashShort: (amount) => `${amount} short`,
    categoriesLabel: "Spending by category, against the plan",
    leftOf: (plan) => `left of ${plan}`,
    over: (amount) => `+${amount}`,
    overOf: (plan) => `over ${plan}`,
    notInPlan: "not in the plan",
    billsOver: (amount) => `bills came to ${amount} more than planned`,
    changePlan: "change the plan",
    fullPlan: "the full plan",
    noCategories: "No categories in the plan yet.",
    noPlan: (month) => `${monthWord(month)} has no plan.`,
    setUp: "set it up",
    sideTitle: "how it's going"
  },
  end: {
    kept: "you kept",
    over: "you went over",
    sub: (plan) => `of a ${plan} plan`,
    under: (amount) => amount,
    underOf: (plan) => `under ${plan}`,
    overBy: (amount) => `+${amount}`,
    overOf: (plan) => `over ${plan}`,
    sideTitle: (month) => `where ${monthWord(month)} went`
  },
  setup: {
    step: (index) => `set up your month · ${index} of 3`,
    back: "back",
    next: "next",
    done: "done",
    savingNow: "saving…",
    fundingTitle: (month) => `what ${monthWord(month)} can spend`,
    fundingField: (month) => `for the whole of ${monthWord(month)}`,
    typeField: (month) => `type the amount for ${monthWord(month)}`,
    typeHint: "type it",
    baseOn: "or base it on",
    current: (amount) => `what it is now · ${amount}`,
    salaries: (amount) => `your salaries · ${amount}`,
    usual: (amount) => `what usually comes in · ${amount}`,
    lastMonth: (amount) => `last month · ${amount}`,
    lastMonthLater: "last month · after your first month",
    typed: "type an amount",
    salaryName: (name) => `${name} · salary`,
    salaryArrived: (date, matched) => `found on ${dayWords(date)}${matched ? " · same as last 3 months" : ""}`,
    salaryDue: (day) => `usually on the ${ordinal(day)} · not in yet`,
    salaryMissing: (month) => `didn't come in ${monthWord(month)}`,
    salaryNone: "no salary found",
    salaryExtra: (amount) => `${amount} extra · not counted`,
    fundedBy: (month, fundedBy) => `${capital(monthWord(month))} spends what came in during ${monthWord(fundedBy)}, so nothing waits on payday.`,
    typedAgainst: (difference, lower, salaries) => (lower
      ? `${difference} less than your salaries (${salaries}). The difference stays out of the plan.`
      : `${difference} more than your salaries (${salaries}).`),
    typedInvalid: "Type an amount, like 4,400.",
    hiddenNoSave: (month) => `Show money totals to change what ${monthWord(month)} can spend.`,
    asideTitle: "set aside first",
    asideTop: "left to spend",
    asideNote: "Bills, saving and investing come out first. Each word grows with the money it takes; the hollow number is what is left to spend.",
    bills: "bills",
    saving: "saving",
    investing: "investing",
    noAside: "Nothing set aside yet: no bills, saving or investing in this month's plan.",
    splitTitle: (amount) => `split the ${amount}`,
    splitTop: "left to split",
    splitTopOver: "more than there is",
    usualOf: (amount) => `usual ${amount}`,
    givenOf: (amount) => `given ${amount}`,
    due: (date) => `due ${dayWords(date)}`,
    noUsual: "no usual yet",
    fillUsual: "fill with usual",
    newLine: "new line",
    readOnlyMany: "set in more than one line: change it in the full plan",
    readOnlyShared: "shared with the household: change it in the full plan",
    readOnlyHousehold: "each of you sets this in your own view",
    justAdded: "just added",
    noNewHere: "add it from a person's view",
    amountLabel: (name) => `Amount for ${name}`,
    sideNextTitle: "what happens next",
    sideNextNote: "Step 2 sets those aside; step 3 splits the rest between categories.",
    sideSalariesTitle: "your salaries, for comparison",
    sideSplitTitle: (amount) => `then you split the ${amount}`,
    sideUsualTitle: "what each category usually takes",
    sideUsualRight: "last 3 months",
    sideUsualNote: "Bars show the usual against what you are giving it: red means you are planning less than you usually spend.",
    together: "together"
  },
  errors: {
    changed: "The plan changed since you looked. Here it is again; check it and tap again.",
    failed: "That could not be saved. Nothing changed.",
    unavailable: "This can't be saved yet. Nothing changed."
  }
};

function capital(text) {
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
}
