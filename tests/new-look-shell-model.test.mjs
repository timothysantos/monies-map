import assert from "node:assert/strict";
import test from "node:test";

import {
  NEW_LOOK_PAGES,
  SCOPE_CHOICES,
  isPullDown,
  pageOfTab,
  pageTitleWord,
  peopleRow,
  monthTitleWords,
  msUntilNextAppDay,
  overlayAboveAskLayer,
  railWords,
  readSwipe,
  scopeSuffix,
  stepPage,
  wordBarScrollLeft,
  wordBarWords
} from "../src/client/new-look-model.js";
import { NEW_LOOK_DESK_MIN_WIDTH, NEW_LOOK_STORAGE_KEY, createNewLookStore, readNewLook, writeNewLook } from "../src/client/new-look-switch.js";
import { DESK_QUERY, RAIL_QUERY, deskLayoutFor } from "../src/client/new-look-desk.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values
  };
}

test("the new look is off unless this device turned it on", () => {
  assert.equal(readNewLook(memoryStorage()), false);
  assert.equal(readNewLook(null), false, "no storage reads as off");
  assert.equal(readNewLook(memoryStorage({ [NEW_LOOK_STORAGE_KEY]: "true" })), true, "the Ask threads branch's words count too");
  assert.equal(readNewLook(memoryStorage({ [NEW_LOOK_STORAGE_KEY]: "1" })), true);
  assert.equal(readNewLook(memoryStorage({ [NEW_LOOK_STORAGE_KEY]: "off" })), false, "any other word is off");
  assert.equal(readNewLook(memoryStorage({ [NEW_LOOK_STORAGE_KEY]: "yes" })), false);
  assert.equal(readNewLook(memoryStorage({ [NEW_LOOK_STORAGE_KEY]: "on" })), true);
  const blocked = { getItem() { throw new Error("SecurityError"); } };
  assert.equal(readNewLook(blocked), false, "a blocked store reads as off, never throws");
  assert.equal(NEW_LOOK_STORAGE_KEY, "monies.newLook.v1", "the key is versioned and shared with the Ask threads branch");
});

test("the switch store changes at once and tells its listeners", () => {
  const storage = memoryStorage();
  const store = createNewLookStore({ storage: () => storage, target: null });
  assert.equal(store.getSnapshot(), false);
  let calls = 0;
  const stop = store.subscribe(() => { calls += 1; });
  store.set(true);
  assert.equal(store.getSnapshot(), true);
  assert.equal(storage.values.get(NEW_LOOK_STORAGE_KEY), "on");
  store.set(false);
  assert.equal(store.getSnapshot(), false);
  assert.equal(storage.values.has(NEW_LOOK_STORAGE_KEY), false, "off removes the key: the device is back to the default");
  assert.equal(calls, 2);
  stop();
  store.set(true);
  assert.equal(calls, 2, "an unsubscribed listener hears nothing");
});

// html[data-new-look] is what every new-look stylesheet is scoped under: set
// it when the switch module loads, before the first render, so no page draws
// a frame in the old look while the shell loads.
function fakeRoot() {
  const attributes = new Set();
  return {
    setAttribute: (name) => attributes.add(name),
    removeAttribute: (name) => attributes.delete(name),
    marked: () => attributes.has("data-new-look")
  };
}

test("the switch marks the page for the new look at boot and as it changes, here or in another tab", () => {
  const storage = memoryStorage({ [NEW_LOOK_STORAGE_KEY]: "on" });
  const root = fakeRoot();
  /** @type {((event: { key: string | null }) => void) | null} */
  let storageEvent = null;
  const target = { addEventListener: (_type, listener) => { storageEvent = listener; }, removeEventListener() {} };
  const store = createNewLookStore({ storage: () => storage, target, root });
  assert.equal(root.marked(), true, "marked as the module loads, before anything renders");
  store.set(false);
  assert.equal(root.marked(), false, "off clears it at once");
  store.set(true);
  assert.equal(root.marked(), true);
  const stop = store.subscribe(() => {});
  storage.removeItem(NEW_LOOK_STORAGE_KEY);
  storageEvent?.({ key: NEW_LOOK_STORAGE_KEY });
  assert.equal(root.marked(), false, "another tab turning it off clears it here too");
  stop();

  const offRoot = fakeRoot();
  createNewLookStore({ storage: () => memoryStorage(), target: null, root: offRoot });
  assert.equal(offRoot.marked(), false, "off at boot leaves the page as it was");
});

test("a full store keeps the choice for the visit without throwing", () => {
  const full = { getItem: () => null, setItem() { throw new Error("QuotaExceededError"); }, removeItem() {} };
  assert.doesNotThrow(() => writeNewLook(true, full));
  const store = createNewLookStore({ storage: () => full, target: null });
  store.set(true);
  assert.equal(store.getSnapshot(), true);
});

test("the word bar keeps one fixed order on every page and marks only the current one", () => {
  const order = ["home", "entries", "splits", "month", "imports", "trips", "settings"];
  assert.deepEqual(NEW_LOOK_PAGES, order);
  const tabs = { summary: "home", entries: "entries", splits: "splits", month: "month", imports: "imports", trip: "trips", settings: "settings" };
  for (const [tab, page] of Object.entries(tabs)) {
    const words = wordBarWords(tab);
    assert.deepEqual(words.map((item) => item.word), order, `${tab}: the same order`);
    assert.deepEqual(words.filter((item) => item.current).map((item) => item.page), [page], `${tab}: only its own word is current`);
  }
  // A page outside the bar adds its word after the seven, which stay put.
  const check = wordBarWords("check");
  assert.deepEqual(check.slice(0, 7).map((item) => item.word), order);
  assert.equal(check.slice(0, 7).some((item) => item.current), false);
  assert.deepEqual(check[7], { page: "check", word: "check my books", current: true });
  assert.equal(wordBarWords("nowhere").length, 7, "an unknown page adds nothing");
  assert.equal(pageOfTab("ask"), null);
});

test("the desk's rail keeps the seven in order, then ask, check my books and help, one current", () => {
  const order = ["home", "entries", "splits", "month", "imports", "trips", "settings", "ask", "check", "faq"];
  const words = { check: "check my books", faq: "help" };
  for (const [tab, page] of Object.entries({ summary: "home", entries: "entries", trip: "trips", ask: "ask", check: "check", faq: "faq" })) {
    const rail = railWords(tab);
    assert.deepEqual(rail.map((item) => item.page), order, `${tab}: the same order`);
    assert.deepEqual(rail.map((item) => item.word), order.map((item) => words[item] ?? item));
    assert.deepEqual(rail.filter((item) => item.current).map((item) => item.page), [page], `${tab}: only its own word is current`);
  }
  // A page in neither list marks nothing and adds nothing.
  assert.equal(railWords("nowhere").length, order.length);
  assert.equal(railWords("nowhere").some((item) => item.current), false);
});

test("the layout by width: phone up to 760 px, the rail from 761, the right column from 1100", () => {
  assert.equal(deskLayoutFor({ rail: false, desk: false }), "phone");
  assert.equal(deskLayoutFor({ rail: true, desk: false }), "rail");
  assert.equal(deskLayoutFor({ rail: true, desk: true }), "desk");
  assert.equal(RAIL_QUERY, "(min-width: 761px)");
  // The chunk's query and the switch's number are one breakpoint.
  assert.equal(DESK_QUERY, `(min-width: ${NEW_LOOK_DESK_MIN_WIDTH}px)`);
});

test("a sideways swipe follows the fixed order and stops at both ends", () => {
  assert.equal(stepPage("summary", "next"), "entries");
  assert.equal(stepPage("entries", "previous"), "home");
  assert.equal(stepPage("trip", "previous"), "imports");
  assert.equal(stepPage("trip", "next"), "settings");
  assert.equal(stepPage("summary", "previous"), null, "no wrap from home back to settings");
  assert.equal(stepPage("settings", "next"), null, "no wrap from settings on to home");
  assert.equal(stepPage("faq", "next"), "home");
  assert.equal(stepPage("faq", "previous"), "settings");
});

test("the word bar scrolls only as far as it must to show the current word", () => {
  const box = { scrollLeft: 0, viewWidth: 300, itemWidth: 60 };
  assert.equal(wordBarScrollLeft({ ...box, itemLeft: 100 }), 0, "already whole on screen: no move");
  assert.equal(wordBarScrollLeft({ ...box, scrollLeft: 40, itemLeft: 40 }), 40, "exactly at the left edge: no move");
  assert.equal(wordBarScrollLeft({ ...box, itemLeft: 280 }), 48, "off the right: just far enough, with 8 to spare");
  assert.equal(wordBarScrollLeft({ ...box, scrollLeft: 200, itemLeft: 150 }), 142, "off the left: just far enough back");
  assert.equal(wordBarScrollLeft({ ...box, scrollLeft: 10, itemLeft: 2 }), 0, "never before the start");
  assert.equal(wordBarScrollLeft({ ...box, itemLeft: 250, pad: 0 }), 10, "half hidden on the right: the hidden part only");
});

test("only a quick, clearly sideways swipe away from the left edge counts", () => {
  const swipe = (overrides) => readSwipe({ startX: 200, startY: 400, endX: 100, endY: 410, elapsedMs: 250, ...overrides });
  assert.equal(swipe({}), "next", "moved left: the next page");
  assert.equal(swipe({ endX: 300 }), "previous", "moved right: the previous page");
  assert.equal(swipe({ startX: 20, endX: 120 }), null, "the left edge is iPhone's Back");
  assert.equal(swipe({ startX: 24, endX: 124 }), null, "24px from the edge still belongs to Back");
  assert.equal(swipe({ startX: 25, endX: 125 }), "previous");
  assert.equal(swipe({ endX: 160 }), null, "too short");
  assert.equal(swipe({ endY: 480 }), null, "too steep: a scroll");
  assert.equal(swipe({ elapsedMs: 1200 }), null, "too slow: a drag");
  assert.equal(swipe({ startX: Number.NaN }), null);
});

test("the scope words map to the existing scopes, and only a narrower one shows", () => {
  assert.deepEqual(SCOPE_CHOICES.map((choice) => [choice.key, choice.word]), [
    ["direct_plus_shared", "everything"],
    ["direct", "own only"],
    ["shared", "shared only"]
  ]);
  assert.equal(scopeSuffix("direct_plus_shared"), "", "everything is the default: nothing after the name");
  assert.equal(scopeSuffix("direct"), "own only");
  assert.equal(scopeSuffix("shared"), "shared only");
  assert.equal(scopeSuffix("everything"), "", "a word is not a scope key");
  assert.equal(scopeSuffix(undefined), "");
});

test("the people row puts the person looked at first and Household last", () => {
  const people = [{ id: "person-ethan", name: "Ethan" }, { id: "person-serene", name: "Serene" }];
  assert.deepEqual(peopleRow({ people, selectedViewId: "person-serene" }).map((item) => [item.word, item.current]), [
    ["Serene", true],
    ["Ethan", false],
    ["household", false]
  ]);
  assert.deepEqual(peopleRow({ people, selectedViewId: "household" }).map((item) => item.word), ["household", "Ethan", "Serene"]);
  // Splits has no household view: the word is left out.
  assert.deepEqual(peopleRow({ people, selectedViewId: "person-ethan", allowHousehold: false }).map((item) => item.word), ["Ethan", "Serene"]);
  assert.equal(peopleRow({ people, selectedViewId: "person-unknown" })[0].word, "Ethan", "an unknown view falls back to the first person");
  assert.deepEqual(peopleRow({ people: [], selectedViewId: "person-x", allowHousehold: false }), [], "nobody to show");
});

test("the page title is the month's name, with its year outside this year", () => {
  assert.equal(monthTitleWords("2026-12", "2026-12-18"), "December");
  assert.equal(monthTitleWords("2025-12", "2026-12-18"), "December 2025");
  assert.equal(monthTitleWords("2026-13", "2026-12-18"), "", "not a month");
  assert.equal(monthTitleWords(null, "2026-12-18"), "");
});

test("the shell's today turns over at Singapore's midnight, not the device's", () => {
  // 23:59:00 in Singapore is 15:59:00 UTC: a minute (and the second's margin) to go.
  assert.equal(msUntilNextAppDay(new Date("2026-12-18T15:59:00.000Z"), "Asia/Singapore"), 61_000);
  // Just past midnight there: a whole day less that moment, plus the margin.
  assert.equal(msUntilNextAppDay(new Date("2026-12-18T16:00:00.500Z"), "Asia/Singapore"), 24 * 3_600_000 - 500 + 1000);
  // Noon UTC is 20:00 in Singapore, whatever the device's own zone.
  assert.equal(msUntilNextAppDay(new Date("2026-12-18T12:00:00.000Z"), "Asia/Singapore"), 4 * 3_600_000 + 1000);
  assert.ok(msUntilNextAppDay(new Date("2026-12-18T15:59:59.999Z"), "Asia/Singapore") >= 1000, "never a timer of nothing");
});

test("Escape in Ask's layer closes a sheet over it first: only the layer open is nothing over it", () => {
  const layer = { id: "layer" };
  const doc = (nodes) => ({ querySelectorAll: () => nodes });
  assert.equal(overlayAboveAskLayer(doc([layer]), layer), false, "the layer alone");
  assert.equal(overlayAboveAskLayer(doc([layer, { id: "sheet" }]), layer), true, "a sheet opened from Ask");
  assert.equal(overlayAboveAskLayer(doc([{ id: "menu" }]), null), true);
  assert.equal(overlayAboveAskLayer(null, layer), false);
});

// A page with no month is titled by its own word, never the bar's first.
test("a page with no month is titled by its own word", () => {
  assert.equal(pageTitleWord("settings"), "settings");
  assert.equal(pageTitleWord("imports"), "imports");
  assert.equal(pageTitleWord("faq"), "help");
  assert.equal(pageTitleWord("ask"), "ask");
  assert.equal(pageTitleWord("check"), "check my books");
  assert.equal(pageTitleWord("nowhere"), "");
});

test("a pull down closes the Ask layer only when it is long and mostly down", () => {
  const pull = (overrides) => isPullDown({ startX: 200, startY: 80, endX: 210, endY: 180, ...overrides });
  assert.equal(pull(), true);
  assert.equal(pull({ endY: 140 }), false, "60 px or less is a tap or a wobble");
  assert.equal(pull({ endY: 141 }), true);
  assert.equal(pull({ endX: 280, endY: 180 }), false, "as far across as down is a sideways swipe");
  assert.equal(pull({ endY: 0 }), false, "a pull up never closes");
});
