// Page insights in the new look (src/client/page-insights-registry.js;
// design.md "New look", "Page insights"; DOMAIN.md "Temporary Thread"): the
// page on screen publishes its Money insights, a view, month or scope change
// replaces them, leaving clears them, money hidden publishes no line; the
// ask field's dot shows until this device opens them; and the temporary
// thread saves nothing until the person types, when it becomes a normal Ask
// thread of that page.
import assert from "node:assert/strict";
import test from "node:test";

import {
  PAGE_INSIGHTS_EVENT,
  PAGE_INSIGHTS_REQUEST_EVENT,
  PAGE_INSIGHTS_SEEN_KEY,
  createPageInsights,
  hasNewInsights,
  insightsFingerprint,
  markInsightsSeen,
  pageInsightsEntry,
  pageInsightsKey,
  readSeenInsights
} from "../src/client/page-insights-registry.js";
import { createAskThreads } from "../src/client/ask-threads.js";
import { startAskFromInsights } from "../src/client/ask-thread-recorder.js";
import { askConversationKey, createAskConversationStore } from "../src/client/ask-conversation-store.js";
import { CHAT_INTENT, createAskDockStore } from "../src/client/ask-dock-state.js";
import { buildMonthCheckIn, monthCheckInActionTarget, monthEntriesLocation } from "../src/client/month-check-in.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
}

function blockedStorage() {
  const fail = () => { throw new Error("SecurityError"); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

const SIGNALS = [
  { key: "groceries-up", kind: "worth_a_look", numbers: { primaryMinor: 41_230 } },
  { key: "dining-under", kind: "good_news", numbers: { primaryMinor: 3_500 } }
];
const MAY = { memoryKey: "entries:household", contextKey: "2026-05|direct_plus_shared", page: "entries", signals: SIGNALS };
const JUNE = { ...MAY, contextKey: "2026-06|direct_plus_shared" };
const TIM = { ...MAY, memoryKey: "entries:person-tim" };

function view(fact = "Groceries came to $412.30, $80 more than in April.") {
  return {
    mode: "signal",
    headline: { key: "s1", kind: "worth_a_look", fact, think: "Worth a look before the weekend." },
    also: [{ key: "s2", kind: "good_news", fact: "Dining out is $35 under plan." }],
    fun: { key: "f1", text: "You paid NTUC 14 times this month.", type: "count" },
    longView: { key: "l1", fact: "Over 6 months spending held steady.", think: "" }
  };
}

test("a page's insights are known by its page, view and what they are about", () => {
  assert.equal(pageInsightsKey(MAY), "entries:household|2026-05|direct_plus_shared");
  assert.notEqual(pageInsightsKey(MAY), pageInsightsKey(JUNE), "another month is another page key");
  assert.notEqual(pageInsightsKey(MAY), pageInsightsKey(TIM), "another person view is another page key");
  const entry = pageInsightsEntry({ checkIn: MAY, view: view(), moneyHidden: false, insights: { marker: 1 } });
  assert.deepEqual({ ...entry, insights: undefined }, {
    pageKey: "entries:household|2026-05|direct_plus_shared",
    page: "entries",
    count: 2,
    hidden: false,
    fingerprint: insightsFingerprint(SIGNALS),
    insights: undefined
  });
  assert.deepEqual(entry.insights, { marker: 1 });
});

test("a view or month change replaces the page's insights, and leaving clears only its own", () => {
  const registry = createPageInsights();
  let heard = 0;
  registry.subscribe(() => { heard += 1; });
  registry.publish("entries", pageInsightsEntry({ checkIn: MAY, view: view(), moneyHidden: false }));
  registry.publish("entries", pageInsightsEntry({ checkIn: JUNE, view: view("June groceries came to $300."), moneyHidden: false }));
  assert.equal(registry.getSnapshot()?.pageKey, pageInsightsKey(JUNE), "the month change replaced May");
  assert.equal(heard, 2);
  // The next page published before the last one cleared: the late clear
  // must not take the new page's insights away.
  registry.publish("splits", pageInsightsEntry({ checkIn: { memoryKey: "splits:household:g1", contextKey: "g1", page: "splits" }, view: view(), moneyHidden: false }));
  registry.clear("entries");
  assert.equal(registry.getSnapshot()?.page, "splits");
  registry.clear("splits");
  assert.equal(registry.getSnapshot(), null);
  assert.equal(heard, 4, "a clear that changes nothing is not announced");
});

test("each change is announced on the window, and a late shell can ask for the current one", () => {
  const target = new EventTarget();
  const heard = [];
  target.addEventListener(PAGE_INSIGHTS_EVENT, (event) => heard.push(event.detail?.pageKey ?? null));
  const registry = createPageInsights({ target });
  target.dispatchEvent(new CustomEvent(PAGE_INSIGHTS_REQUEST_EVENT));
  registry.publish("entries", pageInsightsEntry({ checkIn: MAY, view: view(), moneyHidden: false }));
  target.dispatchEvent(new CustomEvent(PAGE_INSIGHTS_REQUEST_EVENT));
  registry.clear("entries");
  assert.deepEqual(heard, [null, pageInsightsKey(MAY), pageInsightsKey(MAY), null]);
});

test("with money hidden only the page key and the count are published: no line, amount or tone", () => {
  const entry = pageInsightsEntry({ checkIn: MAY, view: view(), moneyHidden: true, insights: { view: view() } });
  assert.deepEqual(entry, { pageKey: pageInsightsKey(MAY), page: "entries", count: 2, hidden: true, fingerprint: "" });
  const text = JSON.stringify(entry);
  assert.doesNotMatch(text, /\$|\d{2,}\.\d|Groceries|worth_a_look|good_news|under plan|more than/);
  assert.equal(hasNewInsights(entry, {}), false, "no dot while money is hidden");
});

test("the fingerprint follows the page's signals and their numbers, not the rotating words, and keeps none of them", () => {
  const print = insightsFingerprint(SIGNALS);
  assert.match(print, /^[a-z0-9]{1,8}$/);
  assert.equal(insightsFingerprint([...SIGNALS].reverse()), print, "the same signals in another order: no change");
  // The words a visit composes rotate (rests, the year's trivia): no change.
  const may = pageInsightsEntry({ checkIn: MAY, view: view(), moneyHidden: false });
  assert.equal(pageInsightsEntry({ checkIn: MAY, view: view("Another phrasing of the same fact."), moneyHidden: false }).fingerprint, may.fingerprint);
  assert.notEqual(insightsFingerprint([{ ...SIGNALS[0], numbers: { primaryMinor: 50_000 } }, SIGNALS[1]]), print, "a number moved");
  assert.notEqual(insightsFingerprint([...SIGNALS, { key: "new-one", kind: "heads_up", numbers: { primaryMinor: 1 } }]), print, "a new signal");
  assert.notEqual(insightsFingerprint([SIGNALS[0]]), print, "one went");
  assert.equal(insightsFingerprint([]), "", "a calm page is no news");
  assert.equal(insightsFingerprint(null), "");
});

test("the dot shows until this device opens a page's insights, and again when they change", () => {
  const storage = memoryStorage();
  const may = pageInsightsEntry({ checkIn: MAY, view: view(), moneyHidden: false });
  assert.equal(hasNewInsights(may, readSeenInsights(storage)), true, "never opened here");
  markInsightsSeen(may.pageKey, may.fingerprint, storage);
  assert.equal(hasNewInsights(may, readSeenInsights(storage)), false, "opened as they are");
  const changed = pageInsightsEntry({ checkIn: { ...MAY, signals: [{ ...SIGNALS[0], numbers: { primaryMinor: 50_000 } }, SIGNALS[1]] }, view: view("Groceries came to $500."), moneyHidden: false });
  assert.equal(hasNewInsights(changed, readSeenInsights(storage)), true, "changed since");
  const june = pageInsightsEntry({ checkIn: JUNE, view: view(), moneyHidden: false });
  assert.equal(hasNewInsights(june, readSeenInsights(storage)), true, "each page key on its own");
  // Stored: only page keys and hashes.
  const stored = storage.getItem(PAGE_INSIGHTS_SEEN_KEY);
  assert.doesNotMatch(stored, /Groceries|\$/);
  assert.equal(hasNewInsights(null, {}), false);
  assert.equal(hasNewInsights({ ...may, fingerprint: "" }, {}), false, "nothing to show, no dot");
});

test("what was seen keeps the newest 60 pages and survives blocked or broken storage", () => {
  const storage = memoryStorage();
  for (let index = 0; index < 65; index += 1) markInsightsSeen(`page-${index}`, `p${index}`, storage);
  const seen = readSeenInsights(storage);
  assert.equal(Object.keys(seen).length, 60);
  assert.equal(seen["page-0"], undefined, "the oldest went first");
  assert.equal(seen["page-64"], "p64");
  assert.doesNotThrow(() => markInsightsSeen("x", "y", blockedStorage()));
  assert.deepEqual(readSeenInsights(blockedStorage()), {});
  assert.deepEqual(readSeenInsights(memoryStorage({ [PAGE_INSIGHTS_SEEN_KEY]: "{not json" })), {});
  assert.deepEqual(readSeenInsights(memoryStorage({ [PAGE_INSIGHTS_SEEN_KEY]: JSON.stringify({ v: 2, seen: { a: "b" } }) })), {});
  markInsightsSeen("", "y", storage);
  markInsightsSeen("z", "", storage);
  assert.equal(Object.keys(readSeenInsights(storage)).includes("z"), false, "no key or nothing shown: nothing remembered");
});

const ENTRIES_PAGE = { route: "entries", month: "2026-05", viewId: "household", path: "/entries?month=2026-05" };
const OPENER = "From this page's insights";

function askStores() {
  return {
    store: createAskConversationStore({ storage: null }),
    dock: createAskDockStore({ storage: null }),
    threads: createAskThreads({ storage: memoryStorage(), now: () => Date.parse("2026-12-18T02:00:00Z") })
  };
}

test("closed without typing, the temporary thread saves nothing: no thread, no count, no chip", () => {
  const { store, dock, threads } = askStores();
  // Sending only spaces is not typing.
  assert.equal(startAskFromInsights({ text: "   ", opener: OPENER }, { store, dock }), false);
  assert.equal(store.read(askConversationKey(CHAT_INTENT)), null, "the chat is untouched");
  assert.equal(dock.takeHandoff().question, "", "nothing waits to be asked");
  // Even the opener on its own never becomes a thread.
  const id = threads.record({ page: ENTRIES_PAGE, items: [{ id: "ask-insights-1", kind: "note", text: OPENER }] });
  assert.equal(id, "");
  assert.deepEqual(threads.listThreads(), []);
  assert.equal(threads.currentThreadFor("entries|2026-05|household"), null, "no chip");
});

test("typed, it becomes a normal Ask thread of the page, opened by the one opener line", () => {
  const { store, dock, threads } = askStores();
  const key = askConversationKey(CHAT_INTENT);
  // A card being filled in the chat is put aside, as New chat does.
  store.begin(key, () => ({ intent: { ...CHAT_INTENT }, thread: [], card: { status: "draft", touched: true, fields: { amount: "12" } }, cardSlot: 0, composerText: "old words", pending: null, scrollFromBottom: 0 }));
  assert.equal(startAskFromInsights({ text: "  why are groceries up?  ", opener: OPENER }, { store, dock, now: () => 1_000 }), true);
  const chat = store.read(key);
  assert.deepEqual(chat.thread, [{ id: `ask-insights-${(1000).toString(36)}`, kind: "note", text: OPENER }]);
  assert.equal(chat.composerText, "");
  assert.equal(chat.card, null);
  assert.equal(chat.asideCard.fields.amount, "12", "the unsaved card is kept aside");
  assert.equal(chat.threadId, undefined, "a new thread, not the one before");
  assert.equal(dock.takeHandoff().question, "why are groceries up?", "asked as if typed when the chat mounts");
  assert.equal(dock.takeHandoff().question, "", "once");
  // The normal turn adds the person's message; the recorder then keeps it.
  const id = threads.record({ page: ENTRIES_PAGE, items: [...chat.thread, { id: "ask-x-1", kind: "me", text: "why are groceries up?" }, { id: "ask-x-2", kind: "note", text: "Here it is." }] });
  assert.match(id, /^thr-/);
  const thread = threads.getThread(id);
  assert.equal(thread.title, "why are groceries up?");
  assert.equal(thread.pageKey, "entries|2026-05|household");
  assert.deepEqual(thread.items.map((item) => item.text), [OPENER, "why are groceries up?", "Here it is."]);
});

// Month's check-in is built in one place for the classic panel and the new
// look's Month page (src/client/month-check-in.js), so the page registry
// gets the same insights the classic panel shows.
const MONTH_VIEW = {
  id: "person-tim",
  label: "Tim",
  accountPills: [],
  monthPage: { month: "2026-05", selectedScope: "direct_plus_shared", entries: [], planSections: [], incomeRows: [] }
};
const MONTH_CLOCK = { today: "2026-05-20", nowMs: Date.parse("2026-05-20T02:00:00Z") };
const monthInput = (overrides = {}) => ({
  view: MONTH_VIEW,
  isSimple: false,
  clock: MONTH_CLOCK,
  entries: [],
  planSections: [],
  incomeRows: [],
  summary: null,
  pace: null,
  formatMoney: (minor) => `$${(minor / 100).toFixed(2)}`,
  ...overrides
});

test("Month's check-in carries its page, view, month and scope, and becomes the Month page's insights", () => {
  const checkIn = buildMonthCheckIn(monthInput());
  assert.equal(checkIn.memoryKey, "month:person-tim");
  assert.equal(checkIn.contextKey, "2026-05|direct_plus_shared");
  assert.equal(checkIn.page, "month");
  assert.equal(checkIn.period, "2026-05");
  assert.equal(checkIn.alsoLabel, "Also this month");
  assert.equal(checkIn.ready, true);
  assert.equal(checkIn.clock, MONTH_CLOCK);
  assert.ok(Array.isArray(checkIn.signals));
  // Simple leaves the plan out and is its own context.
  assert.equal(buildMonthCheckIn(monthInput({ isSimple: true })).contextKey, "2026-05|direct_plus_shared|simple");
  // Wallet health not here yet: nothing may be called sorted.
  assert.equal(buildMonthCheckIn(monthInput({ view: { ...MONTH_VIEW, accountPills: undefined } })).ready, false);
  const registry = createPageInsights();
  registry.publish("month", pageInsightsEntry({ checkIn, view: { headline: { fact: "x" }, also: [] }, moneyHidden: false }));
  assert.equal(registry.getSnapshot()?.pageKey, "month:person-tim|2026-05|direct_plus_shared");
  assert.equal(registry.getSnapshot()?.page, "month");
  // Another month replaces it; money hidden sends no lines.
  const june = buildMonthCheckIn(monthInput({ view: { ...MONTH_VIEW, monthPage: { ...MONTH_VIEW.monthPage, month: "2026-06" } } }));
  registry.publish("month", pageInsightsEntry({ checkIn: june, view: null, moneyHidden: true, insights: { checkIn: june } }));
  assert.deepEqual(registry.getSnapshot(), { sourceId: "month", pageKey: "month:person-tim|2026-06|direct_plus_shared", page: "month", count: 0, hidden: true, fingerprint: "" });
});

test("Month's actions open the same places from the classic panel and the new look", () => {
  assert.equal(monthCheckInActionTarget(MONTH_VIEW, { id: "review-statement" }), "/imports");
  assert.deepEqual(monthCheckInActionTarget(MONTH_VIEW, { id: "show-entries", entryIds: ["e1", "e2"], month: "2026-04" }), {
    pathname: "/entries",
    search: "?view=person-tim&month=2026-04&scope=direct_plus_shared&entries_scope=direct_plus_shared&entry_person=Tim&entry_id=e1&entry_id=e2"
  });
  assert.deepEqual(monthCheckInActionTarget({ ...MONTH_VIEW, id: "household", label: "Household" }, { id: "open-category", categoryName: "Groceries" }), {
    pathname: "/entries",
    search: "?view=household&month=2026-05&scope=direct_plus_shared&entries_scope=direct_plus_shared&entry_category=Groceries"
  });
  assert.equal(monthCheckInActionTarget(MONTH_VIEW, { id: "ask-question", askText: "why?" }), null, "an action Month does not take");
  assert.equal(monthEntriesLocation(MONTH_VIEW, { categoryName: "Other", entryType: "expense" }).search,
    "?view=person-tim&month=2026-05&scope=direct_plus_shared&entries_scope=direct_plus_shared&entry_person=Tim&entry_type=expense&entry_category=Other");
});
