// Purchases from another app: the preview (POST /api/intake/purchases/preview)
// and a trip with its own Splits group (createTrip). DOMAIN.md "Assistant
// Intake", "Preview", "Trip and group". Real Worker, real local D1 (demo
// household: Tim the owner, Joyce the partner). Every purchase is invented.
//
// "Writes nothing" is proved the way persistence refactors are: every table
// dumped before and after (tests/support/d1-workspace.mjs dumpDatabase, the
// same rows scripts/persisted-state-snapshot.mjs compares). The one row a
// preview may add is its own rate-limit nonce, which is the preview limit
// itself; it is left out and checked separately.
import assert from "node:assert/strict";
import test from "node:test";

import { assertSameDatabase, createSeededTemplate, dumpDatabase, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { dayBack, JOYCE, konbini, makeKey, post, preview, saveYenRate, send, sharedDinner, TIM, undo } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

function withoutPreviewNonces(dump) {
  return { ...dump, shortcut_request_nonces: dump.shortcut_request_nonces.filter((row) => !String(row.scope).startsWith("intake-preview:")) };
}

// A refused request still used its nonce (read before the body): that is the
// request's, not anything it asked for.
function withoutRequestNonces(dump) {
  return { ...dump, shortcut_request_nonces: dump.shortcut_request_nonces.filter((row) => !String(row.scope).startsWith("intake")) };
}

const withoutIds = (result) => {
  const { entryId: _entryId, splitExpenseId: _splitExpenseId, link: _link, replayed: _replayed, preview: _preview, ...rest } = result;
  return { ...rest, message: rest.message.replace(/^Preview: nothing was saved\. /, "") };
};

const mixed = () => [
  sharedDinner(),
  konbini({ clientId: "konbini-p" }),
  { clientId: "joyce-half", day: dayBack(2), shop: "Kiosk Ferry Snacks", total: "12.40", currency: "SGD", paidBy: "Joyce", paidWith: "Citi Rewards", split: [{ person: "Joyce", share: "half" }] },
  { clientId: "joyce-own", day: dayBack(2), shop: "Lily Florist", total: "30.00", currency: "SGD", paidBy: "Joyce" },
  { clientId: "who-1", day: dayBack(1), shop: "Tea Stall", total: "3.20", currency: "SGD", paidBy: "Alex" }
];

test("a preview answers exactly as the send would, and writes nothing anywhere", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  await saveYenRate(db);
  const key = await makeKey(fetchWorker);
  const before = await dumpDatabase(db);

  const seen = await preview(fetchWorker, key, mixed());
  assert.equal(seen.status, 200, JSON.stringify(seen.payload));
  assert.equal(seen.payload.preview, true);
  assert.equal(seen.payload.batchId, undefined);
  assertSameDatabase(withoutPreviewNonces(await dumpDatabase(db)), withoutPreviewNonces(before));
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM shortcut_request_nonces WHERE scope LIKE 'intake-preview:%'"))[0].n, 1);
  // The key's last use and the day's count are not touched by a preview.
  assert.deepEqual(await rows(db, "SELECT last_used_at FROM assistant_keys"), [{ last_used_at: null }]);

  const [dinner, yen, half, own, who] = seen.payload.results;
  assert.deepEqual([dinner.outcome, yen.outcome, half.outcome, own.outcome, who.outcome], ["saved", "saved", "added_to_splits", "nothing_to_record", "refused"]);
  assert.match(dinner.message, /^Preview: nothing was saved\. Saved Lantern Noodle House/);
  assert.deepEqual(dinner.amount, { amount: 54.2, currency: "SGD" });
  assert.deepEqual(dinner.shares, [{ person: "Tim", amount: 28.29, currency: "SGD" }, { person: "Joyce", amount: 25.91, currency: "SGD" }]);
  assert.deepEqual(yen.amount, { amount: 11.43, currency: "SGD" });
  assert.deepEqual(half.shares, [{ person: "Tim", amount: 6.2, currency: "SGD" }, { person: "Joyce", amount: 6.2, currency: "SGD" }]);
  assert.equal(dinner.entryId, undefined);
  assert.equal(half.splitExpenseId, undefined);

  // The real send gives the same answers, and the balances the preview
  // said would be there after.
  const sent = await send(fetchWorker, key, mixed());
  assert.deepEqual(sent.payload.results.map(withoutIds), seen.payload.results.map(withoutIds));
  const after = Object.fromEntries(seen.payload.balances.groups.map((group) => [group.group, group.after]));
  const nowAfterSend = Object.fromEntries(sent.payload.balances.groups.map((group) => [group.group, group.now]));
  assert.deepEqual(nowAfterSend, after);
  assert.ok(Object.keys(after).length >= 1);
});

test("a preview of 20 purchases, and one with a refusal in it, writes nothing", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const twenty = Array.from({ length: 20 }, (_, index) => ({
    clientId: `kiosk-${index}`, day: dayBack(1 + (index % 5)), shop: `Corner Kiosk ${index + 1}`, total: `${index + 1}.10`, currency: "SGD", paidWith: "UOB One",
    ...(index % 4 === 0 ? { split: [{ person: "Joyce", share: "half" }] } : {})
  }));
  const before = await dumpDatabase(db);
  const big = await preview(fetchWorker, key, twenty);
  assert.equal(big.status, 200);
  assert.equal(big.payload.results.length, 20);
  assert.deepEqual([...new Set(big.payload.results.map((result) => result.outcome))], ["saved"]);
  const withRefusal = await preview(fetchWorker, key, [twenty[0], { ...twenty[1], note: "card 4111 1111 1111 1111" }]);
  assert.deepEqual(withRefusal.payload.results.map((result) => result.outcome), ["saved", "refused"]);
  assertSameDatabase(withoutPreviewNonces(await dumpDatabase(db)), withoutPreviewNonces(before));
});

test("\"preview\": true on the saving address is refused, never saved", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const count = (await rows(db, "SELECT COUNT(*) AS n FROM transactions"))[0].n;
  const reply = await send(fetchWorker, key, [sharedDinner()], undefined, { preview: true });
  assert.equal(reply.status, 400);
  assert.match(reply.payload.error, /\/api\/intake\/purchases\/preview/);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions"))[0].n, count);
});

test("a trip that is not there is flagged, never made by itself", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const reply = await send(fetchWorker, key, [sharedDinner({ trip: "Nowhere weekend" })]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "saved");
  const flag = result.flags.find((item) => item.code === "trip_not_found");
  assert.match(flag.message, /^Trip not found: Nowhere weekend\./);
  assert.deepEqual(await rows(db, "SELECT name FROM trip_events"), []);
});

test("createTrip: a preview says it would; a send makes the trip with its own Splits group, the purchase goes in it, and a second send reuses it", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const createTrip = { name: "Spring trip", startDay: dayBack(6), endDay: dayBack(0), ownSplitsGroup: true };
  const before = await dumpDatabase(db);

  const seen = await preview(fetchWorker, key, [sharedDinner({ trip: "Spring trip" })], undefined, { createTrip });
  assert.deepEqual(seen.payload.createTrip, { name: "Spring trip", outcome: "would_create", message: "Would make the trip Spring trip with its own Splits group of the same name." });
  assert.deepEqual(seen.payload.balances.groups, [{
    group: "Spring trip", currency: "SGD",
    now: { settled: true, text: "Nobody owes anything." },
    after: { owes: "Joyce", to: "Tim", amount: 25.91, currency: "SGD", text: "Joyce owes Tim SGD 25.91." }
  }]);
  assert.deepEqual(seen.payload.balances.trips, [{
    trip: "Spring trip", currency: "SGD",
    people: [
      { person: "Tim", paidNow: 0, paidAfter: 54.2, shareNow: 0, shareAfter: 28.29 },
      { person: "Joyce", paidNow: 0, paidAfter: 0, shareNow: 0, shareAfter: 25.91 }
    ]
  }]);
  assertSameDatabase(withoutPreviewNonces(await dumpDatabase(db)), withoutPreviewNonces(before));

  const sent = await send(fetchWorker, key, [sharedDinner({ trip: "Spring trip" })], undefined, { createTrip });
  assert.equal(sent.payload.createTrip.outcome, "created");
  const [trip] = await rows(db, "SELECT trip_events.id, trip_events.name, split_groups.group_name, split_groups.currency FROM trip_events JOIN split_groups ON split_groups.id = trip_events.split_group_id");
  assert.deepEqual({ name: trip.name, group: trip.group_name, currency: trip.currency }, { name: "Spring trip", group: "Spring trip", currency: "SGD" });
  const [split] = await rows(db, "SELECT se.split_group_id FROM split_expenses AS se WHERE se.linked_transaction_id = ?", sent.payload.results[0].entryId);
  const [onTrip] = await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", sent.payload.results[0].entryId);
  assert.equal(onTrip.trip_event_id, trip.id);
  assert.equal((await rows(db, "SELECT split_group_id FROM trip_events WHERE id = ?", trip.id))[0].split_group_id, split.split_group_id);
  assert.deepEqual(sent.payload.balances.groups, [{ group: "Spring trip", currency: "SGD", now: { owes: "Joyce", to: "Tim", amount: 25.91, currency: "SGD", text: "Joyce owes Tim SGD 25.91." } }]);
  assert.deepEqual(sent.payload.balances.trips[0].people, [{ person: "Tim", paid: 54.2, share: 28.29 }, { person: "Joyce", paid: 0, share: 25.91 }]);

  const again = await send(fetchWorker, key, [sharedDinner({ clientId: "dinner-2", shop: "Kopi Corner", total: "8.00", items: [], split: [{ person: "Joyce", share: "half" }], trip: "spring TRIP " })], undefined, { createTrip: { ...createTrip, name: " spring trip" } });
  assert.equal(again.payload.createTrip.outcome, "reused");
  assert.match(again.payload.createTrip.message, /follows the Splits group Spring trip/);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_events"))[0].n, 1);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM split_groups WHERE group_name = 'Spring trip'"))[0].n, 1);
  assert.deepEqual(again.payload.balances.groups[0].now, { owes: "Joyce", to: "Tim", amount: 29.91, currency: "SGD", text: "Joyce owes Tim SGD 29.91." });
});

test("createTrip is refused over another open trip's days and for a name that looks like an address; a trip nothing went on is taken away again", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const badName = await send(fetchWorker, key, [sharedDinner()], undefined, { createTrip: { name: "https://receipts.example/t/1", startDay: dayBack(3) } });
  assert.equal(badName.status, 400);

  const lonely = await send(fetchWorker, key, [{ clientId: "who-1", day: dayBack(1), shop: "Tea Stall", total: "3.20", currency: "SGD", paidBy: "Alex" }], undefined, { createTrip: { name: "Lonely trip", startDay: dayBack(2), ownSplitsGroup: true } });
  assert.equal(lonely.payload.createTrip.outcome, "removed");
  assert.deepEqual(await rows(db, "SELECT * FROM trip_events"), []);
  assert.deepEqual(await rows(db, "SELECT * FROM split_groups WHERE group_name = 'Lonely trip'"), []);

  await api("/api/trip-events/save", { name: "Harbour weekend", startDate: dayBack(5), endDate: dayBack(1) });
  const overlap = await send(fetchWorker, key, [sharedDinner()], undefined, { createTrip: { name: "Island hop", startDay: dayBack(2), endDay: dayBack(0) } });
  assert.equal(overlap.payload.createTrip.outcome, "refused");
  assert.match(overlap.payload.createTrip.message, /Harbour weekend already covers some of those days/);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_events"))[0].n, 1);
});

test("undoing the batch that made a trip takes the trip away; its Splits group stays, holding only Splits history", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const sent = await send(fetchWorker, key, [sharedDinner({ trip: "Spring trip" })], undefined, { createTrip: { name: "Spring trip", startDay: dayBack(6), ownSplitsGroup: true } });
  assert.equal(sent.payload.createTrip.outcome, "created");
  const reply = await undo(fetchWorker, key, { batchId: sent.payload.batchId });
  assert.deepEqual(reply.payload.results.map((result) => result.undone), [true, true]);
  assert.deepEqual(await rows(db, "SELECT * FROM trip_events"), []);
  // The app has no group delete: the group stays, with the undone split in
  // its Splits history and nothing owed in it.
  const [group] = await rows(db, "SELECT id FROM split_groups WHERE group_name = 'Spring trip'");
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM split_expenses WHERE split_group_id = ? AND deleted_at IS NULL", group.id), [{ n: 0 }]);
  // People and other groups are untouched.
  assert.ok((await rows(db, "SELECT COUNT(*) AS n FROM split_groups"))[0].n >= 1);
  assert.deepEqual((await rows(db, "SELECT id FROM people ORDER BY id")).map((row) => row.id), [JOYCE, TIM].sort());
});

test("amounts in the contract are decimal numbers as printed, yen included; the reply names the contract", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const group = await api("/api/splits/groups/create", { name: "Yen weekend", currency: "JPY", expenseSource: "mixed" });
  assert.equal(group.status, 200, JSON.stringify(group.payload));
  const trip = await api("/api/trip-events/save", { name: "Yen weekend", startDate: dayBack(4), endDate: dayBack(0), currency: "JPY", splitGroupId: group.payload.groupId });
  assert.equal(trip.status, 200, JSON.stringify(trip.payload));
  const purchase = { clientId: "yen-joyce", day: dayBack(2), shop: "Hoshi Mart Gyoen-mae", total: "¥1,280", currency: "JPY", paidBy: "Joyce", paidWith: "cash", trip: "Yen weekend", split: [{ person: "Joyce", share: "half" }] };
  const sent = await send(fetchWorker, key, [purchase]);
  const [result] = sent.payload.results;
  assert.equal(result.outcome, "added_to_splits", JSON.stringify(result));
  assert.deepEqual(result.amount, { amount: 1280, currency: "JPY" });
  assert.deepEqual(result.shares, [{ person: "Tim", amount: 640, currency: "JPY" }, { person: "Joyce", amount: 640, currency: "JPY" }]);
  assert.match(result.message, /JPY 1,280/);
  assert.deepEqual(sent.payload.balances.groups, [{ group: "Yen weekend", currency: "JPY", now: { owes: "Tim", to: "Joyce", amount: 640, currency: "JPY", text: "Tim owes Joyce JPY 640." } }]);
  // Stored as the app keeps every amount (hundredths, yen too).
  assert.deepEqual(await rows(db, "SELECT total_amount_minor, currency FROM split_expenses WHERE id = ?", result.splitExpenseId), [{ total_amount_minor: 128000, currency: "JPY" }]);
  const status = await post(fetchWorker, key, "/api/intake/purchases/status", { clientIds: ["yen-joyce"] });
  assert.deepEqual({ ...status.payload.purchases[0], date: undefined }, {
    clientId: "yen-joyce", state: "added_to_splits", confirmed: false, amount: 1280, currency: "JPY", date: undefined,
    shares: [{ person: "Tim", amount: 640, currency: "JPY" }, { person: "Joyce", amount: 640, currency: "JPY" }]
  });
  assert.equal(sent.payload.contract.version, 5);
  assert.deepEqual(sent.payload.contract.fields.send, ["purchases", "createTrip"]);
  // Three decimals are not an amount any supported currency prints.
  const three = await preview(fetchWorker, key, [{ ...purchase, clientId: "three", total: "12.345", currency: "SGD", trip: undefined }]);
  assert.deepEqual([three.payload.results[0].outcome, three.payload.results[0].field], ["refused", "total"]);
});

test("a field this server does not know is refused, never ignored", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const before = await dumpDatabase(db);
  const topLevel = await send(fetchWorker, key, [sharedDinner()], undefined, { dryRun: true });
  assert.deepEqual([topLevel.status, topLevel.payload.code, topLevel.payload.field], [400, "unknown_field", "dryRun"]);
  assert.equal(topLevel.payload.contract.version, 5);
  assert.deepEqual([topLevel.payload.contract.tripOperations.includes("dates"), topLevel.payload.contract.fields.trips.includes("allowSecond"), topLevel.payload.contract.tripPreview], [true, true, ["dates", "delete"]]);
  const onPreview = await preview(fetchWorker, key, [sharedDinner()], undefined, { preview: true });
  assert.deepEqual([onPreview.status, onPreview.payload.field], [400, "preview"]);
  assertSameDatabase(withoutRequestNonces(await dumpDatabase(db)), withoutRequestNonces(before));
  const inPurchase = await send(fetchWorker, key, [{ ...sharedDinner(), tip: "2.00" }]);
  assert.deepEqual([inPurchase.payload.results[0].outcome, inPurchase.payload.results[0].field], ["refused", "tip"]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM assistant_intake_purchases"))[0].n, 0);
});
