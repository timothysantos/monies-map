import assert from "node:assert/strict";
import test from "node:test";

import { splitLinkOf, withoutSplitLink } from "../src/client/entry-state.js";

// Undo of Remove from Splits in the new look puts back the split fields the
// entry had (entries-panel.jsx), so the open editor shows the same split.

const linked = {
  id: "txn-1",
  description: "FairPrice",
  amountMinor: 3000,
  totalAmountMinor: 6000,
  linkedSplitExpenseId: "split-expense-1",
  linkedSplitGroupName: "Non-group expenses",
  linkedSplitShares: [{ personId: "person-tim", basisPoints: 5000 }],
  viewerSplitRatioBasisPoints: 5000
};

test("the link taken off and put back gives the entry as it was", () => {
  const link = splitLinkOf(linked);
  const removed = withoutSplitLink(linked);
  assert.equal(removed.linkedSplitExpenseId, undefined);
  assert.equal(removed.amountMinor, 6000, "off Splits it counts in full");
  assert.deepEqual({ ...removed, ...link }, linked);
});

test("an entry that is not on Splits has no link to keep", () => {
  assert.equal(splitLinkOf({ id: "txn-2", amountMinor: 100 }), null);
  assert.equal(splitLinkOf(null), null);
});
