// A trip made from the app's own New sheet with "Its own Splits group": the
// trip and a Splits group of the same name are made together through the
// existing save command (saveTripEvent's newSplitGroup, also used by the
// assistant intake), and the Trips & events list names the group a trip
// follows. Real Worker on a local D1 seeded with the demo household.
import assert from "node:assert/strict";
import test from "node:test";

import { createEntry, createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { ownGroupChoice, shouldMakeOwnGroup } from "../src/client/trip-event-own-group.js";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const groupsNamed = (db, name) => rows(db, "SELECT id, group_name, currency, expense_source FROM split_groups WHERE household_id = 'household-1' AND group_name = ?", name);
const tripsNamed = (db, name) => rows(db, "SELECT id, split_group_id FROM trip_events WHERE name = ?", name);

test("a new trip with its own group makes both together, the trip following the group of its name", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const saved = await api("/api/trip-events/save", { name: "Japan trip", startDate: "2026-05-10", endDate: "2026-05-17", currency: "JPY", ownSplitsGroup: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  const [group] = await groupsNamed(db, "Japan trip");
  assert.ok(group, "the group was made");
  assert.equal(group.currency, "SGD");
  assert.equal(group.expense_source, "mixed");
  const [trip] = await tripsNamed(db, "Japan trip");
  assert.equal(trip.split_group_id, group.id);
  assert.equal(saved.payload.tripEvent.splitGroupId, group.id);
  const [audit] = await rows(db, "SELECT detail FROM audit_events WHERE entity_id = ? AND action = 'trip_event_created'", trip.id);
  assert.equal(JSON.parse(audit.detail).newSplitGroupId, group.id);
});

test("without the choice no group is made, and a chosen existing group is still linked", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const before = (await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count;
  assert.equal((await api("/api/trip-events/save", { name: "Day out" })).status, 200);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count, before);
  const [existing] = await rows(db, "SELECT id FROM split_groups WHERE household_id = 'household-1' LIMIT 1");
  const linked = await api("/api/trip-events/save", { name: "Linked trip", splitGroupId: existing.id });
  assert.equal(linked.payload.tripEvent.splitGroupId, existing.id);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count, before);
});

test("refused, and nothing made: an existing group chosen as well, a group already called that, a bad name, a false value", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const [existing] = await rows(db, "SELECT id, group_name FROM split_groups WHERE household_id = 'household-1' LIMIT 1");
  const groups = (await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count;
  const trips = (await rows(db, "SELECT COUNT(*) AS count FROM trip_events"))[0].count;

  const both = await api("/api/trip-events/save", { name: "Both trip", splitGroupId: existing.id, ownSplitsGroup: true });
  assert.equal(both.status, 400);
  assert.match(both.payload.error, /one or the other/i);

  // A group already called that: no dead end, the answer names the group
  // so the sheet can switch to it (nothing made yet).
  const clash = await api("/api/trip-events/save", { name: existing.group_name.toUpperCase(), ownSplitsGroup: true });
  assert.equal(clash.status, 409);
  assert.deepEqual([clash.payload.code, clash.payload.group], ["group_exists", { id: existing.id, name: existing.group_name }]);
  assert.equal(clash.payload.error, `There is already a Splits group called ${existing.group_name}, so this trip will use it.`);

  const noName = await api("/api/trip-events/save", { name: "  ", ownSplitsGroup: true });
  assert.equal(noName.status, 400);

  const notBoolean = await api("/api/trip-events/save", { name: "Odd trip", ownSplitsGroup: "yes" });
  assert.equal(notBoolean.status, 400);

  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count, groups);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM trip_events"))[0].count, trips);
});

test("a separate group when one of the name is there: the trip keeps its name, its group gets the month and year", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const [existing] = await rows(db, "SELECT id, group_name FROM split_groups WHERE household_id = 'household-1' LIMIT 1");
  const trips = (await rows(db, "SELECT COUNT(*) AS count FROM trip_events"))[0].count;
  const saved = await api("/api/trip-events/save", { name: existing.group_name, startDate: "2026-05-10", endDate: "2026-05-12", ownSplitsGroup: "separate" });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  const [group] = await rows(db, "SELECT id, group_name FROM split_groups WHERE id = ?", saved.payload.tripEvent.splitGroupId);
  assert.equal(group.group_name, `${existing.group_name} (May 2026)`);
  assert.notEqual(group.id, existing.id);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM trip_events"))[0].count, trips + 1);
  // Picked rows made into a new trip take the same choice.
  const entryId = await createEntry(api, { date: "2026-05-12", description: "Ramen lunch", categoryName: "Food & Drinks", amountMinor: 1_800 });
  const set = await api("/api/trip-events/entries/set", { changes: [{ entryId, tripEventId: "new" }], newTripEvent: { name: "Kyoto trip", startDate: "2026-05-11" }, ownSplitsGroup: "separate" });
  assert.equal(set.status, 200, JSON.stringify(set.payload));
  assert.deepEqual((await groupsNamed(db, "Kyoto trip")).length, 1);
});

test("the sheet's choice: a group of the typed name is used and said; a separate one gets the month and year; off when changing a trip", () => {
  const groups = [{ id: "g-1", name: "Bali trip" }, { id: "g-2", name: "Bali trip (May 2026)" }];
  const form = { name: " bali  TRIP", startDate: "2026-05-10", ownGroup: true, separateGroup: false };
  assert.deepEqual(ownGroupChoice({ editing: false, form, splitGroups: groups }), { clashGroup: groups[0], separateName: "" });
  assert.deepEqual(ownGroupChoice({ editing: false, form: { ...form, separateGroup: true }, splitGroups: groups }), { clashGroup: null, separateName: "bali TRIP (May 2026) 2" });
  assert.deepEqual(ownGroupChoice({ editing: false, form: { ...form, name: "Bali" }, splitGroups: groups }), { clashGroup: null, separateName: "" });
  assert.deepEqual(ownGroupChoice({ editing: false, form: { ...form, ownGroup: false }, splitGroups: groups }), { clashGroup: null, separateName: "" });
  assert.deepEqual(ownGroupChoice({ editing: true, form, splitGroups: groups }), { clashGroup: null, separateName: "" });
});

test("changing an existing trip never makes a group", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const made = await api("/api/trip-events/save", { name: "Old trip" });
  const groups = (await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count;
  const changed = await api("/api/trip-events/save", { tripEventId: made.payload.tripEvent.id, name: "Old trip renamed", ownSplitsGroup: true });
  assert.equal(changed.status, 200);
  assert.equal(changed.payload.tripEvent.splitGroupId, undefined);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM split_groups"))[0].count, groups);
});

test("picked entries made into a new trip with its own group: trip, group and links together", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const entryId = await createEntry(api, { date: "2026-05-12", description: "Ramen lunch", categoryName: "Food & Drinks", amountMinor: 1_800 });
  const result = await api("/api/trip-events/entries/set", {
    changes: [{ entryId, tripEventId: "new" }],
    newTripEvent: { name: "Kyoto trip" },
    ownSplitsGroup: true
  });
  assert.equal(result.status, 200, JSON.stringify(result.payload));
  const [group] = await groupsNamed(db, "Kyoto trip");
  const [trip] = await tripsNamed(db, "Kyoto trip");
  assert.ok(group && trip);
  assert.equal(trip.split_group_id, group.id);
  const [link] = await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", entryId);
  assert.equal(link.trip_event_id, trip.id);
});

test("picked entries with a name clash make nothing at all", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const [existing] = await rows(db, "SELECT group_name FROM split_groups WHERE household_id = 'household-1' LIMIT 1");
  const entryId = await createEntry(api, { date: "2026-05-12", description: "Ramen lunch", categoryName: "Food & Drinks", amountMinor: 1_800 });
  const trips = (await rows(db, "SELECT COUNT(*) AS count FROM trip_events"))[0].count;
  const result = await api("/api/trip-events/entries/set", { changes: [{ entryId, tripEventId: "new" }], newTripEvent: { name: existing.group_name }, ownSplitsGroup: true });
  assert.deepEqual([result.status, result.payload.code], [409, "group_exists"]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM trip_events"))[0].count, trips);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM trip_event_entries WHERE transaction_id = ?", entryId))[0].count, 0);
});

test("the list read names each trip's group and the sheet's read says how many people the household has", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await api("/api/trip-events/save", { name: "Japan trip", ownSplitsGroup: true });
  await api("/api/trip-events/save", { name: "Day out" });
  const page = await api("/api/entries-page?view=household&month=2026-05&trip=all");
  assert.equal(page.status, 200);
  const trips = page.payload.tripView.tripEvents;
  assert.equal(trips.find((trip) => trip.name === "Japan trip").splitGroupName, "Japan trip");
  assert.equal(trips.find((trip) => trip.name === "Day out").splitGroupName, undefined);
  const sheet = await api("/api/trip-events?with=split-groups");
  assert.equal(sheet.payload.people, 2);
});

test("the sheet's default: on for a new trip in a two-person household with no group chosen, off otherwise", () => {
  assert.equal(shouldMakeOwnGroup({ editing: false, people: 2, startGroupId: "" }), true);
  assert.equal(shouldMakeOwnGroup({ editing: false, people: 1, startGroupId: "" }), false);
  assert.equal(shouldMakeOwnGroup({ editing: false, people: 0, startGroupId: "" }), false);
  assert.equal(shouldMakeOwnGroup({ editing: true, people: 2, startGroupId: "" }), false);
  assert.equal(shouldMakeOwnGroup({ editing: false, people: 2, startGroupId: "split-group-x" }), false);
});
