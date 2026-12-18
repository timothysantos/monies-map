// The new look's Month page and its plan setup, as pure view-models (design.md
// "New look", "Month"; DOMAIN.md "Month Spend Plan"). Everything here reads
// GET /api/month-plan/spend's answer (src/domain/pages/month-spend-plan.ts)
// and the Month page's own plan rows; nothing is fetched or worked out that
// the server already worked out. Figures stay in minor units; the page
// formats them, and with money hidden it shows no amount, no tone and no
// word that reveals a sign.

// A difference of this many points or fewer reads as "in step" (as Home).
export const IN_STEP_POINTS = 4;
// A typed amount up to $10 million (the funding command's limit).
export const MAX_TYPED_MINOR = 1_000_000_000;
export const FUNDING_BASES = ["salaries", "usual", "last_month", "typed"];
// Step 1's "what it is now": keeps a plan made from its income rows.
export const CURRENT_FUNDING = "current";

const isObject = (value) => Boolean(value) && typeof value === "object";
const num = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);

/**
 * The plan read's answer, checked for the parts this page reads; anything
 * else is a failed read (the page offers Try again), never a half-drawn page.
 */
export function readSpendPlan(body) {
  if (!isObject(body) || typeof body.month !== "string" || !isObject(body.clock) || !isObject(body.setAside) || !Array.isArray(body.categories) || !isObject(body.fundingOptions)) {
    throw new Error("The month plan answer was not readable.");
  }
  return {
    ...body,
    categories: body.categories.filter(isObject),
    otherCategories: Array.isArray(body.otherCategories) ? body.otherCategories.filter(isObject) : [],
    setAside: { ...body.setAside, rows: Array.isArray(body.setAside.rows) ? body.setAside.rows.filter(isObject) : [] },
    billsOverMinor: num(body.billsOverMinor)
  };
}

/** Whether the month's funding was chosen in step 1 (not read from its income rows). */
export const hasSavedFunding = (plan) => Boolean(plan?.funding) && plan.funding.source !== "plan_income";

/**
 * Which screen the month opens on: `end` once it ended with a plan, `none`
 * for an ended month with nothing to measure, `setup` while no funding was
 * chosen for a month still to come or in progress, else `month`.
 */
export function openingScreen(plan) {
  if (!plan) return null;
  if (plan.clock.stage === "past") return plan.monthEnd ? "end" : "none";
  // A plan that exists already (from its income rows) opens on the month
  // (owner call, 2026-12-18); "change the plan" reaches step 1.
  return plan.funding ? "month" : "setup";
}

/**
 * What the page draws for its read: an error only when the first read
 * failed; once a plan is on screen a failed refresh keeps it (the shell's
 * refresh notice offers the retry).
 */
export function planReadState({ plan, failed }) {
  if (plan) return "ready";
  return failed ? "error" : "loading";
}

// A plan read older than this is read again when the page is shown again.
export const PLAN_STALE_MS = 30_000;

/**
 * Why the plan should be read again, or null: none yet (`first`), the
 * Month page under it was read afresh since (`page`: an entry, import,
 * split, Ask save or plan change cleared it, and the plan follows it), it
 * was invalidated, or it is older than PLAN_STALE_MS.
 */
export function rereadReason({ hasPlan, invalidated, updatedAt, now, pageSeen, staleMs = PLAN_STALE_MS }) {
  if (!hasPlan) return "first";
  if (!pageSeen) return "page";
  if (invalidated) return "invalidated";
  if (now - updatedAt > staleMs) return "stale";
  return null;
}

const wholeDollarsFormat = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 0, maximumFractionDigits: 0 });
const centsFormat = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * An amount as words: whole dollars, or with `exact` the cents when it has
 * any ("$12.60", never "$13"); dots with money hidden.
 */
export function moneyWords(minor, { shown, exact = false }) {
  if (!shown) return "••••";
  const value = Math.round(minor);
  return exact && value % 100 !== 0 ? centsFormat.format(value / 100) : wholeDollarsFormat.format(value / 100);
}

// "Floor to whole dollars" so "left" never offers more than is left;
// an overage is rounded up for the same reason.
const floorDollars = (minor) => Math.floor(minor / 100) * 100;
const ceilDollars = (minor) => Math.ceil(minor / 100) * 100;

function railsSentence(points) {
  if (!Number.isFinite(points)) return null;
  if (points > IN_STEP_POINTS) return { verdict: "ahead", points };
  if (points < -IN_STEP_POINTS) return { verdict: "behind", points: -points };
  return { verdict: "in_step", points: Math.abs(points) };
}

// With money hidden a bar is not filled and nothing is over: neither shows
// how near or past its plan a category is.
const hiddenBar = (bar, moneyShown) => (moneyShown ? bar : { ...bar, fill: 0, over: false });

function categoryBar(line) {
  const planned = num(line.plannedMinor);
  const spent = num(line.spentMinor);
  const over = num(line.overMinor) > 0;
  return {
    name: String(line.name ?? ""),
    plannedMinor: planned,
    spentMinor: spent,
    leftMinor: Math.max(0, planned - spent),
    overMinor: Math.max(0, spent - planned),
    over,
    // How far the name's bar is filled: spent against its plan.
    fill: planned > 0 ? Math.min(1, spent / planned) : spent > 0 ? 1 : 0
  };
}

/**
 * The month in progress (or one still to come): the big number, the money
 * against the month, the cash line, the categories as name bars, bills over
 * and the pace. `moneyShown` false keeps the shape and drops every amount,
 * tone and sign.
 * @param {any} plan @param {{ moneyShown: boolean }} options
 */
export function buildMonthView(plan, { moneyShown }) {
  const bar = (line) => hiddenBar(categoryBar(line), moneyShown);
  const rails = plan.rails;
  const stage = plan.clock.stage;
  if (!rails) {
    return { hasPlan: false, stage, categories: [], otherCategories: [], cash: null, billsOverMinor: null, pace: null };
  }
  const over = rails.leftMinor < 0;
  const monthPercent = Math.round(num(rails.moneyVsMonth?.daysGoneShare) * 100);
  const moneyPercent = Math.round(num(rails.moneyVsMonth?.spentShare) * 100);
  const cash = plan.cashTiming && stage === "current"
    ? {
      accountName: String(plan.cashTiming.accountName ?? ""),
      balanceMinor: num(plan.cashTiming.balanceMinor),
      shortMinor: num(plan.cashTiming.shortMinor),
      firstShortDate: String(plan.cashTiming.firstShortDate ?? ""),
      payments: (Array.isArray(plan.cashTiming.payments) ? plan.cashTiming.payments : []).map((payment) => String(payment?.payee ?? "")).filter(Boolean)
    }
    : null;
  return {
    hasPlan: true,
    month: plan.month,
    stage,
    over,
    planMinor: rails.planMinor,
    spentMinor: rails.spentMinor,
    // The big number: what is left, or how far over.
    bigMinor: over ? ceilDollars(-rails.leftMinor) : floorDollars(rails.leftMinor),
    // The big number's words (and its figure menu's title): "over" only
    // with money shown, so hidden money never says which side it is on.
    bigWord: moneyShown && over ? "over" : "left",
    tone: !moneyShown ? "hidden" : over ? "over" : "left",
    // How full the number is drawn: the share left (all of it when over, in
    // the rose tone; none when money is hidden).
    level: !moneyShown ? 0 : over ? 1 : num(rails.shareLeft),
    // Plan arithmetic, not a forecast: what is left over the days left.
    perDayMinor: !over && rails.perDayMinor !== null && rails.perDayMinor > 0 ? floorDollars(rails.perDayMinor) : null,
    daysLeft: num(rails.daysLeft),
    day: stage === "current" ? num(plan.clock.daysGone) + 1 : stage === "past" ? num(plan.clock.daysInMonth) : 0,
    days: num(plan.clock.daysInMonth),
    monthPercent,
    moneyPercent,
    moneyOver: moneyPercent > 100,
    // The one sentence, for the month in progress only (a month to come has
    // no month gone yet).
    sentence: moneyShown && stage === "current" ? railsSentence(rails.moneyVsMonth?.differencePoints) : null,
    cash,
    categories: plan.categories.map(bar),
    otherCategories: plan.otherCategories.filter((line) => num(line.spentMinor) > 0).map((line) => ({ name: String(line.name ?? ""), spentMinor: num(line.spentMinor) })),
    // Bills that cost more than planned: their overage is part of what was spent.
    billsOverMinor: moneyShown && plan.billsOverMinor > 0 ? plan.billsOverMinor : null,
    // "If this keeps up" (pace-facts.ts unchanged), quiet when it is quiet.
    pace: moneyShown && stage === "current" && plan.pace?.range && !plan.pace.quiet ? plan.pace : null,
    // The pace counts every expense, bills included: its plan is left to
    // spend plus the bills set aside.
    pacePlanMinor: rails.planMinor + num(plan.setAside?.billsMinor)
  };
}

/**
 * A month that has ended: what was kept (or went over) against the plan
 * for spending (left to spend plus the bills), each category under or over.
 * @param {any} plan @param {{ moneyShown: boolean }} options
 */
export function buildMonthEnd(plan, { moneyShown }) {
  const end = plan.monthEnd;
  if (!end) return null;
  const planMinor = num(plan.leftToSpendMinor) + num(plan.setAside?.billsMinor);
  const over = end.overMinor > 0;
  const plannedByName = new Map(plan.categories.map((line) => [String(line.name), line]));
  const categories = (Array.isArray(end.categories) ? end.categories : []).map((line) => {
    const source = plannedByName.get(String(line.name));
    return hiddenBar({
      ...categoryBar(source ?? { name: line.name, plannedMinor: 0, spentMinor: 0, overMinor: line.overMinor }),
      underMinor: num(line.underMinor),
      overMinor: num(line.overMinor),
      over: num(line.overMinor) > 0
    }, moneyShown);
  });
  return {
    over,
    bigMinor: over ? ceilDollars(end.overMinor) : floorDollars(end.keptMinor),
    bigWord: moneyShown && over ? "over" : "kept",
    keptMinor: end.keptMinor,
    overMinor: end.overMinor,
    planMinor,
    tone: !moneyShown ? "hidden" : over ? "over" : "kept",
    level: moneyShown ? 1 : 0,
    categories,
    // "Where the month went": the most spent first, or A to Z with money
    // hidden, so the order gives no amount away.
    spent: categories
      .filter((line) => line.spentMinor > 0)
      .sort(moneyShown ? (left, right) => right.spentMinor - left.spentMinor : (left, right) => left.name.localeCompare(right.name))
  };
}

// --- Step 1: what the month can spend --------------------------------------

/**
 * The options step 1 offers, from the plan read's fundingOptions: salaries
 * (with each person's), what usually comes in, last month's income (or why
 * not yet), and a typed amount. A month whose plan already exists from its
 * income rows (`plan_income`) first offers what it is now, chosen, so Next
 * keeps it rather than replacing it. `selected` is that, else the saved
 * basis, else the first option on offer, else typed.
 */
export function buildFundingChoices(plan) {
  const options = plan.fundingOptions ?? {};
  const salaries = options.salaries ?? null;
  const choices = [
    { basis: "salaries", amountMinor: salaries ? num(salaries.amountMinor) : null, available: Boolean(salaries) && num(salaries.amountMinor) > 0 },
    { basis: "usual", amountMinor: options.usual ? num(options.usual.amountMinor) : null, available: Boolean(options.usual) },
    { basis: "last_month", amountMinor: options.lastMonth ? num(options.lastMonth.amountMinor) : null, available: Boolean(options.lastMonth) },
    { basis: "typed", amountMinor: null, available: true }
  ];
  // Never saved as a basis: choosing it leaves the month as it is.
  const current = plan.funding?.source === "plan_income" && num(plan.funding.amountMinor) > 0
    ? { basis: CURRENT_FUNDING, amountMinor: num(plan.funding.amountMinor), available: true }
    : null;
  if (current) choices.unshift(current);
  const saved = hasSavedFunding(plan) && FUNDING_BASES.includes(plan.funding.source) ? plan.funding.source : null;
  const selected = current
    ? CURRENT_FUNDING
    : saved && choices.find((choice) => choice.basis === saved)?.available
      ? saved
      : choices.find((choice) => choice.basis !== "typed" && choice.available)?.basis ?? "typed";
  const people = (salaries?.people ?? []).map((person) => ({
    personId: String(person.personId ?? ""),
    name: String(person.name ?? ""),
    status: person.status,
    amountMinor: num(person.amountMinor),
    date: person.date ?? null,
    matchedLastThree: Boolean(person.matchedLastThree),
    extraMinor: num(person.extraMinor),
    usualDay: Number.isFinite(person.usualDay) ? person.usualDay : null
  }));
  return {
    fundedBy: String(options.fundedBy ?? ""),
    choices,
    selected,
    people,
    salariesMinor: salaries ? num(salaries.amountMinor) : null,
    // A typed amount saved before starts the field.
    typedMinor: hasSavedFunding(plan) ? plan.funding.amountMinor : null
  };
}

// A plain amount: digits, or thousands in groups of three after commas,
// with at most two decimals ("4,400", "4400.5"; never "1,0,0" or "4.400").
const TYPED_AMOUNT = /^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/;

/** "$4,400", "4400.50", "4,400" → minor units; null when it is not an amount. */
export function parseTypedAmount(text) {
  const trimmed = String(text ?? "").trim().replace(/^\$\s*/, "");
  if (!TYPED_AMOUNT.test(trimmed)) return null;
  const minor = Math.round(Number(trimmed.replace(/,/g, "")) * 100);
  return Number.isSafeInteger(minor) && minor >= 0 && minor <= MAX_TYPED_MINOR ? minor : null;
}

/** The amount the chosen option stands for (null: none to save). */
export function chosenFundingMinor(choices, basis, typedText) {
  if (basis === "typed") return parseTypedAmount(typedText);
  const choice = choices.choices.find((item) => item.basis === basis);
  return choice?.available ? choice.amountMinor : null;
}

/** POST /api/month-plan/funding's body for the chosen option. */
export function fundingRequest(plan, basis, amountMinor) {
  return { month: plan.month, viewId: plan.viewId, basis, amountMinor, scope: plan.scope };
}

/** Whether saving this would change nothing (the same basis and amount are saved). */
export function fundingUnchanged(plan, basis, amountMinor) {
  return hasSavedFunding(plan) && plan.funding.source === basis && plan.funding.amountMinor === amountMinor;
}

/**
 * What step 1's Next does with the chosen option: `move` on without saving
 * (what it is now, or the same basis and amount already saved, on this
 * visit or before), `save` it, `invalid` (no amount to save), or `hidden`:
 * with money hidden nothing is saved that the person cannot see.
 * @param {{ plan: any, choices: ReturnType<typeof buildFundingChoices>, basis: string, typedText?: string, savedFunding?: { basis: string, amountMinor: number } | null, moneyShown: boolean }} input
 */
export function fundingStepAction({ plan, choices, basis, typedText = "", savedFunding = null, moneyShown }) {
  const amountMinor = chosenFundingMinor(choices, basis, typedText);
  const unchanged = amountMinor !== null && (basis === CURRENT_FUNDING
    || (savedFunding?.basis === basis && savedFunding.amountMinor === amountMinor)
    || fundingUnchanged(plan, basis, amountMinor));
  if (unchanged) return { kind: "move", amountMinor };
  // Hidden first: an amount that cannot be typed or seen is held back, not "invalid".
  if (!moneyShown) return { kind: "hidden", amountMinor };
  if (amountMinor === null) return { kind: "invalid", amountMinor };
  return { kind: "save", amountMinor };
}

/**
 * What a save's answer means for the page. 409: what the option stands for
 * changed since the person looked (or the plan lines did): read again and
 * show the new amount, nothing was written. 503: the database is not ready,
 * said plainly. Anything else not ok: refused, with the server's words.
 * @param {number} status @param {any} body
 */
export function saveOutcome(status, body) {
  const message = typeof body?.error === "string" && body.error ? body.error : "";
  if (status >= 200 && status < 300 && body?.ok !== false) return { kind: "saved", message: "" };
  if (status === 409) return { kind: "changed", message };
  if (status === 503) return { kind: "unavailable", message };
  return { kind: "refused", message };
}

// --- Steps 2 and 3: the plan's lines ---------------------------------------

/**
 * The Month page's own view rows by id (view.monthPage.planSections), so a
 * spend plan line can be saved through its one stored row, as Plan Studio
 * does: a line made of several stored rows (the household's combined line),
 * or one shown at a share of a shared row, is read only here.
 */
function viewRowsById(planSections) {
  const byId = new Map();
  for (const section of Array.isArray(planSections) ? planSections : []) {
    for (const row of section?.rows ?? []) {
      if (row?.id) byId.set(row.id, row);
    }
  }
  return byId;
}

// A shared row (two people's split) is shown in a person's view at that
// person's share; the view row's sourcePlannedMinor is that share too
// (normalizePlanRowForView), so it is known by its ownership and splits.
const isSharedRow = (row) => row.ownershipType === "shared" || (Array.isArray(row.splits) && row.splits.length > 1);

function sourceOf(row, shownMinor, viewId) {
  if (!row) return { editable: false, reason: "many" };
  const ids = row.sourceRowIds?.length ? row.sourceRowIds : [row.id];
  if (ids.length !== 1 || row.isDraft) return { editable: false, reason: "many" };
  // In a person's view a shared line changes in the full plan, where its
  // split is shown.
  if (viewId !== "household" && isSharedRow(row)) return { editable: false, reason: "shared" };
  // What the stored row holds, from the Month page's rows (read afresh after
  // a save, sooner than the plan read): a line changed since refuses (409).
  return { editable: true, rowId: ids[0], expectedMinor: row.sourcePlannedMinor ?? row.plannedMinor ?? shownMinor };
}

/**
 * Step 2's lines: the set-aside rows (bills, saving, investing) with how
 * each saves. Step 3's lines: each everyday category line, then the
 * categories with a usual and no line yet (a new line can be added only in
 * a person's own view, where it is theirs).
 * @param {{ plan: any, planSections: any[], viewId: string, scope: string }} input
 */
export function buildPlanLines({ plan, planSections, viewId, scope }) {
  const rows = viewRowsById(planSections);
  const aside = plan.setAside.rows.map((row) => ({
    key: row.id,
    job: row.job,
    label: String(row.label ?? row.categoryName ?? ""),
    categoryName: String(row.categoryName ?? ""),
    dueDate: row.dueDate ?? null,
    savedMinor: num(row.plannedMinor),
    ...sourceOf(rows.get(row.id), num(row.plannedMinor), viewId)
  }));
  const canAdd = viewId !== "household" && scope !== "shared";
  const categories = [
    ...plan.categories.map((line) => {
      const ids = Array.isArray(line.rowIds) ? line.rowIds : [];
      // The household view's category lines stay read only (owner call,
      // 2026-12-18): each person splits their own.
      const source = viewId === "household"
        ? { editable: false, reason: "household" }
        : ids.length === 1 ? sourceOf(rows.get(ids[0]), num(line.plannedMinor), viewId) : { editable: false, reason: "many" };
      return { key: `line:${line.name}`, name: String(line.name), usualMinor: num(line.usualMinor), savedMinor: num(line.plannedMinor), isNew: false, ...source };
    }),
    ...plan.otherCategories.filter((line) => num(line.usualMinor) > 0).map((line) => ({
      key: `new:${line.name}`,
      name: String(line.name),
      usualMinor: num(line.usualMinor),
      savedMinor: 0,
      isNew: true,
      editable: canAdd,
      ...(canAdd ? {} : { reason: "new" })
    }))
  ];
  return { aside, categories };
}

const heldMinor = (line, held) => (held[line.key] === undefined ? line.savedMinor : held[line.key]);

/** Step 2's sums with the amounts held on the page. */
export function asideTotals(plan, lines, held) {
  const sum = (job) => lines.filter((line) => line.job === job).reduce((total, line) => total + heldMinor(line, held), 0);
  const billsMinor = sum("bill");
  const savingMinor = sum("save");
  const investingMinor = sum("invest");
  const totalMinor = billsMinor + savingMinor + investingMinor;
  const fundingMinor = num(plan.funding?.amountMinor);
  return { fundingMinor, billsMinor, savingMinor, investingMinor, totalMinor, leftToSpendMinor: fundingMinor - totalMinor };
}

/** Step 3's sums: left to spend less what the categories hold. */
export function splitTotals(plan, lines, held) {
  const leftToSpendMinor = num(plan.leftToSpendMinor);
  const givenMinor = lines.reduce((total, line) => total + heldMinor(line, held), 0);
  return { leftToSpendMinor, givenMinor, leftToSplitMinor: leftToSpendMinor - givenMinor };
}

/**
 * The lines with what was just saved on this visit (`saved`: key → amount),
 * until the plan is read again: an existing line holds its saved amount as
 * what it holds now, and a line just added stays read only, so Back then
 * Next sends nothing again (no false "changed since you looked").
 */
export function withSavedLines(lines, saved) {
  return lines.map((line) => {
    if (saved[line.key] === undefined || !line.editable) return line;
    if (line.isNew) return { ...line, savedMinor: saved[line.key], editable: false, reason: "added" };
    if (line.savedMinor === saved[line.key]) return line;
    return { ...line, savedMinor: saved[line.key], expectedMinor: saved[line.key] };
  });
}

/** "Fill with usual": each line that can change takes its usual (held, not saved). */
export function fillWithUsual(lines, held) {
  const next = { ...held };
  for (const line of lines) {
    if (line.editable && line.usualMinor > 0) next[line.key] = line.usualMinor;
  }
  return next;
}

/**
 * POST /api/month-plan/apply-changes's changes for the held amounts: an
 * update for each changed line saved through its one stored row (with what
 * it held, so a line changed since refuses the save), a new budget line for
 * a category given money in a person's view. Nothing for a line unchanged.
 * @param {any[]} lines @param {Record<string, number>} held
 * @param {{ newRowId?: () => string, ownerName?: string }} [options]
 */
export function buildPlanChanges(lines, held, { newRowId = () => `month-plan-${crypto.randomUUID()}`, ownerName = "" } = {}) {
  const changes = [];
  for (const line of lines) {
    if (!line.editable || held[line.key] === undefined || held[line.key] === line.savedMinor) continue;
    if (line.isNew) {
      if (!(held[line.key] > 0) || !ownerName) continue;
      changes.push({ action: "create", rowId: newRowId(), sectionKey: "budget_buckets", categoryName: line.name, label: line.name, plannedMinor: held[line.key], ownershipType: "direct", ownerName });
    } else {
      changes.push({ action: "update", rowId: line.rowId, expectedMinor: line.expectedMinor, plannedMinor: held[line.key] });
    }
  }
  return changes;
}

// A name longer than this many letters is held to a smaller size.
const LONG_WORD = 14;

// With money hidden every word is this size, so no size gives an amount away.
const HIDDEN_WORD_SIZE = 24;

/**
 * Words sized by money (the mocks' wordsplit): a word's size grows with the
 * square root of its share, so a line twice the money is not twice as tall.
 * With money hidden (`hidden`) every word is one size.
 */
export function wordSize(amountMinor, totalMinor, { name = "", min = 16, max = 44, hidden = false } = {}) {
  // A long name grows less, so it stays a word, not a paragraph.
  const top = String(name).length > LONG_WORD ? Math.min(max, 26) : max;
  if (hidden) return Math.min(top, HIDDEN_WORD_SIZE);
  const share = totalMinor > 0 ? Math.max(0, Math.min(1, amountMinor / totalMinor)) : 0;
  return Math.round(min + (top - min) * Math.sqrt(share));
}
