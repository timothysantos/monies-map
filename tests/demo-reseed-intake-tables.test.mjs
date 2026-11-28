// The demo's reseed clears the intake's tables (assistant keys, purchase
// records, source links, trip pairings) when they exist: they are made on
// first use, so an older database may not have them and the reseed must
// still work there. One read finds which exist; their deletes go in one batch.
import assert from "node:assert/strict";
import test from "node:test";

import { countingDatabase } from "./support/d1-counting.mjs";
import { createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { ensureAssistantIntakeTables } from "../src/domain/app-repository-assistant-intake.ts";
import { clearDemoData } from "../src/domain/app-repository-seed.ts";
import { reseedShowcaseData } from "../src/domain/app-repository-showcase-seed.ts";

const INTAKE_TABLES = ["assistant_keys", "assistant_intake_purchases", "source_links", "intake_trip_links"];
const EMPTY = { assistant_keys: 0, assistant_intake_purchases: 0, source_links: 0, intake_trip_links: 0 };

let defaults;
test.before(async () => {
  defaults = await createSeededTemplate();
});
test.after(async () => {
  await defaults?.dispose();
});

async function fillIntakeTables(db) {
  await ensureAssistantIntakeTables(db);
  const [{ id: householdId }] = await rows(db, "SELECT id FROM households LIMIT 1");
  const [{ id: personId }] = await rows(db, "SELECT id FROM people WHERE household_id = ? LIMIT 1", householdId);
  await db.batch([
    db.prepare("INSERT INTO assistant_keys (id, household_id, person_id, name, key_hash, key_hint) VALUES ('key-1', ?, ?, 'My assistant', 'hash-1', 'abcd')").bind(householdId, personId),
    db.prepare("INSERT INTO assistant_intake_purchases (id, household_id, person_id, key_id, batch_id, client_id, content_hash, purchase_date, merchant, outcome, result_json) VALUES ('p-1', ?, ?, 'key-1', 'b-1', 'c-1', 'h', '2026-05-01', 'Cafe', 'created', '{}')").bind(householdId, personId),
    db.prepare("INSERT INTO source_links (household_id, entity_kind, entity_id, label, url) VALUES (?, 'entry', 'e-1', 'My assistant', 'https://example.com/r/1')").bind(householdId),
    db.prepare("INSERT INTO intake_trip_links (household_id, sender_trip_id, trip_event_id, written_name, key_id) VALUES (?, 'trip-a', 'trip-1', 'Japan', 'key-1')").bind(householdId)
  ]);
}

async function counts(db) {
  const out = {};
  for (const table of INTAKE_TABLES) out[table] = (await rows(db, `SELECT COUNT(*) AS count FROM ${table}`))[0].count;
  return out;
}

async function dropIntakeTables(db) {
  for (const table of INTAKE_TABLES) await db.prepare(`DROP TABLE IF EXISTS ${table}`).run();
}

test("clearing the demo household also clears the intake's tables: one guard read, deletes in one batch", async (t) => {
  const { db } = await openSeededDatabase(t, defaults);
  await fillIntakeTables(db);
  assert.deepEqual(await counts(db), { assistant_keys: 1, assistant_intake_purchases: 1, source_links: 1, intake_trip_links: 1 });
  const counting = countingDatabase(db);
  await clearDemoData(counting.db);
  assert.deepEqual(await counts(db), EMPTY);
  const calls = counting.calls.map((call) => ({ kind: call.kind, sql: call.sql }));
  assert.equal(calls.filter((call) => /sqlite_master/.test(call.sql)).length, 1, "one read finds which of them exist");
  const loose = calls.filter((call) => call.kind !== "batch" && /^DELETE FROM (assistant_keys|assistant_intake_purchases|source_links|intake_trip_links)/.test(call.sql));
  assert.deepEqual(loose, [], "the deletes are not sent one statement at a time");
});

test("clearing works on a database that never made the intake's tables", async (t) => {
  const { db } = await openSeededDatabase(t, defaults);
  await dropIntakeTables(db);
  await clearDemoData(db);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM households"))[0].count, 0);
});

test("the showcase reseed clears the intake's tables too, and a second reset still works", async (t) => {
  const { db } = await openSeededDatabase(t, defaults);
  await fillIntakeTables(db);
  await reseedShowcaseData(db, { seedMonth: "2026-05" });
  assert.deepEqual(await counts(db), EMPTY);
  await reseedShowcaseData(db, { seedMonth: "2026-05" });
});

test("the showcase reseed works on a database without the intake's tables", async (t) => {
  const { db } = await openSeededDatabase(t, defaults);
  await dropIntakeTables(db);
  await reseedShowcaseData(db, { seedMonth: "2026-05" });
  assert.ok((await rows(db, "SELECT COUNT(*) AS count FROM transactions"))[0].count > 0);
});
