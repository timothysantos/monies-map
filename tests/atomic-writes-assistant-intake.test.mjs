// Purchases from another app are all-or-nothing per purchase (docs/code-spec.md
// "Persistence Atomicity Contract"; DOMAIN.md "Assistant Intake"): the entry
// (or Splits expense, or the matched entry's note), its split, trip, source
// link, the purchase's record and its audit event commit in one batch; so do
// a resend and an Undo. A failure at the record leaves the database exactly
// as it was. Covers the two command hooks this adds: createSplitExpenseRecord's
// withExpense and deleteEntryRecord's withDelete.
import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.ts";
import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { dayBack, makeKey, send, setOrigins, sharedDinner, undo } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

// The real Worker against a database that fails one statement.
function failingFetch(database) {
  return (pathname, init) => worker.fetch(new Request(`http://127.0.0.1${pathname}`, init), { DB: database, ...template.config.vars });
}

// Nonces and the key's last-used time are written before any purchase is
// read; they are the request's, not the purchase's, so they are left out.
function withoutRequestRows(dump) {
  return { ...dump, shortcut_request_nonces: [], assistant_keys: dump.assistant_keys?.map((row) => ({ ...row, last_used_at: null })) };
}

test("a new entry, its split, link and record: a failing record write saves nothing", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await setOrigins(fetchWorker, ["https://receipts.example"]);
  await send(fetchWorker, key, [{ ...sharedDinner({ clientId: "warm" }), shop: "Warm Up Cafe" }]);
  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /INSERT INTO assistant_intake_purchases/);
  const reply = await send(failingFetch(failing.db), key, [{ ...sharedDinner(), source: { label: "Receipt", url: "https://receipts.example/r/1" } }]);
  assert.equal(failing.state.fired, true);
  assert.equal(reply.payload.results[0].outcome, "refused");
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
});

test("a matched entry's note, split and record: a failing record write changes nothing", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const created = await api("/api/entries/create", { accountName: "UOB One", categoryName: "Other", date: dayBack(3), description: "Lantern Noodle House", amountMinor: 5420, entryType: "expense", ownershipType: "direct" });
  assert.equal(created.status, 200);
  const key = await makeKey(fetchWorker);
  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /INSERT INTO assistant_intake_purchases/);
  const reply = await send(failingFetch(failing.db), key, [sharedDinner()]);
  assert.equal(failing.state.fired, true);
  assert.equal(reply.payload.results[0].outcome, "refused");
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
  // And without the failure it is one update: note, category, split.
  const ok = await send(fetchWorker, key, [sharedDinner()]);
  assert.equal(ok.payload.results[0].outcome, "updated", JSON.stringify(ok.payload.results[0]));
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL", created.payload.entryId))[0].n, 1);
});

test("a Splits expense paid by the other person (createSplitExpenseRecord's withExpense): a failing record write saves no expense", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /INSERT INTO assistant_intake_purchases/);
  const reply = await send(failingFetch(failing.db), key, [{ clientId: "joyce-1", day: dayBack(2), shop: "Kiosk Ferry Snacks", total: "12.40", currency: "SGD", paidBy: "Joyce", split: [{ person: "Joyce", share: "half" }] }]);
  assert.equal(failing.state.fired, true);
  assert.equal(reply.payload.results[0].outcome, "refused");
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
});

test("Undo (deleteEntryRecord's withDelete): a failing undo mark keeps the entry, its split and its record", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await send(fetchWorker, key, [sharedDinner()]);
  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /SET undone_at/);
  const reply = await undo(failingFetch(failing.db), key, { clientIds: ["dinner-1"] });
  assert.equal(failing.state.fired, true);
  assert.equal(reply.payload.results[0].undone, false);
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
});

test("a resend: a failing record update leaves the entry as it was", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await send(fetchWorker, key, [sharedDinner()]);
  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /SET content_hash/);
  await send(failingFetch(failing.db), key, [sharedDinner({ note: "Birthday dinner", split: [{ person: "Joyce", share: "all" }] })]);
  assert.equal(failing.state.fired, true);
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
});

test("a trip made with its own Splits group (saveTripEvent's newSplitGroup and withSave): a failure anywhere makes neither", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const createTrip = { name: "Spring trip", startDay: dayBack(6), ownSplitsGroup: true };
  // The group, the trip, the trip's own audit event and the intake's record
  // of it (the second audit statement in that batch).
  for (const [pattern, skip] of [[/INSERT INTO split_groups/, 0], [/INSERT INTO trip_events/, 0], [/INSERT INTO audit_events/, 0], [/INSERT INTO audit_events/, 1]]) {
    const before = await dumpDatabase(db);
    const failing = failingStatement(db, pattern, { skip });
    let status = 0;
    try {
      status = (await send(failingFetch(failing.db), key, [sharedDinner({ trip: "Spring trip" })], undefined, { createTrip })).status;
    } catch {
      status = 500;
    }
    assert.equal(failing.state.fired, true, String(pattern));
    // Not a bare 500: a 503 that says to send it again later (contract 5).
    assert.equal(status, 503, String(pattern));
    assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
  }
});
