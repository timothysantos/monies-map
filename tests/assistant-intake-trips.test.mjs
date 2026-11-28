// A sender's trips by its own id (DOMAIN.md "Sender Trip"): POST
// /api/intake/trips, and the same operations through a service binding
// (src/server/intake-binding.ts; the real two-Worker runtime proof is
// tests/runtime/intake-binding.runtime.mjs). Real Worker, real local D1
// (demo household: Tim the owner, Joyce the partner). Invented data only.
import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.ts";
import { callIntake } from "../src/server/intake-binding.ts";
import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { dayBack, makeKey, post, send, sharedDinner, TIM } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const trips = (fetchWorker, key, body, options) => post(fetchWorker, key, "/api/intake/trips", body, options);
const start = { operation: "start", senderTripId: "app-trip-42", name: "Spring trip", startDay: dayBack(6), endDay: dayBack(0) };

function withoutRequestRows(dump) {
  return { ...dump, shortcut_request_nonces: [], assistant_keys: dump.assistant_keys?.map((row) => ({ ...row, last_used_at: null })) };
}

test("start makes the trip with its own Splits group and links it by the sender's id; again is a no-op; a name already there is offered, never doubled", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const made = await trips(fetchWorker, key, start);
  assert.equal(made.status, 200, JSON.stringify(made.payload));
  assert.equal(made.payload.outcome, "started");
  const { path, link, splitsGroupPath, splitsGroupLink, ...madeTrip } = made.payload.trip;
  assert.deepEqual({ ...madeTrip, tripId: undefined }, { tripId: undefined, name: "Spring trip", startDay: dayBack(6), endDay: dayBack(0), putAway: false, splitsGroup: "Spring trip", senderTripId: "app-trip-42" });
  assert.deepEqual([path, link], [`/trips/${madeTrip.tripId}`, `http://127.0.0.1/trips/${madeTrip.tripId}`]);
  assert.match(splitsGroupPath, /^\/splits\?split_group=/);
  assert.ok(splitsGroupLink.endsWith(splitsGroupPath));
  const [trip] = await rows(db, "SELECT trip_events.id, split_groups.group_name FROM trip_events JOIN split_groups ON split_groups.id = trip_events.split_group_id");
  assert.equal(trip.group_name, "Spring trip");
  assert.deepEqual(await rows(db, "SELECT sender_trip_id, trip_event_id, group_made, written_name FROM intake_trip_links"), [{ sender_trip_id: "app-trip-42", trip_event_id: trip.id, group_made: 1, written_name: "Spring trip" }]);

  const again = await trips(fetchWorker, key, start);
  assert.equal(again.payload.outcome, "already_linked");
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_events"))[0].n, 1);

  const twin = await trips(fetchWorker, key, { ...start, senderTripId: "app-trip-43", name: " spring TRIP" });
  assert.deepEqual([twin.status, twin.payload.code, twin.payload.candidate.tripId], [409, "name_taken", trip.id]);
  const overlap = await trips(fetchWorker, key, { ...start, senderTripId: "app-trip-43", name: "Island hop" });
  assert.deepEqual([overlap.status, overlap.payload.code], [409, "overlaps"]);

  // Link to one the person already has, by its id.
  const own = await api("/api/trip-events/save", { name: "Harbour weekend", startDate: dayBack(30), endDate: dayBack(28) });
  const linked = await trips(fetchWorker, key, { operation: "start", senderTripId: "app-trip-7", linkTripId: own.payload.tripEvent.id });
  assert.deepEqual([linked.payload.outcome, linked.payload.trip.name, linked.payload.trip.splitsGroup], ["linked", "Harbour weekend", null]);
  const taken = await trips(fetchWorker, key, { operation: "start", senderTripId: "app-trip-8", linkTripId: own.payload.tripEvent.id });
  assert.deepEqual([taken.status, taken.payload.code], [409, "linked_elsewhere"]);

  // A purchase names the trip by the sender's id, never its name.
  const sent = await send(fetchWorker, key, [{ ...sharedDinner(), senderTripId: "app-trip-42" }]);
  const [onTrip] = await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", sent.payload.results[0].entryId);
  assert.equal(onTrip.trip_event_id, trip.id);
  assert.equal(sent.payload.balances.groups[0].group, "Spring trip");
  const lost = await send(fetchWorker, key, [{ ...sharedDinner({ clientId: "d-2", shop: "Kopi Corner" }), senderTripId: "never-started" }]);
  assert.equal(lost.payload.results[0].flags.find((flag) => flag.code === "trip_not_linked").message, "No trip is linked as never-started. It is on no trip; start the trip first.");
});

test("rename follows the sender, and keeps a name the person changed in Monies Map", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, start);
  const renamed = await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-42", name: "Spring in the hills" });
  assert.equal(renamed.payload.message, "Renamed the trip to Spring in the hills. Its Splits group is now Spring in the hills too.");
  assert.deepEqual(await rows(db, "SELECT trip_events.name, split_groups.group_name FROM trip_events JOIN split_groups ON split_groups.id = trip_events.split_group_id"), [{ name: "Spring in the hills", group_name: "Spring in the hills" }]);

  // The person renames the group in Monies Map: the next rename keeps it.
  await db.prepare("UPDATE split_groups SET group_name = 'Hills fund' WHERE group_name = 'Spring in the hills'").run();
  const second = await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-42", name: "Hills" });
  assert.match(second.payload.message, /Kept the Splits group's name Hills fund/);
  assert.deepEqual(second.payload.kept, [{ field: "splitsGroup", reason: "kept: changed in Monies Map" }]);
  // The person renames the trip: the sender's rename is kept out.
  await db.prepare("UPDATE trip_events SET name = 'Our hills trip'").run();
  const third = await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-42", name: "Hills again" });
  assert.deepEqual([third.payload.outcome, third.payload.kept[0].reason], ["kept", "kept: changed in Monies Map"]);
  assert.deepEqual(await rows(db, "SELECT name FROM trip_events"), [{ name: "Our hills trip" }]);
});

test("put away, bring back, list and status", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, start);
  await db.prepare("INSERT INTO households (id, name) VALUES ('household-other', 'Another household')").run();
  await db.prepare("INSERT INTO trip_events (id, household_id, name, icon_key) VALUES ('trip-other-household', 'household-other', 'Not theirs', 'star')").run();
  const away = await trips(fetchWorker, key, { operation: "putAway", senderTripId: "app-trip-42" });
  assert.equal(away.payload.trip.putAway, true);
  assert.deepEqual((await trips(fetchWorker, key, { operation: "list" })).payload.trips, []);
  await trips(fetchWorker, key, { operation: "bringBack", senderTripId: "app-trip-42" });
  const listed = (await trips(fetchWorker, key, { operation: "list" })).payload.trips;
  assert.deepEqual(listed.map((trip) => [trip.name, trip.splitsGroup, trip.senderTripId]), [["Spring trip", "Spring trip", "app-trip-42"]]);

  await send(fetchWorker, key, [{ ...sharedDinner(), senderTripId: "app-trip-42" }, { clientId: "u-1", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", unsure: ["total"], senderTripId: "app-trip-42" }]);
  const status = await trips(fetchWorker, key, { operation: "status", senderTripId: "app-trip-42" });
  assert.deepEqual({ settled: status.payload.settled, balance: status.payload.balance, purchases: status.payload.purchases }, {
    settled: false,
    balance: { owes: "Joyce", to: "Tim", amount: 25.91, currency: "SGD", text: "Joyce owes Tim SGD 25.91." },
    purchases: { saved: 1, needsALook: 1, nothingToRecord: 0 }
  });
});

test("bookings before the trip, added through the trip command (the household's own app, through the binding)", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await db.prepare("INSERT INTO login_identities (id, household_id, provider, email, person_id) VALUES ('login-x', 'household-1', 'cloudflare_access', 'tim@household.example', ?)").bind(TIM).run();
  const env = { DB: db, ...template.config.vars };
  const app = async (body) => ({ payload: (await callIntake(env, "trips", "tim@household.example", body)).body });
  await app(start);
  const booked = await api("/api/entries/create", { accountName: "UOB One", categoryName: "Travel", date: dayBack(20), description: "SKYHOP AIRWAYS BOOKING", amountMinor: 45600, entryType: "expense", ownershipType: "direct" });
  const found = await app({ operation: "bookings", senderTripId: "app-trip-42", search: "skyhop" });
  assert.deepEqual(found.payload.bookings.map((item) => [item.entryId, item.amount, item.currency]), [[booked.payload.entryId, 456, "SGD"]]);
  const added = await app({ operation: "addEntries", senderTripId: "app-trip-42", entryIds: [booked.payload.entryId] });
  assert.equal(added.payload.message, "Put 1 entry on Spring trip.");
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_event_entries WHERE transaction_id = ?", booked.payload.entryId))[0].n, 1);
});

test("delete: unlink keeps everything; take back (previewed first, writing nothing) undoes what was sent, keeps a certified entry stripped of what was sent, and keeps a trip that holds the person's own entries", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, start);
  const sent = await send(fetchWorker, key, [
    { ...sharedDinner(), senderTripId: "app-trip-42", note: "From the app" },
    { clientId: "c-1", day: dayBack(3), shop: "Hillside Hotel", total: "200.00", currency: "SGD", paidWith: "UOB One", senderTripId: "app-trip-42" }
  ]);
  const [dinner, hotel] = sent.payload.results;
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE id = ?").bind(hotel.entryId).run();

  const before = await dumpDatabase(db);
  const seen = await trips(fetchWorker, key, { operation: "delete", senderTripId: "app-trip-42", mode: "takeBack", preview: true });
  assert.equal(seen.status, 200, JSON.stringify(seen.payload));
  assert.equal(seen.payload.preview, true);
  assert.match(seen.payload.message, /^Preview: nothing was changed\. Would take back 1 of the 2 purchases sent under Spring trip and would delete the trip\.$/);
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));

  // The person put one of their own entries on the trip meanwhile: the trip stays.
  const own = await api("/api/entries/create", { accountName: "UOB One", categoryName: "Other", date: dayBack(3), description: "Taxi", amountMinor: 1500, entryType: "expense", ownershipType: "direct" });
  const tripId = (await rows(db, "SELECT id FROM trip_events"))[0].id;
  await api("/api/trip-events/entries/set", { entryIds: [own.payload.entryId], tripEventId: tripId });
  const done = await trips(fetchWorker, key, { operation: "delete", senderTripId: "app-trip-42", mode: "takeBack" });
  assert.equal(done.payload.outcome, "taken_back_trip_kept");
  assert.deepEqual(done.payload.removed, [{ what: "entry", name: "Lantern Noodle House" }]);
  assert.deepEqual(done.payload.kept.map((item) => item.what), ["entry", "trip", "splits_group"]);
  assert.match(done.payload.kept[1].why, /1 entry this app did not send is on it/);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", dinner.entryId))[0].n, 0);
  const [kept] = await rows(db, "SELECT note FROM transactions WHERE id = ?", hotel.entryId);
  assert.equal(kept.note, null);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_event_entries WHERE transaction_id = ?", hotel.entryId))[0].n, 0);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_event_entries WHERE transaction_id = ?", own.payload.entryId))[0].n, 1);

  // Unlink leaves the trip and everything on it.
  const unlinked = await trips(fetchWorker, key, { operation: "delete", senderTripId: "app-trip-42", mode: "unlink" });
  assert.equal(unlinked.payload.outcome, "unlinked");
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_events"))[0].n, 1);
  assert.deepEqual(await rows(db, "SELECT * FROM intake_trip_links"), []);
});

test("refused: an unknown field, an operation it does not know, a trip never started", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  assert.deepEqual([(await trips(fetchWorker, key, { ...start, colour: "red" })).payload.field], ["colour"]);
  assert.equal((await trips(fetchWorker, key, { operation: "archive", senderTripId: "x" })).status, 400);
  assert.equal((await trips(fetchWorker, key, { operation: "status", senderTripId: "never" })).status, 404);
  assert.equal((await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-42", name: "https://receipts.example/t" })).status, 404);
  assert.deepEqual(await rows(db, "SELECT * FROM trip_events"), []);
});

test("start is all-or-nothing: the trip, its group and the link land together or not at all", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  for (const pattern of [/INSERT INTO intake_trip_links/, /INSERT INTO split_groups/]) {
    const before = await dumpDatabase(db);
    const failing = failingStatement(db, pattern);
    const response = await worker.fetch(new Request("http://127.0.0.1/api/intake/trips", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-monies-nonce": crypto.randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
      body: JSON.stringify(start)
    }), { DB: failing.db, ...template.config.vars }).catch(() => ({ status: 500 }));
    assert.equal(failing.state.fired, true, String(pattern));
    assert.equal(response.status, 503, String(pattern));
    assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
  }
  // A rename whose group step fails renames nothing.
  await trips(fetchWorker, key, start);
  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /UPDATE split_groups SET group_name/);
  await worker.fetch(new Request("http://127.0.0.1/api/intake/trips", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-monies-nonce": crypto.randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    body: JSON.stringify({ operation: "rename", senderTripId: "app-trip-42", name: "Hills" })
  }), { DB: failing.db, ...template.config.vars }).catch(() => null);
  assert.equal(failing.state.fired, true);
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
});

test("through a service binding: the person's Access email is the identity, an unknown email is refused, and the answers are the HTTP route's", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const env = { DB: db, ...template.config.vars };
  await db.prepare("INSERT INTO login_identities (id, household_id, provider, email, person_id) VALUES ('login-x', 'household-1', 'cloudflare_access', 'tim@household.example', ?)").bind(TIM).run();
  const unknown = await callIntake(env, "send", "stranger@elsewhere.example", { purchases: [sharedDinner()] });
  assert.deepEqual([unknown.status, unknown.body.ok], [403, false]);
  const started = await callIntake(env, "trips", "TIM@household.example", start);
  assert.equal(started.body.outcome, "started");
  const sent = await callIntake(env, "send", "tim@household.example", { purchases: [{ ...sharedDinner(), senderTripId: "app-trip-42" }] });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.results[0].outcome, "saved");
  assert.deepEqual(await rows(db, "SELECT key_id, person_id FROM assistant_intake_purchases"), [{ key_id: `binding:${TIM}`, person_id: TIM }]);
  // The same validation: an unknown field is refused there too.
  assert.equal((await callIntake(env, "preview", "tim@household.example", { purchases: [sharedDinner()], dryRun: true })).body.field, "dryRun");
  assert.equal((await callIntake(env, "nonsense", "tim@household.example", {})).status, 400);
  // A key made in Settings works alongside, for an assistant on a computer;
  // both are Tim, so the key reads what the binding sent for him.
  const key = await makeKey(fetchWorker);
  assert.equal((await post(fetchWorker, key, "/api/intake/purchases/status", { clientIds: ["dinner-1"] })).payload.purchases[0].state, "saved");
});
