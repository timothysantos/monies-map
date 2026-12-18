// What the reminder cards show and what this device remembers
// (src/client/reminders-model.js, reminders-device-state.js,
// reminders-actions.js, reminders-api.js): how many cards, "N more", the
// words and money on each, hidden money, Later and its dates, what is
// remembered across a reload and with storage blocked, what the Ask tab's dot
// counts. All of it pure over given facts and a given day.
import assert from "node:assert/strict";
import test from "node:test";

import { readReminders, remindersEndpoint } from "../src/client/reminders-api.js";
import {
  hideReminder,
  laterUntil,
  markChecklistDoneShown,
  markChecklistOpen,
  markRemindersSeen,
  pruneReminderItems,
  showReminderAgain
} from "../src/client/reminders-actions.js";
import {
  EMPTY_REMINDER_STATE,
  REMINDERS_STORAGE_KEY,
  isReminderHidden,
  reminderDeviceState,
  unseenReminders
} from "../src/client/reminders-device-state.js";
import { PHONE_CARD_LIMIT, DOCK_CARD_LIMIT, buildReminderList, cardLimitFor, coveredSignalKeys, laterChoices, monthCardShows, nextMondayAfter, reminderTarget } from "../src/client/reminders-model.js";
import { composeCheckInHeadline } from "../src/client/check-in-headline.js";
import { cardBillSignal } from "../src/domain/money-signals/shared-signals.ts";

const TODAY = "2026-10-12"; // a Monday

const format = (minor, currency) => `$${(minor / 100).toFixed(2)}${currency === "SGD" ? "" : ` ${currency}`}`;

const cardBill = (extra = {}) => ({
  key: "card_bill:uob:2026-09", kind: "card_bill", accountId: "uob", accountName: "UOB PRVI Miles", statementMonth: "2026-09",
  dueDate: "2026-10-18", daysUntilDue: 6, leftMinor: 52773, paidMinor: 0, currency: "SGD", ...extra
});
const statement = (extra = {}) => ({
  key: "statement:ocbc:2026-09", kind: "statement_missing", accountId: "ocbc", accountName: "OCBC 365 Card", statementMonth: "2026-09",
  expectedOn: "2026-09-30", daysSinceExpected: 12, ...extra
});
const settleUp = (extra = {}) => ({
  key: "splits:settle_up:cp-1", kind: "splits_waiting", variant: "settle_up", fromName: "Serene", toName: "Ethan", direction: "you_owe",
  amountMinor: 104724, currency: "SGD", sinceDate: "2026-09-06", weeks: 5, ...extra
});
const price = (extra = {}) => ({
  key: "price:monthly|SPOTIFY:2026-10-07", kind: "price_change", payeeName: "Spotify", period: "monthly", fromMinor: 1598, toMinor: 1798,
  firstNewChargeDate: "2026-10-07", priorChargeCount: 11, currency: "SGD", ...extra
});
const monthClose = (extra = {}) => ({
  key: "month_close:2026-09", kind: "month_close", month: "2026-09", allDone: false,
  // Only what is left (month-done.ts): here, Splits.
  checks: [
    { id: "splits", done: false, count: 1, amountMinor: 104724, currency: "SGD", withName: "Ethan" }
  ],
  ...extra
});

function list(reminders, overrides = {}) {
  return buildReminderList({ reminders, state: EMPTY_REMINDER_STATE, today: TODAY, hidden: false, formatMoney: format, limit: PHONE_CARD_LIMIT, ...overrides });
}

// A browser's localStorage, in memory, or one that throws.
function installStorage(kind = "memory") {
  const data = new Map();
  const storage = kind === "blocked"
    ? { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }
    : { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  Object.defineProperty(globalThis, "window", { value: { localStorage: storage, addEventListener() {}, removeEventListener() {} }, configurable: true, writable: true });
  reminderDeviceState.reset();
  return data;
}
test.afterEach(() => {
  delete globalThis.window;
  reminderDeviceState.reset();
});

test("a phone shows 2 cards and '1 more', the docked panel 3; 'N more' opens the rest in place", () => {
  const all = [cardBill(), statement(), settleUp(), price()];
  assert.equal(cardLimitFor("page"), PHONE_CARD_LIMIT);
  assert.equal(cardLimitFor("popup"), PHONE_CARD_LIMIT);
  assert.equal(cardLimitFor("docked"), DOCK_CARD_LIMIT);
  const phone = list(all);
  assert.deepEqual(phone.entries.map((entry) => entry.key), ["card_bill:uob:2026-09", "statement:ocbc:2026-09"]);
  assert.deepEqual([phone.total, phone.more], [4, 2]);
  const dock = list(all, { limit: DOCK_CARD_LIMIT });
  assert.deepEqual([dock.entries.length, dock.more], [3, 1]);
  const open = list(all, { expanded: true });
  assert.deepEqual([open.entries.length, open.more], [4, 0]);
  // Three on a phone is "1 more".
  assert.equal(list(all.slice(0, 3)).more, 1);
  assert.equal(list(all.slice(0, 2)).more, 0);
});

test("payments that need a few words: one card, its count and day in words, no figure, opening the quick pad's list for that person", () => {
  const quick = { key: "quick_words:person-serene:txn-c", kind: "quick_words", personId: "person-serene", personName: "Serene", count: 3, allToday: true, newestDate: TODAY };
  for (const hidden of [false, true]) {
    const [card] = list([quick], { hidden }).entries;
    assert.equal(card.title, "3 payments from today need a few words");
    assert.equal(card.sentence, "Only the amount was typed. Say what each one was in a few words, like: dinner.");
    assert.equal(card.amountText, "");
    assert.equal(card.primaryLabel, "Add words");
    assert.deepEqual(card.target, { pathname: "/ask", extra: {}, pad: "words", personId: "person-serene" });
  }
  assert.equal(list([{ ...quick, count: 1, allToday: false }]).entries[0].title, "1 payment from the last few days needs a few words");
  const later = laterChoices(quick, TODAY);
  assert.deepEqual(later.skips.map((skip) => skip.label), ["Not for these"]);
  assert.equal(later.days.length, 3);
});

test("no To do, or only ones put away, is an empty list", () => {
  assert.deepEqual(list([]), { entries: [], total: 0, more: 0, isEmpty: true, canSayNothing: true, waitingLine: null });
  const state = { v: 1, items: { "card_bill:uob:2026-09": { skip: true, at: TODAY }, "statement:ocbc:2026-09": { until: "2026-10-13", at: TODAY } } };
  assert.equal(list([cardBill(), statement()], { state }).total, 0);
  // A Later that has come due shows again.
  const due = { v: 1, items: { "statement:ocbc:2026-09": { until: "2026-10-12", at: "2026-10-09" } } };
  assert.equal(list([statement()], { state: due }).total, 1);
});

test("the card bill says what is due, what is left and keeps plain ink until it is late", () => {
  const [card] = list([cardBill()]).entries;
  assert.deepEqual(
    [card.title, card.sentence, card.amountText, card.amountTone, card.primaryLabel, card.quiet],
    ["UOB PRVI Miles bill due in 6 days", "Due Sun 18 Oct. Nothing paid to it since the statement.", "$527.73", "neutral", "Open card", "later"]
  );
  const [part] = list([cardBill({ paidMinor: 20000, leftMinor: 32773 })]).entries;
  assert.equal(part.sentence, "Due Sun 18 Oct. $200.00 paid since the statement.");
  const [late] = list([cardBill({ daysUntilDue: -7, dueDate: "2026-10-05" })]).entries;
  assert.deepEqual([late.title, late.sentence, late.amountTone], ["UOB PRVI Miles bill was due 7 days ago", "Was due Mon 5 Oct. Nothing paid to it since the statement.", "short"]);
  assert.equal(list([cardBill({ daysUntilDue: 1 })]).entries[0].title, "UOB PRVI Miles bill due tomorrow");
  assert.equal(list([cardBill({ daysUntilDue: 0 })]).entries[0].title, "UOB PRVI Miles bill due today");
  assert.equal(list([cardBill({ daysUntilDue: -1 })]).entries[0].title, "UOB PRVI Miles bill was due yesterday");
});

test("with money hidden no amount shows, no tone, and no sentence says who owes whom", () => {
  const entries = list([cardBill({ paidMinor: 1000, leftMinor: 51773, daysUntilDue: -3, dueDate: "2026-10-09" }), settleUp(), price(), monthClose()], { hidden: true, expanded: true }).entries;
  const text = JSON.stringify(entries);
  assert.doesNotMatch(text, /\$\d/);
  assert.doesNotMatch(text, /527|1,047|1047|17\.98|15\.98|104724/);
  const [bill, splits, priceCard, close] = entries;
  assert.equal(bill.amountText, "••••");
  assert.equal(bill.amountTone, "neutral");
  assert.equal(bill.sentence, "Was due Fri 9 Oct. Part of it paid since the statement.");
  assert.equal(splits.amountText, "••••");
  assert.equal(splits.amountTone, "neutral");
  // "Agreed on 6 Sep to even out your shared costs", never "you agreed to pay him".
  assert.equal(splits.sentence, "Agreed on 6 Sep to even out your shared costs.");
  assert.doesNotMatch(splits.sentence, /you agreed|pay him|pay her|owe/i);
  assert.equal(priceCard.title, "Spotify's price changed");
  assert.equal(priceCard.amountText, "••••");
  assert.deepEqual(close.rows.find((row) => row.id === "splits").amountText, "••••");
  assert.equal(close.rows.find((row) => row.id === "splits").amountTone, "neutral");
});

test("a Splits card names the other person from the viewer's side, with the money tone of a debt or a credit", () => {
  const [owe] = list([settleUp()]).entries;
  assert.deepEqual(
    [owe.title, owe.sentence, owe.amountText, owe.amountTone, owe.personName],
    ["Settle-up with Ethan waiting 5 weeks", "On 6 Sep you agreed to pay Ethan this to even out your shared costs.", "$1047.24", "short", "Ethan"]
  );
  const [owed] = list([settleUp({ direction: "owed_to_you", fromName: "Ethan", toName: "Serene" })]).entries;
  assert.deepEqual([owed.title, owed.sentence, owed.amountTone], ["Settle-up with Ethan waiting 5 weeks", "On 6 Sep Ethan agreed to pay you this to even out your shared costs.", "in"]);
  const [between] = list([settleUp({ direction: "between", fromName: "Serene", toName: "Ethan" })]).entries;
  // The pair is named in one order on every title, whoever owes whom (Ask
  // audit A17); the sentence says which way.
  assert.deepEqual([between.title, between.sentence, between.amountTone, between.personName], [
    "Settle-up between Ethan and Serene waiting 5 weeks", "On 6 Sep Serene agreed to pay Ethan this to even out their shared costs.", "neutral", ""
  ]);
  const [other] = list([settleUp({ direction: "between", fromName: "Ethan", toName: "Serene" })]).entries;
  assert.equal(other.title, "Settle-up between Ethan and Serene waiting 5 weeks");
  assert.equal(other.sentence, "On 6 Sep Ethan agreed to pay Serene this to even out their shared costs.");
  const [balance] = list([settleUp({ variant: "group_balance", direction: "between", fromName: "Serene", toName: "Ethan", groupName: "Japan trip", sinceDate: "2026-06-06", weeks: 23 })]).entries;
  assert.equal(balance.title, "Shared costs between Ethan and Serene waiting 23 weeks");
  const [group] = list([settleUp({ variant: "group_balance", groupName: "Bali trip", sinceDate: "2026-09-10", weeks: 4 })]).entries;
  assert.deepEqual([group.title, group.sentence], ["Shared costs with Ethan waiting 4 weeks", "In Bali trip, you owe Ethan for costs open since 10 Sep."]);
});

test("the statement and price cards say what is expected and what changed", () => {
  const [missing] = list([statement()]).entries;
  assert.deepEqual([missing.title, missing.sentence, missing.primaryLabel], [
    "OCBC 365 Card's September statement should be out",
    "It usually closes around 30 Sep, about 12 days ago. Importing it checks September's spending.",
    "Import statement"
  ]);
  const [change] = list([price()]).entries;
  assert.deepEqual([change.title, change.sentence, change.amountText, change.quiet, change.later], [
    "Spotify now costs $17.98 a month",
    "Up from $15.98, its price for the 11 months before. First new charge on 7 Oct.",
    "+$2.00",
    "got-it",
    null
  ]);
  const [yearly] = list([price({ period: "yearly", fromMinor: 12000, toMinor: 10000, priorChargeCount: 2 })]).entries;
  assert.deepEqual([yearly.title, yearly.sentence, yearly.amountText], [
    "Spotify now costs $100.00 a year", "Down from $120.00, its price for the 2 yearly charges before. First new charge on 7 Oct.", "-$20.00"
  ]);
});

test("a month's card lists only what is left, each row with its one action, and no checklist of what passed", () => {
  const [card] = list([monthClose()]).entries;
  assert.deepEqual([card.title, card.sentence, card.primaryLabel], ["September is nearly done", "One thing is left. Everything else checks out.", "Open September"]);
  assert.equal(card.progress, undefined, "no progress dots: nothing that passed is shown");
  assert.deepEqual(card.rows.map((row) => [row.id, row.done, row.label, row.value, row.amountText, Boolean(row.target)]), [
    ["splits", false, "Splits to settle", "with Ethan", "$1047.24", true]
  ]);
  assert.deepEqual(card.rows[0].target, { pathname: "/splits", extra: {} });
  const open = monthClose({ checks: [
    { id: "other", done: false, count: 3 },
    { id: "estimates", done: false, count: 1 },
    { id: "splits", done: false, count: 2 }
  ] });
  const [many] = list([open]).entries;
  assert.deepEqual(many.rows.map((row) => [row.label, row.value, row.target?.pathname, row.target?.hash ?? ""]), [
    ["Left in Other (no category)", "3 entries", "/entries", ""],
    ["Foreign currency estimates", "1 not confirmed by the bank yet", "/month", "#month-wrap-up"],
    ["Splits to settle", "2 to settle", "/splits", ""]
  ]);
  assert.deepEqual(many.rows[0].target.extra, { month: "2026-09", entry_category: "Other" });
  assert.equal(many.sentence, "3 things are left. Everything else checks out.");
});

test("with a Splits card saying part of what is left, the month's card never claims everything else checks out", () => {
  const covered = monthClose({ checks: [{ id: "other", done: false, count: 2 }], coveredBy: [settleUp().key], coveredSplitsCount: 1 });
  const entries = list([covered, settleUp()]).entries;
  const card = entries.find((entry) => entry.kind === "month_close");
  assert.equal(card.sentence, "One thing is left here, and Splits has its own card.");
  assert.deepEqual(card.rows.map((row) => row.id), ["other"]);
  // Only the covered balance and its card showing: the month's card has nothing of its own.
  const onlyCovered = monthClose({ checks: [], coveredBy: [settleUp().key], coveredSplitsCount: 1 });
  assert.deepEqual(list([onlyCovered, settleUp()]).entries.map((entry) => entry.kind), ["splits_waiting"]);
  assert.equal(monthCardShows(onlyCovered, EMPTY_REMINDER_STATE, TODAY), false, "never remembered as shown open");
  assert.deepEqual(unseenReminders([onlyCovered], EMPTY_REMINDER_STATE, TODAY), [], "and it never lights the dot");
});

test("a Splits card put away on this device gives its balance back to the month's card", () => {
  const hidden = { v: 1, items: { [settleUp().key]: { skip: true, at: TODAY } } };
  const onlyCovered = monthClose({ checks: [], coveredBy: [settleUp().key], coveredSplitsCount: 1 });
  const [card] = list([onlyCovered, settleUp()], { state: hidden }).entries;
  assert.equal(card.kind, "month_close");
  assert.deepEqual(card.rows.map((row) => [row.id, row.value, row.target?.pathname]), [["splits", "1 to settle", "/splits"]]);
  assert.equal(card.sentence, "One thing is left. Everything else checks out.");
  assert.equal(monthCardShows(onlyCovered, hidden, TODAY), true);
  assert.equal(unseenReminders([onlyCovered], hidden, TODAY).length, 1);
  // Added to a Splits row of its own: the counts add up.
  const both = monthClose({ checks: [{ id: "splits", done: false, count: 1, amountMinor: 800, currency: "SGD", withName: "Ethan" }], coveredBy: [settleUp().key], coveredSplitsCount: 1 });
  const [merged] = list([both, settleUp()], { state: hidden }).entries;
  assert.deepEqual(merged.rows.map((row) => [row.value, row.amountText]), [["2 to settle", ""]]);
});

test("a finished checklist shows one 'all in' line, only if this device showed it open, and once", () => {
  const done = monthClose({ allDone: true });
  assert.equal(list([done]).total, 0);
  const shownOpen = { v: 1, items: { [done.key]: { open: true, at: "2026-10-05" } } };
  const [line] = list([done], { state: shownOpen }).entries;
  assert.deepEqual([line.kind, line.title], ["month_all_in", "September is all in"]);
  const afterwards = { v: 1, items: { [done.key]: { open: true, doneShown: true, at: TODAY } } };
  assert.equal(list([done], { state: afterwards }).total, 0);
  // The visit that showed it keeps the line after it is marked as shown.
  assert.equal(list([done], { state: afterwards, allInKeys: new Set([done.key]) }).entries[0].kind, "month_all_in");
});

test("Later offers Tomorrow, In 3 days and Next week with their dates, then one 'not for this one'", () => {
  const choices = laterChoices(cardBill(), TODAY);
  assert.deepEqual(choices.days.map((day) => [day.label, day.date, day.dateText]), [
    ["Tomorrow", "2026-10-13", "Tue 13 Oct"],
    ["In 3 days", "2026-10-15", "Thu 15 Oct"],
    ["Next week", "2026-10-19", "Mon 19 Oct"]
  ]);
  assert.deepEqual(choices.skips.map((skip) => skip.label), ["Not for this bill", "Paid from another account"]);
  assert.deepEqual(laterChoices(statement(), TODAY).skips, [{ label: "Not for this statement", hint: "back for October's" }]);
  assert.deepEqual(laterChoices(settleUp(), TODAY).skips.map((skip) => skip.label), ["Not for this balance"]);
  assert.deepEqual(laterChoices(monthClose(), TODAY).skips.map((skip) => skip.label), ["Not for this month"]);
  assert.equal(laterChoices(price(), TODAY), null);
  // The coming Monday is never today, and counts from any weekday.
  assert.equal(nextMondayAfter("2026-10-12"), "2026-10-19");
  assert.equal(nextMondayAfter("2026-10-18"), "2026-10-19");
  assert.equal(nextMondayAfter("2026-10-16"), "2026-10-19");
});

test("each card opens the page that settles it, and a checklist row its own", () => {
  assert.deepEqual(reminderTarget(cardBill()), { pathname: "/entries", extra: { entry_wallet: "uob" } });
  assert.deepEqual(reminderTarget(statement()), { pathname: "/imports", extra: {} });
  assert.deepEqual(reminderTarget(settleUp()), { pathname: "/splits", extra: {} });
  assert.deepEqual(reminderTarget(price()), { pathname: "/entries", extra: { entry_search: "Spotify" } });
  // A month's card opens the Month page at its wrap-up card, and so does its estimates row.
  assert.deepEqual(reminderTarget(monthClose()), { pathname: "/month", extra: { month: "2026-09" }, hash: "#month-wrap-up" });
  assert.deepEqual(reminderTarget(monthClose(), "estimates"), { pathname: "/month", extra: { month: "2026-09" }, hash: "#month-wrap-up" });
});

test("a choice folds the card into one line for the visit, and Undo brings it back", () => {
  const folded = { "card_bill:uob:2026-09": { until: "2026-10-15" }, "price:monthly|SPOTIFY:2026-10-07": { gotIt: true }, "statement:ocbc:2026-09": { skipped: true } };
  const state = { v: 1, items: { "card_bill:uob:2026-09": { until: "2026-10-15", at: TODAY } } };
  const result = list([cardBill(), statement(), price()], { folded, state, expanded: true });
  assert.deepEqual(result.entries.map((entry) => [entry.kind, entry.text]), [
    ["folded", "Back on Thu 15 Oct"],
    ["folded", "Hidden on this device"],
    ["folded", "Got it"]
  ]);
});

test("the device remembers Later, hiding and what Ask showed, across a reload, and prunes after 90 days", () => {
  const data = installStorage();
  laterUntil("statement:ocbc:2026-09", "2026-10-15", TODAY);
  hideReminder("card_bill:uob:2026-09", TODAY);
  markRemindersSeen(["splits:settle_up:cp-1"], TODAY);
  const stored = JSON.parse(data.get(REMINDERS_STORAGE_KEY));
  assert.deepEqual(stored, {
    v: 1,
    items: {
      "statement:ocbc:2026-09": { until: "2026-10-15", seen: false, at: TODAY },
      "card_bill:uob:2026-09": { skip: true, at: TODAY },
      "splits:settle_up:cp-1": { seen: true, at: TODAY }
    }
  });
  // A reload reads the same.
  reminderDeviceState.reset();
  assert.deepEqual(reminderDeviceState.getSnapshot(), stored);
  assert.equal(isReminderHidden(stored.items["statement:ocbc:2026-09"], TODAY), true);
  assert.equal(isReminderHidden(stored.items["statement:ocbc:2026-09"], "2026-10-15"), false);
  assert.equal(isReminderHidden(stored.items["card_bill:uob:2026-09"], "2027-01-01"), true);

  showReminderAgain("card_bill:uob:2026-09", TODAY);
  assert.deepEqual(reminderDeviceState.getSnapshot().items["card_bill:uob:2026-09"], { seen: false, at: TODAY });

  // Entries untouched for 90 days go; younger ones stay.
  const items = { old: { skip: true, at: "2026-07-01" }, edge: { skip: true, at: "2026-07-14" }, fresh: { skip: true, at: "2026-10-01" }, broken: null };
  assert.deepEqual(Object.keys(pruneReminderItems(items, TODAY)), ["edge", "fresh"]);
});

test("with storage blocked every reminder shows, choices still hold for the page, and nothing throws", () => {
  installStorage("blocked");
  assert.deepEqual(reminderDeviceState.getSnapshot(), EMPTY_REMINDER_STATE);
  assert.equal(list([cardBill(), statement()]).total, 2);
  assert.doesNotThrow(() => laterUntil("statement:ocbc:2026-09", "2026-10-15", TODAY));
  assert.equal(reminderDeviceState.getSnapshot().items["statement:ocbc:2026-09"].until, "2026-10-15");
  assert.equal(list([cardBill(), statement()], { state: reminderDeviceState.getSnapshot() }).total, 1);
  // Unreadable stored text is as good as none.
  const data = installStorage();
  data.set(REMINDERS_STORAGE_KEY, "{not json");
  reminderDeviceState.reset();
  assert.deepEqual(reminderDeviceState.getSnapshot(), EMPTY_REMINDER_STATE);
  data.set(REMINDERS_STORAGE_KEY, JSON.stringify({ v: 2, items: {} }));
  reminderDeviceState.reset();
  assert.deepEqual(reminderDeviceState.getSnapshot(), EMPTY_REMINDER_STATE);
});

test("the dot counts only reminders this device has not seen: a new one, or one back from Later", () => {
  const reminders = [cardBill(), statement(), monthClose({ allDone: true })];
  assert.deepEqual(unseenReminders(reminders, EMPTY_REMINDER_STATE, TODAY).map((reminder) => reminder.kind), ["card_bill", "statement_missing"]);
  // Seen in Ask: quiet.
  const seen = { v: 1, items: { "card_bill:uob:2026-09": { seen: true, at: TODAY }, "statement:ocbc:2026-09": { seen: true, at: TODAY } } };
  assert.deepEqual(unseenReminders(reminders, seen, TODAY), []);
  // Later: no dot while it waits, and a dot when it returns.
  const later = { v: 1, items: { ...seen.items, "statement:ocbc:2026-09": { until: "2026-10-15", seen: false, at: TODAY } } };
  assert.deepEqual(unseenReminders(reminders, later, TODAY), []);
  assert.deepEqual(unseenReminders(reminders, later, "2026-10-15").map((reminder) => reminder.key), ["statement:ocbc:2026-09"]);
  // Hidden for good: never a dot.
  assert.deepEqual(unseenReminders([statement()], { v: 1, items: { "statement:ocbc:2026-09": { skip: true, at: TODAY } } }, TODAY), []);
  // A finished checklist counts only until its line was shown.
  const closeKey = "month_close:2026-09";
  assert.deepEqual(unseenReminders([monthClose({ allDone: true })], { v: 1, items: { [closeKey]: { open: true, at: TODAY } } }, TODAY).length, 1);
  assert.deepEqual(unseenReminders([monthClose({ allDone: true })], { v: 1, items: { [closeKey]: { open: true, doneShown: true, at: TODAY } } }, TODAY), []);
});

test("checklist memory: open once shown with something to do, then its finished line is marked shown", () => {
  installStorage();
  markChecklistOpen("month_close:2026-09", "2026-10-05");
  assert.equal(reminderDeviceState.getSnapshot().items["month_close:2026-09"].open, true);
  markChecklistDoneShown("month_close:2026-09", TODAY);
  assert.deepEqual(reminderDeviceState.getSnapshot().items["month_close:2026-09"], { open: true, doneShown: true, at: TODAY });
});

test("the answer reader keeps what it understands and refuses what it does not", () => {
  assert.equal(remindersEndpoint("person-tim"), "/api/reminders?view=person-tim");
  assert.equal(remindersEndpoint(""), "/api/reminders?view=household");
  assert.equal(readReminders(null), null);
  assert.equal(readReminders({ today: TODAY }), null);
  assert.equal(readReminders({ reminders: [] }), null);
  const answer = readReminders({ viewId: "household", today: TODAY, reminders: [cardBill(), { key: "x", kind: "something_new" }, null, { kind: "card_bill" }] });
  assert.deepEqual(answer.reminders.map((reminder) => reminder.key), ["card_bill:uob:2026-09"]);
});

test("'Since you last looked' skips the card bill a reminder card already says, and gives it back when the card is put away", () => {
  installStorage();
  const pill = {
    accountId: "uob", accountName: "UOB PRVI Miles", ownerLabel: "Serene",
    cardBill: { statementMonth: "2026-09", statementEndDate: "2026-09-28", paymentDueDate: "2026-10-18", owedMinor: 52773, paidSinceMinor: 0 }
  };
  const signals = [cardBillSignal({ accountPills: [pill], audience: "person", viewLabel: "Serene", today: TODAY, formatMoney: format })];
  assert.equal(signals[0].key, "card-bill:uob:2026-09");
  const compose = (coveredKeys) => composeCheckInHeadline({
    memoryKey: "summary:person-serene", contextKey: "ctx", signals, period: "2026-09", calmLines: ["Nothing needs you."],
    clock: { nowMs: Date.parse("2026-10-12T04:00:00Z"), today: TODAY }, coveredKeys
  });
  assert.equal(compose([]).key, "card-bill:uob:2026-09");
  assert.ok(compose([]).fact.includes("$527.73"));

  // A visible card bill reminder covers its own signal and no other.
  assert.deepEqual(coveredSignalKeys([cardBill()], EMPTY_REMINDER_STATE, TODAY), ["card-bill:uob:2026-09"]);
  assert.deepEqual(coveredSignalKeys([statement(), settleUp(), price()], EMPTY_REMINDER_STATE, TODAY), []);
  const covered = compose(coveredSignalKeys([cardBill()], EMPTY_REMINDER_STATE, TODAY));
  assert.notEqual(covered.key, "card-bill:uob:2026-09");
  assert.doesNotMatch(covered.fact, /527|UOB/);
  // Never a false "sorted", even when an earlier visit remembered the bill.
  globalThis.window.localStorage.setItem("monies-map:checkin:v1:summary:person-serene", JSON.stringify({
    lastVisitAt: Date.parse("2026-10-11T04:00:00Z"), lastVisitDay: "2026-10-11", lastContextKey: "ctx", lastMode: "signal",
    quickFixes: { "card-bill:uob:2026-09": { fact: "Pay it.", think: "" } }
  }));
  assert.doesNotMatch(compose(coveredSignalKeys([cardBill()], EMPTY_REMINDER_STATE, TODAY)).key, /^sorted:/);

  // Put away with Later: the headline speaks for the bill again.
  const hiddenState = { v: 1, items: { "card_bill:uob:2026-09": { until: "2026-10-15", at: TODAY } } };
  assert.deepEqual(coveredSignalKeys([cardBill()], hiddenState, TODAY), []);
});

const taxRelief = (extra = {}) => ({
  key: "tax_relief:2026", kind: "tax_relief", year: "2026", daysLeft: 26,
  items: [
    { personId: "p-e", personName: "Ethan", relief: "srs", roomMinor: 930000 },
    { personId: "p-e", personName: "Ethan", relief: "cpf_family", roomMinor: 500000 },
    { personId: "p-s", personName: "Serene", relief: "cpf_self", roomMinor: 400000 }
  ],
  ...extra
});

test("the December tax relief card states the room and the days left, opens Summary, and can be put away", () => {
  const [card] = list([taxRelief()]).entries;
  assert.equal(card.title, "26 days left to use this year's tax reliefs");
  assert.equal(card.sentence, "Ethan: $9300.00 more in SRS top-ups and $5000.00 more in CPF cash top-ups for family would still count. Serene: $4000.00 more in CPF cash top-ups for yourself would still count.");
  assert.deepEqual(card.target, { pathname: "/summary", extra: {} });
  assert.deepEqual(card.later.skips.map((skip) => skip.label), ["Not for this year"]);
  assert.doesNotMatch(`${card.title} ${card.sentence}`, /\b(should|must|save[sd]?|tax saved)\b/i);
  // A single person's view names no one; the last day says so.
  const single = list([taxRelief({ daysLeft: 0, items: [taxRelief().items[0]] })]).entries[0];
  assert.equal(single.title, "Last day to use this year's tax reliefs");
  assert.doesNotMatch(single.sentence, /^Ethan:/);
});

test("with money hidden the tax relief card shows no amount, and a skipped one stays put away", () => {
  const [card] = list([taxRelief()], { hidden: true }).entries;
  assert.doesNotMatch(card.sentence, /\$|\d{3}/);
  assert.equal(list([taxRelief()], { state: { v: 1, items: { "tax_relief:2026": { skip: true, at: TODAY } } } }).total, 0);
});

// ---------------------------------------------------------------------------
// To do (owner decision, 2026-12-18): the new kinds, the waiting line and the
// empty list.

const fixing = (extra = {}) => ({
  key: "needs_fixing:transfers:abc", kind: "needs_fixing", group: "transfers", count: 2, clearPairCount: 2,
  findings: [{ id: "unmatched_transfer:a+b", evidenceKey: "k1" }, { id: "unmatched_transfer:c+d", evidenceKey: "k2" }], ...extra
});
const files = (extra = {}) => ({ key: "waiting_files:wf-3", kind: "waiting_files", count: 3, newestDate: "2026-10-11", ...extra });
const links = (extra = {}) => ({ key: "split_links:abc", kind: "split_links", count: 2, ...extra });
const suggestions = (extra = {}) => ({ key: "category_suggestions:abc", kind: "category_suggestions", count: 1, ...extra });
const scheduled = (extra = {}) => ({
  key: "scheduled_check:dbs:2026-10-20", kind: "scheduled_check", accountId: "dbs", accountName: "DBS Account", currency: "SGD",
  statementEndDate: "2026-09-30", shortMinor: 3000, firstShortDate: "2026-10-20", payees: ["Ifast Financial"], ...extra
});

test("Needs fixing: the transfers card links clear pairs here (Link it, Link both, Link all N), else opens Check my books; its quiet action is This is fine", () => {
  const [card] = list([fixing()]).entries;
  assert.deepEqual([card.title, card.sentence, card.primaryLabel, card.primaryAction, card.quiet, card.later, card.clearPairCount], [
    "2 transfers are missing their other side",
    "Money left one account and arrived in another. Linking keeps them out of spending.",
    "Link both", "link-pairs", "fine", null, 2
  ]);
  assert.deepEqual(card.findings, fixing().findings);
  assert.equal(list([fixing({ count: 1, clearPairCount: 1 })]).entries[0].primaryLabel, "Link it");
  assert.equal(list([fixing({ count: 1, clearPairCount: 1 })]).entries[0].title, "1 transfer is missing its other side");
  assert.equal(list([fixing({ count: 4, clearPairCount: 3 })]).entries[0].primaryLabel, "Link all 3");
  // No clear pair: open the check page instead of a dialog.
  const open = list([fixing({ clearPairCount: 0 })]).entries[0];
  assert.deepEqual([open.primaryLabel, open.primaryAction, open.target], ["Open", "open", { pathname: "/check", extra: {} }]);
  assert.equal(laterChoices(fixing(), TODAY), null);
});

test("waiting files, split links and category suggestions: plural titles, the newest file's day in words, and where each opens", () => {
  const [three] = list([files()]).entries;
  assert.deepEqual([three.title, three.sentence, three.primaryLabel, three.target], [
    "3 bank files you sent are waiting", "Sent from your phone yesterday", "Open them", { pathname: "/imports", extra: {} }
  ]);
  const one = list([files({ count: 1, newestDate: TODAY })]).entries[0];
  assert.deepEqual([one.title, one.sentence, one.primaryLabel], ["1 bank file you sent is waiting", "Sent from your phone today", "Open it"]);
  assert.equal(list([files({ newestDate: "2026-10-05" })]).entries[0].sentence, "Sent from your phone on Mon 5 Oct");

  const [split] = list([links()]).entries;
  assert.deepEqual([split.title, split.sentence, split.primaryLabel, split.target], [
    "2 bank rows may already be on Splits", "Check them before they're added twice", "Review", { pathname: "/splits", extra: { split_mode: "matches" } }
  ]);
  assert.equal(list([links({ count: 1 })]).entries[0].title, "1 bank row may already be on Splits");

  const [category] = list([suggestions()]).entries;
  assert.deepEqual([category.title, category.sentence, category.primaryLabel, category.target], [
    "1 category suggestion to look at", "From entries you've changed", "Review", { pathname: "/settings", extra: { settings_section: "categoryRules" } }
  ]);
  assert.equal(list([suggestions({ count: 4 })]).entries[0].title, "4 category suggestions to look at");

  // Later: only the dated choices, no "not for this one".
  for (const reminder of [files(), links(), suggestions(), scheduled()]) {
    const later = laterChoices(reminder, TODAY);
    assert.deepEqual([later.days.length, later.skips.length], [3, 0], reminder.kind);
    assert.ok(later.note.startsWith("This only hides it on this device."), reminder.kind);
  }
});

test("the scheduled check names the account and the payments, shows the gap in rose, opens Summary, and with money hidden shows no amount", () => {
  const [card] = list([scheduled()]).entries;
  assert.deepEqual([card.title, card.sentence, card.amountText, card.amountTone, card.primaryLabel, card.target], [
    "DBS Account won't cover October's Ifast Financial payments",
    "Going by the 30 Sep statement, it is $30.00 short for the payments due by 20 Oct.",
    "$30.00", "short", "Open", { pathname: "/summary", extra: {} }
  ]);
  assert.equal(list([scheduled({ payees: ["Ifast Financial", "Singtel"] })]).entries[0].title, "DBS Account won't cover October's regular payments");
  const [hidden] = list([scheduled()], { hidden: true }).entries;
  assert.deepEqual([hidden.amountText, hidden.amountTone], ["••••", "neutral"]);
  assert.equal(hidden.sentence, "Going by the 30 Sep statement, it can't cover the payments due by 20 Oct.");
  assert.doesNotMatch(`${hidden.title} ${hidden.sentence}`, /\$/);
  // "Since you last looked" leaves out the insight the card already says.
  assert.deepEqual(coveredSignalKeys([scheduled()], EMPTY_REMINDER_STATE, TODAY), ["upcoming-shortfall:dbs:2026-10-20"]);
});

test("the waiting line is never a card, never counted and never lights the dot; a list with only it is empty", () => {
  const withLine = list([], { waitingOnBankCount: 2 });
  assert.deepEqual([withLine.entries.length, withLine.total, withLine.isEmpty], [0, 0, true]);
  assert.equal(withLine.waitingLine, "Waiting on the bank: 2 card payments will fill in when their statements come in.");
  const withCard = list([files()], { waitingOnBankCount: 1 });
  assert.deepEqual([withCard.total, withCard.isEmpty], [1, false]);
  // The dot counts the reminders only: an answer with just waiting payments lights nothing.
  const answer = readReminders({ viewId: "household", today: TODAY, reminders: [], waitingOnBankCount: 4 });
  assert.equal(unseenReminders(answer.reminders, EMPTY_REMINDER_STATE, TODAY).length, 0);
  assert.equal(unseenReminders([files(), links()], EMPTY_REMINDER_STATE, TODAY).length, 2);
});

test("empty list versus a failed read: an answer with nothing is empty (Nothing needs you), an unreadable answer is no answer at all", () => {
  const answer = readReminders({ viewId: "household", today: TODAY, reminders: [] });
  assert.equal(list(answer.reminders).isEmpty, true);
  for (const bad of [null, {}, { today: TODAY }, { reminders: [] }, "nope"]) {
    assert.equal(readReminders(bad), null);
  }
  // The new kinds are read; a kind this build does not know is still left out.
  const read = readReminders({ today: TODAY, reminders: [fixing(), files(), links(), suggestions(), scheduled(), { key: "x", kind: "waiting_tap" }] });
  assert.deepEqual(read.reminders.map((reminder) => reminder.kind), ["needs_fixing", "waiting_files", "split_links", "category_suggestions", "scheduled_check"]);
});

test("when a To do read failed on the server the empty list never says Nothing needs you, and the cards it has still show", () => {
  const answer = readReminders({ viewId: "household", today: TODAY, reminders: [], waitingOnBankCount: 1, todoIncomplete: true });
  assert.equal(answer.todoIncomplete, true);
  const empty = list(answer.reminders, { todoIncomplete: answer.todoIncomplete, waitingOnBankCount: 1 });
  assert.deepEqual([empty.isEmpty, empty.canSayNothing], [true, false]);
  assert.ok(empty.waitingLine, "the waiting line still shows");
  // A whole answer says it; an answer that only lacks the flag reads as whole.
  assert.equal(readReminders({ viewId: "household", today: TODAY, reminders: [] }).todoIncomplete, false);
  assert.equal(list([], { todoIncomplete: false }).canSayNothing, true);
  // Cards it did raise show as usual, and the dot counts only them.
  const withCard = list([cardBill()], { todoIncomplete: true });
  assert.deepEqual([withCard.total, withCard.canSayNothing], [1, false]);
  assert.equal(unseenReminders([cardBill()], EMPTY_REMINDER_STATE, TODAY).length, 1);
});
