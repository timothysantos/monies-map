import assert from "node:assert/strict";
import test from "node:test";

import {
  NEW_LOOK_PAGES,
  SCOPE_CHOICES,
  pageOfTab,
  peopleRow,
  monthTitleWords,
  readAskThreads,
  readSwipe,
  scopeSuffix,
  shortenWords,
  stepPage,
  wordBarWords
} from "../src/client/new-look-model.js";
import { NEW_LOOK_STORAGE_KEY, createNewLookStore, readNewLook, writeNewLook } from "../src/client/new-look-switch.js";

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

test("a full store keeps the choice for the visit without throwing", () => {
  const full = { getItem: () => null, setItem() { throw new Error("QuotaExceededError"); }, removeItem() {} };
  assert.doesNotThrow(() => writeNewLook(true, full));
  const store = createNewLookStore({ storage: () => full, target: null });
  store.set(true);
  assert.equal(store.getSnapshot(), true);
});

test("the word bar starts with the current page and wraps round", () => {
  assert.deepEqual(NEW_LOOK_PAGES, ["home", "entries", "splits", "month", "imports", "trips", "settings"]);
  assert.deepEqual(wordBarWords("summary").map((item) => item.word), ["home", "entries", "splits", "month", "imports", "trips", "settings"]);
  const month = wordBarWords("month");
  assert.deepEqual(month.map((item) => item.word), ["month", "imports", "trips", "settings", "home", "entries", "splits"]);
  assert.deepEqual(month.map((item) => item.current), [true, false, false, false, false, false, false]);
  assert.equal(wordBarWords("trip")[0].word, "trips", "a trip page is the trips word");
  // A page outside the bar leads under its own word, the seven following.
  const check = wordBarWords("check");
  assert.equal(check[0].word, "check my books");
  assert.equal(check[0].current, true);
  assert.equal(check.length, 8);
  assert.equal(pageOfTab("ask"), null);
});

test("a sideways swipe moves to the next or previous page, wrapping round", () => {
  assert.equal(stepPage("summary", "next"), "entries");
  assert.equal(stepPage("summary", "previous"), "settings");
  assert.equal(stepPage("settings", "next"), "home");
  assert.equal(stepPage("trip", "previous"), "imports");
  assert.equal(stepPage("faq", "next"), "home");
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

test("the ask field counts threads with something said and names the chat's first words", () => {
  const stored = JSON.stringify({
    v: 1,
    slots: [
      { key: "add", intent: { mode: "add" }, thread: [{ kind: "me", text: "kopi 2.40" }] },
      { key: "chat", intent: { mode: "chat" }, thread: [{ kind: "note", text: "hi" }, { kind: "me", text: "why is groceries so high this month?" }, { kind: "me", text: "and food?" }] },
      { key: "empty", intent: { mode: "expense" }, thread: [{ kind: "note", text: "card set aside" }] }
    ]
  });
  assert.deepEqual(readAskThreads(stored), { count: 2, chatFirstWords: "why is groceries so high…" });
  assert.deepEqual(readAskThreads(null), { count: 0, chatFirstWords: "" });
  assert.deepEqual(readAskThreads("{not json"), { count: 0, chatFirstWords: "" });
  assert.deepEqual(readAskThreads(JSON.stringify({ v: 2, slots: [] })), { count: 0, chatFirstWords: "" }, "another version is not read");
  assert.equal(shortenWords("groceries so high?"), "groceries so high?");
  assert.equal(shortenWords("supercalifragilisticexpialidocious"), "supercalifragilisticexp…");
});

test("the page title is the month's name, with its year outside this year", () => {
  assert.equal(monthTitleWords("2026-12", "2026-12-18"), "December");
  assert.equal(monthTitleWords("2025-12", "2026-12-18"), "December 2025");
  assert.equal(monthTitleWords("2026-13", "2026-12-18"), "", "not a month");
  assert.equal(monthTitleWords(null, "2026-12-18"), "");
});
