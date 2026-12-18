// The new look's decision cards through the real Worker on a local D1 (the
// demo household): a card's yes and its Undo run the existing category
// command, never overwrite a category someone set since, and a yes followed
// by Undo never builds a habit.
import assert from "node:assert/strict";
import test from "node:test";

import { runCardYes } from "../src/client/new-look-deck-data.js";
import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";
import { createEntry, createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const TODAY = todayInAppTimeZone();

// runCardYes's fetch, answered by the Worker.
function workerFetch(api) {
  return async (path, init = {}) => {
    const { status, payload } = init.body ? await api(path, JSON.parse(init.body)) : await api(path);
    return { ok: status >= 200 && status < 300, status, json: async () => payload };
  };
}

async function categoryOf(db, entryId) {
  const [row] = await rows(db, "SELECT categories.name AS name FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id WHERE transactions.id = ?", entryId);
  return row?.name;
}

test("a stale card is refused: a category set since is never overwritten", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const entryId = await createEntry(api, { date: TODAY, description: "Corner Bakery 4411", categoryName: "Other", amountMinor: 640 });
  // The other person filed it while the card was on screen.
  assert.equal((await api("/api/entries/update-category", { entryId, categoryName: "Food & Drinks" })).status, 200);
  await assert.rejects(runCardYes({ kind: "category", entryId, categoryName: "Groceries", month: TODAY.slice(0, 7) }, { fetchImpl: workerFetch(api) }));
  assert.equal(await categoryOf(db, entryId), "Food & Drinks");
});

test("yes files the entry; Undo puts back Other, the category it replaced", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const entryId = await createEntry(api, { date: TODAY, description: "Corner Bakery 4412", categoryName: "Other", amountMinor: 640 });
  const { undo } = await runCardYes({ kind: "category", entryId, categoryName: "Groceries", month: TODAY.slice(0, 7) }, { fetchImpl: workerFetch(api) });
  assert.equal(await categoryOf(db, entryId), "Groceries");
  await undo.run();
  assert.equal(await categoryOf(db, entryId), "Other");
});

test("three rounds of yes then Undo never build a habit", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const fetchImpl = workerFetch(api);
  for (let round = 0; round < 3; round += 1) {
    const entryId = await createEntry(api, { date: TODAY, description: `Harbour Noodle House ${91_000_000 + round}`, categoryName: "Other", amountMinor: 900 });
    const { undo } = await runCardYes({ kind: "category", entryId, categoryName: "Food & Drinks", month: TODAY.slice(0, 7) }, { fetchImpl });
    await undo.run();
  }
  const [habit] = await rows(db, "SELECT times_confirmed, times_overridden FROM ask_habits WHERE kind = 'category' AND key = 'harbour noodle house'");
  assert.ok(habit, "the yes was learned");
  assert.equal(habit.times_confirmed, 0, "each Undo took its confidence away");
  assert.equal(habit.times_overridden, 3);
  const shown = (await api("/api/ask/habits")).payload.habits.find((item) => item.label?.toLowerCase().startsWith("harbour noodle house"));
  assert.notEqual(shown?.sure, true, "never a sure habit");
});
