// The page side of Ask's habits: the readers check what the server sends, the
// saved card follows what Ask did or undid, and a failed request is simply
// no row.
import assert from "node:assert/strict";
import test from "node:test";

import { declineHabit, readDoneGroups, readDoneItems, readHabitSuggestion, readImportFillIns, requestDoneForYou, requestDoneGroupLines, requestEntryHabits, requestImportFillIns, undoDoneForYou, undoImportFillIns } from "../src/client/ask-habits-api.js";
import { askHabitsCopy, fillInCounts } from "../src/client/copy/ask-habits-copy.js";
import { importMessages } from "../src/client/copy/en-SG-imports.js";
import { patchCardAfterAuto, patchCardAfterUndo } from "../src/client/ask-habits-card.js";
import { formatDoneWhen } from "../src/client/ask-habits-ui.jsx";

const category = { id: "done-1", kind: "category", entryId: "txn-1", entryDescription: "BENGAWAN SOLO", summary: "Category set to Food & Drinks", habitId: "category:bengawan solo", from: "Other", to: "Food & Drinks", splitExpenseId: null, at: "2026-10-14T09:30:00Z", undone: false };
const split = { ...category, id: "done-2", kind: "split", summary: "Added to splits 50/50 with Joyce", habitId: "split:bengawan solo", from: null, to: null, splitExpenseId: "split-expense-9" };
const savedCard = { status: "saved", fields: { categoryName: "Other" }, share: { on: false, splitGroupId: "" }, saved: { entryId: "txn-1", splitExpenseId: null } };

test("the done list keeps well-formed lines and drops anything else", () => {
  const items = readDoneItems({ ok: true, items: [category, { id: "x" }, null, { ...split, kind: "delete_everything" }, split] });
  assert.deepEqual(items.map((item) => item.id), ["done-1", "done-2"]);
  assert.deepEqual(readDoneItems({ ok: false, items: [category] }), []);
  assert.deepEqual(readDoneItems(null), []);
});

test("a suggestion needs its line and at least one thing to do", () => {
  const good = { entryId: "txn-1", text: "Food & Drinks, as you usually do", category: { habitId: "category:x", categoryName: "Food & Drinks" }, split: null };
  assert.deepEqual(readHabitSuggestion(good), good);
  assert.equal(readHabitSuggestion({ ...good, category: null }), null);
  assert.equal(readHabitSuggestion({ ...good, text: "" }), null);
  assert.equal(readHabitSuggestion({ ...good, split: { habitId: "split:x", groupId: null, firstPersonBasisPoints: "half" }, category: null }), null);
  assert.deepEqual(readHabitSuggestion({ ...good, category: null, split: { habitId: "split:x", groupId: "g", firstPersonBasisPoints: 5000 } }).split, { habitId: "split:x", groupId: "g", firstPersonBasisPoints: 5000 });
});

test("the saved card follows what Ask did to its own entry and ignores other entries", () => {
  assert.equal(patchCardAfterAuto(savedCard, category).fields.categoryName, "Food & Drinks");
  const onSplits = patchCardAfterAuto(savedCard, split);
  assert.deepEqual([onSplits.share.on, onSplits.saved.splitExpenseId], [true, "split-expense-9"]);
  assert.equal(patchCardAfterAuto(savedCard, { ...category, entryId: "txn-other" }), savedCard);
  assert.equal(patchCardAfterAuto(savedCard, { ...category, undone: true }), savedCard);
  assert.equal(patchCardAfterAuto({ ...savedCard, status: "draft" }, category).fields.categoryName, "Other");
});

test("undo puts the card's category and split back", () => {
  const done = { ...savedCard, fields: { categoryName: "Food & Drinks" }, share: { on: true, splitGroupId: "g" }, saved: { entryId: "txn-1", splitExpenseId: "split-expense-9", splitGroupName: "Trip" } };
  assert.equal(patchCardAfterUndo(done, category).fields.categoryName, "Other");
  const off = patchCardAfterUndo(done, split);
  assert.deepEqual([off.share.on, off.saved.splitExpenseId, off.saved.splitGroupName], [false, null, ""]);
  assert.equal(patchCardAfterUndo(done, { ...category, entryId: "txn-other" }), done);
  assert.equal(patchCardAfterUndo(done, { ...category, from: null }), done, "no earlier category known: nothing to put back");
});

test("when a line was done reads in plain words", () => {
  const now = new Date(2026, 9, 14, 20, 0);
  assert.match(formatDoneWhen(new Date(2026, 9, 14, 18, 42).toISOString(), now), /^Today, 6:42/i);
  assert.match(formatDoneWhen(new Date(2026, 9, 13, 9, 5).toISOString(), now), /^Yesterday, 9:05/i);
  assert.match(formatDoneWhen(new Date(2026, 9, 2, 19, 30).toISOString(), now), /^2 Oct, 7:30/i);
  assert.equal(formatDoneWhen("not a date", now), "");
});

test("a failed request is no suggestion and no crash; a refused undo says why", async () => {
  const failing = async () => { throw new Error("offline"); };
  assert.equal(await requestEntryHabits("txn-1", { fetchImpl: failing }), null);
  assert.equal(await requestEntryHabits("txn-1", { fetchImpl: async () => new Response("nope", { status: 500 }) }), null);
  const refused = await undoDoneForYou("done-1", { fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "This entry's category was changed since, so there is nothing to undo." }), { status: 409 }) });
  assert.deepEqual(refused, { ok: false, error: "This entry's category was changed since, so there is nothing to undo." });
  assert.deepEqual(await declineHabit("category:x", { fetchImpl: failing }), { ok: false, error: "That could not be saved." });
});

// ---- A saved file's fill-ins (owner decision 2026-12-17) --------------------

const group = { id: "done-group-1", importId: "import-1", label: "UOB activity", entryCount: 18, categoryCount: 14, splitCount: 4, at: "2026-12-17T01:29:00Z", undone: false, lineCount: 22 };

test("a saved file's group keeps its counts; its lines come only when it opens", () => {
  const [read] = readDoneGroups({ ok: true, groups: [group, { id: "x" }, { ...group, id: "empty", lineCount: 0 }] });
  assert.deepEqual(read, group);
  assert.equal(readDoneGroups({ ok: true, groups: [{ ...group, undone: true }] })[0].undone, true);
  assert.deepEqual(readDoneGroups({ ok: true }), []);
  assert.deepEqual(readDoneGroups(null), []);
});

test("the Done for you request returns lines and groups, and a group's lines on their own", async () => {
  const ok = await requestDoneForYou({ fetchImpl: async () => new Response(JSON.stringify({ ok: true, items: [category], groups: [group] })) });
  assert.deepEqual([ok.items.length, ok.groups.length, ok.items[0].groupId], [1, 1, null]);
  assert.deepEqual(await requestDoneForYou({ fetchImpl: async () => { throw new Error("offline"); } }), { items: [], groups: [] });
  const asked = [];
  const lines = await requestDoneGroupLines("done-group-1", { fetchImpl: async (path) => { asked.push(path); return new Response(JSON.stringify({ ok: true, items: [{ ...category, groupId: "done-group-1" }] })); } });
  assert.deepEqual([asked, lines.map((line) => line.groupId)], [["/api/ask/done/group?id=done-group-1"], ["done-group-1"]]);
  assert.equal(await requestDoneGroupLines("x", { fetchImpl: async () => new Response("{}", { status: 500 }) }), null);
});

test("after a commit the page asks for the fill-in once, and reads none as null", async () => {
  const calls = [];
  const filled = await requestImportFillIns("import-1", { fetchImpl: async (path, init) => { calls.push([path, init.body]); return new Response(JSON.stringify({ ok: true, habitFillIns: { groupId: "g", entryCount: 1, categoryCount: 1, splitCount: 0 } })); } });
  assert.deepEqual(calls, [["/api/ask/done/fill-import", JSON.stringify({ importId: "import-1" })]]);
  assert.deepEqual(filled, { groupId: "g", entryCount: 1, categoryCount: 1, splitCount: 0 });
  assert.equal(await requestImportFillIns("import-1", { fetchImpl: async () => new Response(JSON.stringify({ ok: true })) }), null);
  assert.equal(await requestImportFillIns("import-1", { fetchImpl: async () => { throw new Error("offline"); } }), null);
});

test("the commit's fill-ins are read only when something was filled in", () => {
  assert.deepEqual(readImportFillIns({ groupId: "g", entryCount: 2, categoryCount: 2, splitCount: 1 }), { groupId: "g", entryCount: 2, categoryCount: 2, splitCount: 1 });
  assert.equal(readImportFillIns({ groupId: "g", entryCount: 0, categoryCount: 0, splitCount: 0 }), null);
  assert.equal(readImportFillIns({ entryCount: 2, categoryCount: 2 }), null);
  assert.equal(readImportFillIns(undefined), null);
  assert.deepEqual(readImportFillIns({ groupId: "g", entryCount: "2", categoryCount: -1, splitCount: 3 }), { groupId: "g", entryCount: 0, categoryCount: 0, splitCount: 3 });
});

test("Undo all posts the group's id", async () => {
  const calls = [];
  const result = await undoImportFillIns("done-group-1", { fetchImpl: async (path, init) => { calls.push([path, init.body]); return new Response(JSON.stringify({ undone: true, undoneCount: 3 })); } });
  assert.deepEqual(calls, [["/api/ask/done/undo-all", JSON.stringify({ id: "done-group-1" })]]);
  assert.equal(result.ok, true);
  const refused = await undoImportFillIns("x", { fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "That was already undone." }), { status: 409 }) });
  assert.deepEqual(refused, { ok: false, error: "That was already undone." });
});

test("the counts read right for one, many and none", () => {
  assert.equal(fillInCounts(14, 4), "14 categories, 4 added to Splits");
  assert.equal(fillInCounts(1, 0), "1 category");
  assert.equal(fillInCounts(0, 1), "1 added to Splits");
  assert.equal(fillInCounts(0, 0), "");
  assert.equal(importMessages.habitFillInLine(14, 4), "Filled in from your habits: 14 categories, 4 added to Splits.");
  assert.equal(importMessages.habitFillInLine(1, 0), "Filled in from your habits: 1 category.");
  assert.equal(importMessages.habitFillInLine(0, 2), "Filled in from your habits: 2 added to Splits.");
  assert.equal(askHabitsCopy.done.groupTitle(18, "UOB activity"), "18 entries from UOB activity");
  assert.equal(askHabitsCopy.done.groupTitle(1, "UOB activity"), "1 entry from UOB activity");
});

test("the hints say what the owner approved", () => {
  assert.equal(askHabitsCopy.done.hint, "What was filled in by itself in the last 30 days. Undo puts it back.");
  assert.equal(askHabitsCopy.settings.toggleHint, "When on, new entries get the category and the split you usually use: from Apple Pay, from what you add, and from bank files when the entry would otherwise sit in Other. Each one is listed under Done for you with an Undo. Amounts, dates, wallets, people and what the bank says are never changed.");
  assert.equal(importMessages.habitFillInHint, "Only entries that would have stayed in Other, and only shops you've confirmed 3 times or more.");
});
