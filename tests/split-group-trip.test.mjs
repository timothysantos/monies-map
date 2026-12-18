// Splits links back to the trip its group belongs to (the trip page already
// links to its group): the trip is found from the household's trip list.
import assert from "node:assert/strict";
import test from "node:test";

import { findGroupTrip } from "../src/client/use-split-group-trip.js";

const trips = [
  { id: "trip-bali", name: "Bali", iconKey: "plane", splitGroupId: "split-group-bali" },
  { id: "trip-party", name: "Party", iconKey: "cake" },
  { id: "trip-old", name: "Old trip", iconKey: "star", splitGroupId: "split-group-old", putAway: true }
];

test("a group a trip names links to that trip", () => {
  assert.deepEqual(findGroupTrip(trips, "split-group-bali"), { id: "trip-bali", name: "Bali", iconKey: "plane" });
  assert.deepEqual(findGroupTrip(trips, "split-group-old"), { id: "trip-old", name: "Old trip", iconKey: "star" });
});

test("a group no trip names, and no group, have no link", () => {
  assert.equal(findGroupTrip(trips, "split-group-other"), null);
  assert.equal(findGroupTrip(trips, ""), null);
  assert.equal(findGroupTrip([], "split-group-bali"), null);
});
