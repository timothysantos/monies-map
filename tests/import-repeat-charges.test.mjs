// Genuine repeat charges (the owner's Dec 2026 audit): a card export listed
// three separate S$6.35 Pelago charges on one day, each with its own bank
// reference. The ledger already held the first from an earlier export, and
// the second export's three identical rows were all skipped as duplicates of
// that one entry, losing two real charges. Each ledger entry can absorb at
// most one file row.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD = "Citi Rewards";
const pelago = () => ({ date: "2026-12-06", description: "PELAGO SINGAPORE", expense: "6.35", income: "", account: CARD, category: "Travel", type: "expense" });

async function preview(api, label, fileRows) {
  const response = await api("/api/imports/preview", {
    sourceLabel: label,
    sourceType: "csv",
    parserKey: "citibank_activity_csv",
    rows: fileRows,
    ownershipType: "direct",
    ownerName: "Tim",
    statementCheckpoints: []
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  return response.payload.preview.previewRows;
}

async function importRows(api, label, fileRows) {
  const previewRows = await preview(api, label, fileRows);
  const commit = await api("/api/imports/commit", {
    sourceLabel: label,
    sourceType: "csv",
    parserKey: "citibank_activity_csv",
    rows: previewRows.filter((row) => row.commitStatus !== "skipped" && row.commitStatus !== "needs_review")
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
}

const pelagoCount = async (db) => (await rows(db, `
  SELECT COUNT(*) AS count FROM transactions t JOIN accounts a ON a.id = t.account_id
  WHERE a.account_name = ? AND t.amount_minor = 635 AND t.transaction_date = '2026-12-06'
`, CARD))[0].count;

test("three identical charges in a later export keep the two the ledger does not have yet", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await importRows(api, "Citi activity to 6 Dec", [pelago()]);
  assert.equal(await pelagoCount(db), 1);

  const previewRows = await preview(api, "Citi activity to 8 Dec", [pelago(), pelago(), pelago()]);
  assert.deepEqual(previewRows.map((row) => row.commitStatus).sort(), ["included", "included", "skipped"]);
  // The skipped one is the duplicate of the entry already there, and no two
  // file rows claim the same entry.
  const claimed = previewRows.map((row) => row.reconciliationMatch?.existingTransactionId).filter(Boolean);
  assert.equal(claimed.length, new Set(claimed).size);

  await importRows(api, "Citi activity to 8 Dec", [pelago(), pelago(), pelago()]);
  assert.equal(await pelagoCount(db), 3);
});

test("negative: the same export imported again adds nothing, however many repeats it has", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await importRows(api, "Citi activity to 8 Dec", [pelago(), pelago(), pelago()]);
  assert.equal(await pelagoCount(db), 3);
  const again = await preview(api, "Citi activity to 8 Dec (again)", [pelago(), pelago(), pelago()]);
  assert.deepEqual(again.map((row) => row.commitStatus), ["skipped", "skipped", "skipped"]);
  // A fourth charge on a later export is still new.
  const later = await preview(api, "Citi activity to 9 Dec", [pelago(), pelago(), pelago(), pelago()]);
  assert.deepEqual(later.map((row) => row.commitStatus).sort(), ["included", "skipped", "skipped", "skipped"]);
});
