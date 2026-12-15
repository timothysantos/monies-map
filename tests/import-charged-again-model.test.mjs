// What the commit bar and the done card say will be removed: an activity
// file counts the dropped entries, the wrong-card copies and the entries
// replaced with the bank's charge; a statement counts only the replaced
// entries (its superseded rows are counted from its own check).
import assert from "node:assert/strict";
import test from "node:test";

import { countEntriesRemovedOnCommit, selectChargedAgainReplacements } from "../src/client/import-charged-again-model.js";

const preview = {
  chargedAgainEntries: [
    { transactionId: "txn-tap", defaultChoice: "keep_both", row: { rowId: "preview-2" } },
    { transactionId: "txn-ask", defaultChoice: "keep_both", row: { rowId: "preview-4" } }
  ]
};

test("only the entries the person chose to replace are sent and counted", () => {
  const replacements = selectChargedAgainReplacements(preview, { "txn-tap": "use_bank", "txn-ask": "keep_both" });
  assert.deepEqual(replacements, [{ transactionId: "txn-tap", rowId: "preview-2" }]);
  assert.deepEqual(selectChargedAgainReplacements(preview, {}), []);
});

test("a statement counts its replaced entries and nothing else", () => {
  const replacements = [{ transactionId: "txn-tap", rowId: "preview-2" }];
  assert.equal(countEntriesRemovedOnCommit({ isStatement: true, noLongerListedCount: 3, wrongCardCount: 2, chargedAgainReplacements: replacements }), 1);
  assert.equal(countEntriesRemovedOnCommit({ isStatement: true, noLongerListedCount: 3, wrongCardCount: 2, chargedAgainReplacements: [] }), 0);
});

test("an activity file counts dropped entries, wrong-card copies and replaced entries", () => {
  assert.equal(countEntriesRemovedOnCommit({ isStatement: false, noLongerListedCount: 3, wrongCardCount: 2, chargedAgainReplacements: [{ transactionId: "txn-tap", rowId: "preview-2" }] }), 6);
});
