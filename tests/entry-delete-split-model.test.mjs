// What the Entries delete dialog says about an entry's split (owner,
// 2026-12-02): the group and share, and which choices it offers.
import assert from "node:assert/strict";
import test from "node:test";

import { describeEntryDeleteSplit, linkedSplitLabel } from "../src/client/entry-delete-split-model.js";

test("an open split asks to remove it from Splits too, naming the group and an even share in plain words", () => {
  assert.deepEqual(describeEntryDeleteSplit({ groupName: "Okaeri", payerShareBasisPoints: 5000, settled: false }), {
    settled: false,
    note: "This entry is also in Splits (Okaeri, half each). Remove it from Splits too?",
    primaryLabel: "Remove from both",
    secondaryLabel: "Keep it in Splits"
  });
});

test("an uneven share reads payer first, like the rest of the app", () => {
  assert.equal(linkedSplitLabel({ groupName: "Okaeri", payerShareBasisPoints: 7000 }), "Okaeri, 70/30");
  assert.equal(linkedSplitLabel({ groupName: "Okaeri", payerShareBasisPoints: 3333 }), "Okaeri, 33/67");
});

test("no group, or an unknown share, leaves that part out", () => {
  assert.equal(linkedSplitLabel({ groupName: null, payerShareBasisPoints: 5000 }), "half each");
  assert.equal(linkedSplitLabel({ groupName: "Non-group expenses", payerShareBasisPoints: 6000 }), "60/40");
  assert.equal(linkedSplitLabel({ groupName: "Okaeri", payerShareBasisPoints: null }), "Okaeri");
  assert.equal(
    describeEntryDeleteSplit({ groupName: null, payerShareBasisPoints: null, settled: false }).note,
    "This entry is also in Splits. Remove it from Splits too?"
  );
});

test("a settled split offers only to keep it, and says why", () => {
  assert.deepEqual(describeEntryDeleteSplit({ groupName: "Okaeri", payerShareBasisPoints: 5000, settled: true }), {
    settled: true,
    note: "This entry is also in Splits (Okaeri, half each), and that split is already settled. Deleting the entry keeps the split in Splits, so the settled balance does not change.",
    primaryLabel: "Keep it in Splits",
    secondaryLabel: null
  });
});

test("an entry in no split gets no split question", () => {
  assert.equal(describeEntryDeleteSplit(null), null);
  assert.equal(describeEntryDeleteSplit(undefined), null);
});
