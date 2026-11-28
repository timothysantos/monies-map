// Contract version 4 of the intake (DOMAIN.md "Sender Trip", "Assistant
// Intake"; docs/audits/assistant-intake.md): a trip's days from the sending
// app, the trip page's address in trip replies, a deliberate second trip,
// and a sender seeing and changing only what it sent itself. Also the audit
// fixes of 2026-11-29 (card numbers in any spacing, yen with cents, a card
// that is the other person's, take back over a settled split or a certified
// matched entry, a made trip kept for its Needs a look lines, one write per
// matched purchase). Real Worker on a local D1 seeded with the demo
// household (Tim the owner, Joyce the partner). Invented data only.
import assert from "node:assert/strict";
import test from "node:test";

import { callIntake } from "../src/server/intake-binding.ts";
import { containsCardNumber } from "../src/domain/assistant-intake.ts";
import { distinctTripEventName } from "../src/domain/trip-events.ts";
import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { dayBack, JOYCE, makeKey, post, send, sharedDinner, TIM, undo } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const trips = (fetchWorker, key, body) => post(fetchWorker, key, "/api/intake/trips", body);
const start = { operation: "start", senderTripId: "app-trip-42", name: "Spring trip", startDay: dayBack(6), endDay: dayBack(1) };
const APP = "https://app.household.example";

function withoutRequestRows(dump) {
  return { ...dump, shortcut_request_nonces: [], assistant_keys: dump.assistant_keys?.map((row) => ({ ...row, last_used_at: null })) };
}

// The household's own app, through the binding, signed in as Tim.
async function bindingFor(db) {
  await db.prepare("INSERT INTO login_identities (id, household_id, provider, email, person_id) VALUES ('login-tim', 'household-1', 'cloudflare_access', 'tim@household.example', ?)").bind(TIM).run();
  const env = { DB: db, ...template.config.vars, SHORTCUT_APP_ORIGIN: APP };
  return (operation, body) => callIntake(env, operation, "tim@household.example", body);
}

test("dates: the sending app moves a trip's days; entries on it stay on it; days changed in Monies Map are kept; a preview writes nothing", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, start);
  const sent = await send(fetchWorker, key, [{ ...sharedDinner({ day: dayBack(3) }), senderTripId: "app-trip-42" }]);
  const entryId = sent.payload.results[0].entryId;

  // A preview first: the answer of a change, nothing written.
  const before = await dumpDatabase(db);
  const seen = await trips(fetchWorker, key, { operation: "dates", senderTripId: "app-trip-42", startDay: dayBack(2), preview: true });
  assert.equal(seen.status, 200, JSON.stringify(seen.payload));
  assert.deepEqual([seen.payload.preview, seen.payload.outcome, seen.payload.outside, seen.payload.trip.startDay, seen.payload.trip.endDay], [true, "dated", 1, dayBack(2), dayBack(1)]);
  assert.equal(seen.payload.message, `Preview: nothing was changed. Spring trip now runs from ${dayBack(2)} to ${dayBack(1)}. 1 entry on it falls outside those days and stays on it.`);
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));

  const moved = await trips(fetchWorker, key, { operation: "dates", senderTripId: "app-trip-42", startDay: dayBack(2) });
  assert.equal(moved.payload.outcome, "dated");
  assert.deepEqual(await rows(db, "SELECT start_date, end_date FROM trip_events"), [{ start_date: dayBack(2), end_date: dayBack(1) }]);
  // The dinner, now outside the days, is still on the trip.
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_event_entries WHERE transaction_id = ?", entryId))[0].n, 1);
  assert.deepEqual(await rows(db, "SELECT written_start_day, written_end_day FROM intake_trip_links"), [{ written_start_day: dayBack(2), written_end_day: dayBack(1) }]);
  // Only an end day: the start stays.
  const longer = await trips(fetchWorker, key, { operation: "dates", senderTripId: "app-trip-42", endDay: dayBack(0) });
  assert.deepEqual([longer.payload.trip.startDay, longer.payload.trip.endDay], [dayBack(2), dayBack(0)]);
  const same = await trips(fetchWorker, key, { operation: "dates", senderTripId: "app-trip-42", endDay: dayBack(0) });
  assert.equal(same.payload.outcome, "unchanged");

  // The person changes the days in Monies Map: the sender's next days are kept out.
  await db.prepare("UPDATE trip_events SET start_date = ?, end_date = ?").bind(dayBack(5), dayBack(0)).run();
  const kept = await trips(fetchWorker, key, { operation: "dates", senderTripId: "app-trip-42", startDay: dayBack(1) });
  assert.deepEqual([kept.payload.outcome, kept.payload.kept], ["kept", [{ field: "dates", reason: "kept: changed in Monies Map" }]]);
  assert.deepEqual(await rows(db, "SELECT start_date, end_date FROM trip_events"), [{ start_date: dayBack(5), end_date: dayBack(0) }]);
});

test("dates refused: no day, a bad day, the end before the start, too long, not linked; all-or-nothing with the pairing's days", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, start);
  for (const body of [{}, { startDay: "2031-02-30" }, { startDay: dayBack(1), endDay: dayBack(3) }, { startDay: "2026-01-01", endDay: "2026-12-31" }]) {
    const refused = await trips(fetchWorker, key, { operation: "dates", senderTripId: "app-trip-42", ...body });
    assert.equal(refused.status, 400, JSON.stringify(body));
  }
  assert.equal((await trips(fetchWorker, key, { operation: "dates", senderTripId: "never", startDay: dayBack(1) })).status, 404);
  assert.equal((await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-42", name: "Hills", preview: true })).status, 400);

  const before = await dumpDatabase(db);
  const failing = failingStatement(db, /UPDATE intake_trip_links SET written_start_day/);
  const env = { DB: failing.db, ...template.config.vars };
  const { default: worker } = await import("../src/index.ts");
  await worker.fetch(new Request("http://127.0.0.1/api/intake/trips", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-monies-nonce": crypto.randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    body: JSON.stringify({ operation: "dates", senderTripId: "app-trip-42", startDay: dayBack(2) })
  }), env).catch(() => null);
  assert.equal(failing.state.fired, true);
  assertSameDatabase(withoutRequestRows(await dumpDatabase(db)), withoutRequestRows(before));
});

test("trip replies carry the trip page's and its Splits group's address in Monies Map; purchases keep the entry's", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const call = await bindingFor(db);
  const started = await call("trips", start);
  const trip = started.body.trip;
  assert.equal(trip.path, `/trips/${trip.tripId}`);
  assert.equal(trip.link, `${APP}/trips/${trip.tripId}`);
  const [group] = await rows(db, "SELECT id FROM split_groups WHERE group_name = 'Spring trip'");
  assert.equal(trip.splitsGroupPath, `/splits?split_group=${group.id}`);
  assert.equal(trip.splitsGroupLink, `${APP}/splits?split_group=${group.id}`);
  for (const operation of ["status", "rename"]) {
    const reply = await call("trips", { operation, senderTripId: "app-trip-42", ...(operation === "rename" ? { name: "Spring hills" } : {}) });
    assert.equal(reply.body.trip.link, `${APP}/trips/${trip.tripId}`, operation);
  }
  const listed = (await call("trips", { operation: "list" })).body.trips;
  assert.equal(listed[0].path, `/trips/${trip.tripId}`);
  const sent = await call("send", { purchases: [{ ...sharedDinner(), senderTripId: "app-trip-42" }] });
  assert.match(sent.body.results[0].link, new RegExp(`^${APP}/entries\\?editing_entry=`));
  // A trip with no group has no group address.
  const plain = await call("trips", { operation: "start", senderTripId: "app-trip-9", name: "Day out", startDay: dayBack(30), ownSplitsGroup: false });
  assert.equal(plain.body.trip.splitsGroupLink, undefined);
});

test("a second trip of the same name only when asked: its own name and group, nothing moved onto it, and a purchase on a day both cover goes on neither", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const first = await trips(fetchWorker, key, start);
  const sent = await send(fetchWorker, key, [{ ...sharedDinner(), senderTripId: "app-trip-42" }]);
  const twin = { ...start, senderTripId: "app-trip-43" };
  assert.deepEqual([(await trips(fetchWorker, key, twin)).payload.code], ["name_taken"]);
  assert.equal((await trips(fetchWorker, key, { ...twin, allowSecond: "yes" })).status, 400);

  const second = await trips(fetchWorker, key, { ...twin, allowSecond: true });
  assert.equal(second.status, 200, JSON.stringify(second.payload));
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(dayBack(6).slice(5, 7)) - 1];
  const name = `Spring trip (${month} ${dayBack(6).slice(0, 4)})`;
  assert.deepEqual([second.payload.outcome, second.payload.trip.name, second.payload.trip.splitsGroup], ["started_second", name, name]);
  assert.match(second.payload.message, /a trip called Spring trip is already there/);
  assert.notEqual(second.payload.trip.tripId, first.payload.trip.tripId);
  // The dinner already on the first trip stays there.
  assert.deepEqual(await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", sent.payload.results[0].entryId), [{ trip_event_id: first.payload.trip.tripId }]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM split_groups WHERE group_name IN ('Spring trip', ?)", name))[0].n, 2);

  // No trip named, a day both cover: saved, on neither, and said.
  const loose = await send(fetchWorker, key, [{ clientId: "loose-1", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", paidWith: "UOB One" }]);
  const [result] = loose.payload.results;
  assert.equal(result.outcome, "saved");
  assert.deepEqual(result.flags.map((flag) => flag.code), ["trip_unclear", "category_other"]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_event_entries WHERE transaction_id = ?", result.entryId))[0].n, 0);
  // Named by the sender's id, it goes on the one named.
  const named = await send(fetchWorker, key, [{ clientId: "loose-2", day: dayBack(2), shop: "Pier Cafe", total: "8.00", currency: "SGD", paidWith: "UOB One", senderTripId: "app-trip-43" }]);
  assert.deepEqual(await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", named.payload.results[0].entryId), [{ trip_event_id: second.payload.trip.tripId }]);

  // Only overlapping days, another name: that name is kept.
  const other = await trips(fetchWorker, key, { operation: "start", senderTripId: "app-trip-44", name: "Island hop", startDay: dayBack(2), endDay: dayBack(1), allowSecond: true });
  assert.deepEqual([other.payload.outcome, other.payload.trip.name], ["started_second", "Island hop"]);
  // A Splits group of the name already there (no trip of it): the trip keeps
  // its name and its own new group gets the month-year name, never a twin.
  const group = await api("/api/splits/groups/create", { name: "Ski week", currency: "SGD", expenseSource: "mixed" });
  assert.equal(group.status, 200, JSON.stringify(group.payload));
  const ski = await trips(fetchWorker, key, { operation: "start", senderTripId: "app-trip-45", name: "Ski week", startDay: "2026-02-02", endDay: "2026-02-06" });
  assert.equal(ski.status, 200, JSON.stringify(ski.payload));
  assert.deepEqual([ski.payload.outcome, ski.payload.trip.name, ski.payload.trip.splitsGroup], ["started", "Ski week", "Ski week (Feb 2026)"]);
  assert.equal(ski.payload.message, "Made the trip Ski week, with its own Splits group Ski week (Feb 2026) (a group called Ski week is already there), and linked it.");
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM split_groups WHERE group_name = 'Ski week'"))[0].n, 1);
  // Renamed from the app: its group, still as made, follows.
  const renamed = await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-45", name: "Snow week" });
  assert.equal(renamed.payload.message, "Renamed the trip to Snow week. Its Splits group is now Snow week too.");
  assert.equal(renamed.payload.trip.splitsGroup, "Snow week");
});

test("the month-year name: plain when free, then with its month and year, then numbered, within 60 characters", () => {
  assert.equal(distinctTripEventName("Spring trip", "2031-03-04", ["Autumn"]), "Spring trip");
  assert.equal(distinctTripEventName("Spring trip", "2031-03-04", ["spring  TRIP"]), "Spring trip (Mar 2031)");
  assert.equal(distinctTripEventName("Spring trip", "2031-03-04", ["Spring trip", "Spring trip (Mar 2031)"]), "Spring trip (Mar 2031) 2");
  assert.equal(distinctTripEventName("Spring trip", null, ["Spring trip"]), "Spring trip 2");
  const long = distinctTripEventName("A".repeat(60), "2031-03-04", ["A".repeat(60)]);
  assert.equal(long.length, 60);
  assert.ok(long.endsWith(" (Mar 2031)"));
});

test("a sender sees and changes only what it sent: another app's trip ids, purchases and Undo are not its own", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const call = await bindingFor(db);
  const key = await makeKey(fetchWorker, TIM);
  const started = await call("trips", start);
  assert.equal(started.body.outcome, "started");
  const sent = await call("send", { purchases: [{ ...sharedDinner(), senderTripId: "app-trip-42" }] });
  const entryId = sent.body.results[0].entryId;
  const noteBefore = (await rows(db, "SELECT note FROM transactions WHERE id = ?", entryId))[0].note;

  // The key cannot see, rename, re-date or take back the app's trip.
  const listed = (await trips(fetchWorker, key, { operation: "list" })).payload.trips;
  assert.deepEqual(listed.map((trip) => [trip.name, trip.senderTripId, trip.linkedByAnotherApp]), [["Spring trip", undefined, true]]);
  for (const body of [{ operation: "rename", name: "Mine now" }, { operation: "dates", startDay: dayBack(1) }, { operation: "delete", mode: "takeBack" }, { operation: "status" }]) {
    assert.equal((await trips(fetchWorker, key, { senderTripId: "app-trip-42", ...body })).status, 404, body.operation);
  }
  assert.equal((await trips(fetchWorker, key, { ...start, name: "Other trip", startDay: dayBack(60), endDay: dayBack(58) })).payload.code, "id_taken");
  // Its purchases naming that id are on no trip.
  const mine = await send(fetchWorker, key, [{ clientId: "k-1", day: dayBack(2), shop: "Pier Cafe", total: "8.00", currency: "SGD", paidWith: "UOB One", senderTripId: "app-trip-42" }]);
  assert.equal(mine.payload.results[0].flags[0].code, "trip_not_linked");

  // The same clientId from another sender is refused, never a resend over the app's purchase.
  const clash = await send(fetchWorker, key, [sharedDinner({ items: [], total: "54.20", note: "changed" })]);
  assert.deepEqual([clash.payload.results[0].outcome, clash.payload.results[0].field], ["refused", "clientId"]);
  assert.match(clash.payload.results[0].message, /another app already sent a purchase with the id dinner-1/);
  assert.equal((await rows(db, "SELECT note FROM transactions WHERE id = ?", entryId))[0].note, noteBefore);
  // Nor can it undo it.
  const undone = await undo(fetchWorker, key, { clientIds: ["dinner-1"] });
  assert.deepEqual(undone.payload.results.map((item) => item.undone), [false]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", entryId))[0].n, 1);
  // Status stays readable for the same person.
  assert.equal((await post(fetchWorker, key, "/api/intake/purchases/status", { clientIds: ["dinner-1"] })).payload.purchases[0].state, "saved");

  // Bookings show the whole household's entries: the household's own app only.
  assert.equal((await call("trips", { operation: "bookings", senderTripId: "app-trip-42", search: "anything" })).status, 200);
  // A second key of Tim's (a fresh per-minute limit): still not the app.
  const key2 = await makeKey(fetchWorker, TIM, "Second laptop");
  const keyTrip = await trips(fetchWorker, key2, { operation: "start", senderTripId: "key-trip-1", name: "Key trip", startDay: dayBack(120), endDay: dayBack(118) });
  assert.equal(keyTrip.payload.outcome, "started");
  const bookings = await trips(fetchWorker, key2, { operation: "bookings", senderTripId: "key-trip-1", search: "a" });
  assert.deepEqual([bookings.status, bookings.payload.code], [403, "binding_only"]);
  assert.equal((await trips(fetchWorker, key2, { operation: "addEntries", senderTripId: "key-trip-1", entryIds: [entryId] })).status, 403);
  assert.equal((await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", entryId))[0].trip_event_id, started.body.trip.tripId);
});

test("take back: a settled-up split stays and keeps the trip (no failure); a certified matched entry loses the split that was sent, and keeps a trip it was already on", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, start);
  const sent = await send(fetchWorker, key, [
    { ...sharedDinner(), senderTripId: "app-trip-42" },
    { clientId: "c-2", day: dayBack(3), shop: "Hillside Hotel", total: "200.00", currency: "SGD", paidWith: "UOB One", senderTripId: "app-trip-42" }
  ]);
  const dinner = sent.payload.results[0].entryId;
  const [split] = await rows(db, "SELECT split_batch_id FROM split_expenses WHERE linked_transaction_id = ?", dinner);
  await db.prepare("UPDATE split_batches SET closed_on = ? WHERE id = ?").bind(dayBack(0), split.split_batch_id).run();
  const done = await trips(fetchWorker, key, { operation: "delete", senderTripId: "app-trip-42", mode: "takeBack" });
  assert.equal(done.status, 200, JSON.stringify(done.payload));
  assert.equal(done.payload.outcome, "taken_back_trip_kept");
  assert.deepEqual(done.payload.removed, [{ what: "entry", name: "Hillside Hotel" }]);
  assert.match(done.payload.kept.find((item) => item.what === "purchase").why, /settled up/);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", dinner))[0].n, 1);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_events"))[0].n, 1);

  // A matched entry (a card row already there, already on a trip of the
  // person's) that its statement certified: the split sent goes, the
  // person's own trip tag stays.
  const { db: db2, fetch: fetch2, api: api2 } = await openSeededDatabase(t, template);
  const key2 = await makeKey(fetch2);
  await trips(fetch2, key2, start);
  const row = await api2("/api/entries/create", { accountName: "UOB One", categoryName: "Food & Drinks", date: dayBack(3), description: "LANTERN NOODLE HOUSE", amountMinor: 5420, entryType: "expense", ownershipType: "direct" });
  const matchedId = row.payload.entryId;
  const own = await api2("/api/trip-events/save", { name: "Our dinners" });
  await api2("/api/trip-events/entries/set", { entryIds: [matchedId], tripEventId: own.payload.tripEvent.id });
  const matched = await send(fetch2, key2, [{ ...sharedDinner(), senderTripId: "app-trip-42" }]);
  assert.equal(matched.payload.results[0].outcome, "updated", JSON.stringify(matched.payload.results[0]));
  assert.equal((await rows(db2, "SELECT COUNT(*) AS n FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL", matchedId))[0].n, 1);
  await db2.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE id = ?").bind(matchedId).run();
  const back = await trips(fetch2, key2, { operation: "delete", senderTripId: "app-trip-42", mode: "takeBack" });
  assert.equal(back.status, 200, JSON.stringify(back.payload));
  assert.equal((await rows(db2, "SELECT COUNT(*) AS n FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL", matchedId))[0].n, 0);
  assert.deepEqual(await rows(db2, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", matchedId), [{ trip_event_id: own.payload.tripEvent.id }]);
  assert.equal((await rows(db2, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", matchedId))[0].n, 1);
  void api;
});

test("card numbers are refused however they are spaced, in purchases and in trip names; two barcodes are not a card", async (t) => {
  for (const text of ["4111 1111 1111 1111", "4111\t1111\t1111\t1111", "4111  1111  1111  1111", "order 1 4111111111111111", "4111 1111 1111 1111 12/27", "４１１１ １１１１ １１１１ １１１１", "4111-1111-1111-1111"]) {
    assert.equal(containsCardNumber(text), true, JSON.stringify(text));
  }
  for (const text of ["JAN 4901234567894 4901234567894", "Receipt 0042 table 12", "Tel 6123 4567", "4901234567894"]) {
    assert.equal(containsCardNumber(text), false, text);
  }
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const reply = await send(fetchWorker, key, [{ clientId: "nbsp-1", day: dayBack(1), shop: "Tea Stall", total: "3.20", currency: "SGD", note: "card 4111 1111 1111 1111" }]);
  assert.deepEqual([reply.payload.results[0].outcome, reply.payload.results[0].field], ["refused", "note"]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM assistant_intake_purchases"))[0].n, 0);
  const named = await trips(fetchWorker, key, { ...start, name: "Trip 4111 1111 1111 1111" });
  assert.deepEqual([named.status, named.payload.code], [400, "card_number"]);
  const created = await send(fetchWorker, key, [sharedDinner()], undefined, { createTrip: { name: "Trip 4111 1111 1111 1111", startDay: dayBack(6), endDay: dayBack(1) } });
  assert.equal(created.status, 400);
  await trips(fetchWorker, key, start);
  assert.equal((await trips(fetchWorker, key, { operation: "rename", senderTripId: "app-trip-42", name: "4111 1111 1111 1111" })).status, 400);
  assert.deepEqual(await rows(db, "SELECT name FROM trip_events"), [{ name: "Spring trip" }]);
});

test("yen with cents is a misread and refused; a card that is the other person's makes them the payer, and the reply says so", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const yen = await send(fetchWorker, key, [{ clientId: "yen-1", day: dayBack(1), shop: "Hoshi Mart", total: "1280.50", currency: "JPY", paidWith: "unknown" }]);
  assert.deepEqual([yen.payload.results[0].outcome, yen.payload.results[0].field], ["refused", "total"]);

  const [card] = await rows(db, "SELECT id, account_name FROM accounts WHERE household_id = 'household-1' AND owner_person_id = ? AND COALESCE(is_joint, 0) = 0 AND is_active = 1 AND account_kind = 'credit_card' LIMIT 1", JOYCE);
  assert.ok(card, "Joyce has a card of her own");
  await db.prepare("UPDATE accounts SET last4 = '7777' WHERE id = ?").bind(card.id).run();
  const reply = await send(fetchWorker, key, [{ clientId: "held-1", day: dayBack(2), shop: "Kiosk Ferry Snacks", total: "12.40", currency: "SGD", paidBy: "Tim", paidWith: "Visa ending 7777", split: [{ person: "Joyce", share: "half" }] }]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "added_to_splits", JSON.stringify(result));
  assert.deepEqual(result.flags.map((flag) => flag.code), ["payer_from_card", "category_other"]);
  assert.match(result.flags[0].message, /is Joyce's card, so the payment counts as Joyce's/);
  assert.deepEqual(result.payer, { person: "Joyce", from: "card" });
  const [split] = await rows(db, "SELECT payer_person_id FROM split_expenses WHERE id = ?", result.splitExpenseId);
  assert.equal(split.payer_person_id, JOYCE);
});

test("a trip made with createTrip stays when its purchases need a look, so their lines show on it; a matched purchase is written once", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const reply = await send(fetchWorker, key, [{ clientId: "u-1", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", unsure: ["total"] }], undefined, { createTrip: { name: "Coast trip", startDay: dayBack(3), endDay: dayBack(1) } });
  assert.deepEqual([reply.payload.results[0].outcome, reply.payload.createTrip.outcome], ["needs_a_look", "created"]);
  const [trip] = await rows(db, "SELECT id FROM trip_events WHERE name = 'Coast trip'");
  assert.ok(trip, "the trip stays");
  const page = await api(`/api/trip-page?trip=${encodeURIComponent(trip.id)}`);
  assert.equal(page.status, 200);
  assert.ok(JSON.stringify(page.payload).includes("Pier Cafe"), "the Needs a look line is on the trip page");

  // A matched entry's answer lands in its own batch: no second write.
  await api("/api/entries/create", { accountName: "UOB One", categoryName: "Other", date: dayBack(4), description: "PAPER CRANE STATIONERS", amountMinor: 1845, entryType: "expense", ownershipType: "direct" });
  const failing = failingStatement(db, /UPDATE assistant_intake_purchases SET result_json/);
  const { default: worker } = await import("../src/index.ts");
  const response = await worker.fetch(new Request("http://127.0.0.1/api/intake/purchases", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-monies-nonce": crypto.randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    body: JSON.stringify({ purchases: [{ clientId: "pen-1", day: dayBack(4), shop: "Paper Crane Stationers", total: "18.45", currency: "SGD", paidWith: "UOB One", category: "shopping" }] })
  }), { DB: failing.db, ...template.config.vars });
  const payload = await response.json();
  assert.equal(payload.results[0].outcome, "updated", JSON.stringify(payload.results[0]));
  assert.equal(failing.state.fired, false);
  const [record] = await rows(db, "SELECT result_json FROM assistant_intake_purchases WHERE client_id = 'pen-1'");
  assert.match(JSON.parse(record.result_json).message, /was already in Entries/);
});

test("trip starts are capped a day per sender", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const [keyRow] = await rows(db, "SELECT id FROM assistant_keys");
  for (let index = 0; index < 10; index += 1) {
    await db.prepare("INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail) VALUES (?, 'household-1', 'assistant_intake', ?, 'assistant_intake_trip_linked', ?)")
      .bind(`audit-cap-${index}`, `t-${index}`, JSON.stringify({ keyId: keyRow.id })).run();
  }
  const capped = await trips(fetchWorker, key, start);
  assert.deepEqual([capped.status, capped.payload.code], [429, "daily"]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM trip_events"))[0].n, 0);
});

test("a pairing table made before contract 4 gets its new columns on the first trip operation, and its links keep working", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await db.prepare("DROP TABLE IF EXISTS intake_trip_links").run();
  await db.prepare("CREATE TABLE intake_trip_links (household_id TEXT NOT NULL, sender_trip_id TEXT NOT NULL, trip_event_id TEXT NOT NULL, split_group_id TEXT, group_made INTEGER NOT NULL DEFAULT 0, written_name TEXT NOT NULL, key_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (household_id, sender_trip_id))").run();
  const [keyRow] = await rows(db, "SELECT id FROM assistant_keys");
  await db.prepare("INSERT INTO trip_events (id, household_id, name, icon_key, start_date, end_date) VALUES ('trip-old', 'household-1', 'Old trip', 'plane', ?, ?)").bind(dayBack(6), dayBack(4)).run();
  await db.prepare("INSERT INTO intake_trip_links (household_id, sender_trip_id, trip_event_id, written_name, key_id) VALUES ('household-1', 'old-1', 'trip-old', 'Old trip', ?)").bind(keyRow.id).run();
  // Days were never written for it: the sender's days apply.
  const moved = await trips(fetchWorker, key, { operation: "dates", senderTripId: "old-1", endDay: dayBack(3) });
  assert.equal(moved.status, 200, JSON.stringify(moved.payload));
  assert.deepEqual(await rows(db, "SELECT written_start_day, written_end_day, written_group_name FROM intake_trip_links"), [{ written_start_day: dayBack(6), written_end_day: dayBack(3), written_group_name: null }]);
  // The purchase path reads the old link as before.
  const sent = await send(fetchWorker, key, [{ clientId: "o-1", day: dayBack(5), shop: "Pier Cafe", total: "8.00", currency: "SGD", paidWith: "UOB One", senderTripId: "old-1" }]);
  assert.deepEqual(await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", sent.payload.results[0].entryId), [{ trip_event_id: "trip-old" }]);
});

test("the trip page names a purchase another app sent by its shop, not by the lines sent in its note; a cash Splits expense is not promised a statement", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const started = await trips(fetchWorker, key, start);
  const sent = await send(fetchWorker, key, [
    { ...sharedDinner({ paidWith: "unknown" }), senderTripId: "app-trip-42" },
    { clientId: "cash-1", day: dayBack(2), shop: "Kiosk Ferry Snacks", total: "12.40", currency: "SGD", paidBy: "Joyce", paidWith: "cash", split: [{ person: "Joyce", share: "half" }] }
  ]);
  const [dinner, kiosk] = sent.payload.results;
  assert.match((await rows(db, "SELECT note FROM transactions WHERE id = ?", dinner.entryId))[0].note, /^Wallet not certain/);
  const page = await api(`/api/trip-page?trip=${encodeURIComponent(started.payload.trip.tripId)}`);
  const text = JSON.stringify(page.payload);
  assert.ok(text.includes('"name":"Lantern Noodle House"'), text.slice(0, 600));
  assert.ok(!text.includes('"name":"Wallet not certain'), "never named by the wallet line");
  assert.equal(kiosk.outcome, "added_to_splits", JSON.stringify(kiosk));
  assert.match(kiosk.message, /It was paid in cash, so no statement will bring it\.$/);
});
