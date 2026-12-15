// A statement that replaces a card-export entry keeps what the person added
// to it (the owner's Dec 2026 audit). Citi foreign-currency charges are
// listed by the activity export at an interim amount and by the statement
// at the final one; the export's entry no longer matches any statement row
// by amount, so the statement supersedes (deletes) it and adds its own row.
// Before this fix the entry's split was left unlinked and its category and
// note were lost. When exactly one new statement row is the same purchase
// (same card and direction, a few days apart, the same shop, an amount
// within a tenth), the split moves to that row and follows its amount, and
// the row keeps the entry's category and note.
import assert from "node:assert/strict";
import test from "node:test";

import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD = "Replace Card";

async function createCard(api) {
  const created = await api("/api/accounts/create", {
    name: CARD, institution: "Synthetic Test Bank", kind: "credit_card", openingBalanceMinor: 0, currency: "SGD", ownerPersonId: "", isJoint: false
  });
  assert.equal(created.status, 200, JSON.stringify(created.payload));
  return created.payload.accountId;
}

// The export's interim row, committed, with a note, a category and a split.
async function exportEntryInSplits(api, db, accountId) {
  const fileRows = [{ date: "2026-05-20", description: "EXIMBAY.COM SEOUL KR", expense: "11.34", income: "", accountId, account: CARD, category: "Other", type: "expense" }];
  const preview = await api("/api/imports/preview", {
    sourceLabel: "Replace Card activity", sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: fileRows, defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: []
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const commit = await api("/api/imports/commit", {
    sourceLabel: "Replace Card activity", sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: preview.payload.preview.previewRows.filter((row) => row.commitStatus === "included")
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const [entry] = await rows(db, "SELECT id FROM transactions WHERE account_id = ? AND amount_minor = 1134", accountId);
  const [travel] = await rows(db, "SELECT id FROM categories WHERE name = 'Travel'");
  await db.prepare("UPDATE transactions SET note = 'Nagoya museum tickets', category_id = ? WHERE id = ?").bind(travel.id, entry.id).run();
  const split = await api("/api/splits/expenses/from-entry", { entryId: entry.id, splitGroupId: null });
  assert.equal(split.status, 200, JSON.stringify(split.payload));
  return { entryId: entry.id, splitExpenseId: split.payload.splitExpenseId, travelId: travel.id };
}

async function previewStatement(api, accountId, statementRow) {
  const statementCheckpoints = [{
    accountId, accountName: CARD, detectedAccountName: CARD, checkpointMonth: "2026-06",
    statementStartDate: "2026-05-13", statementEndDate: "2026-06-12", statementBalanceMinor: 1161
  }];
  const preview = await api("/api/imports/preview", {
    sourceLabel: "Replace Card June statement", sourceType: "pdf", parserKey: "citibank_credit_card_pdf",
    rows: [{ ...statementRow, accountId, account: CARD, category: "Other", income: "", type: "expense" }],
    defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  return { preview: preview.payload.preview, statementCheckpoints };
}

function commitStatement(api, { preview, statementCheckpoints }, options) {
  return api("/api/imports/commit", {
    sourceLabel: "Replace Card June statement", sourceType: "pdf", parserKey: "citibank_credit_card_pdf",
    rows: preview.previewRows.filter((row) => row.commitStatus === "included"),
    statementCheckpoints,
    statementControlRows: preview.previewRows,
    statementReconciliations: preview.statementReconciliations
  }, options);
}

const supersededIds = (preview) => preview.statementReconciliations.flatMap((item) => item.supersededLedgerRows ?? []).map((row) => row.transactionId);

test("the statement's final row takes over the export entry's split, category and note", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId, travelId } = await exportEntryInSplits(api, db, accountId);
  const statement = await previewStatement(api, accountId, { date: "2026-05-21", description: "EXIMBAY.COM SEOUL KR KRW 14,500.00", expense: "11.61" });
  assert.deepEqual(supersededIds(statement.preview), [entryId]);

  const commit = await commitStatement(api, statement);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const [final] = await rows(db, "SELECT id, note, category_id FROM transactions WHERE account_id = ? AND amount_minor = 1161", accountId);
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  assert.deepEqual([final.note, final.category_id], ["Nagoya museum tickets", travelId]);
  const [split] = await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.deepEqual(split, { linked_transaction_id: final.id, total_amount_minor: 1161 });
});

test("negative: a statement row for another shop never takes the split; it is left for the person, as before", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await exportEntryInSplits(api, db, accountId);
  const statement = await previewStatement(api, accountId, { date: "2026-05-21", description: "GRAB RIDES SINGAPORE", expense: "11.61" });
  assert.deepEqual(supersededIds(statement.preview), [entryId]);

  const commit = await commitStatement(api, statement);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const [split] = await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.equal(split.linked_transaction_id, null);
  const [grab] = await rows(db, "SELECT note FROM transactions WHERE account_id = ? AND amount_minor = 1161", accountId);
  assert.equal(grab.note, null);
});

test("a commit whose split move fails writes nothing: the export entry keeps its split", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await exportEntryInSplits(api, db, accountId);
  const statement = await previewStatement(api, accountId, { date: "2026-05-21", description: "EXIMBAY.COM SEOUL KR KRW 14,500.00", expense: "11.61" });
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /UPDATE split_expenses SET linked_transaction_id = \? WHERE/);

  const commit = await commitStatement(api, statement, { database: faulty.db });
  assert.equal(faulty.state.fired, true);
  assert.equal(commit.status, 400);
  assertSameDatabase(await dumpDatabase(db), before);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId }]);
});

test("rolling back the statement gives the export entry its split back, on its own amount", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await exportEntryInSplits(api, db, accountId);
  const statement = await previewStatement(api, accountId, { date: "2026-05-21", description: "EXIMBAY.COM SEOUL KR KRW 14,500.00", expense: "11.61" });
  const commit = await commitStatement(api, statement);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));

  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
  assert.deepEqual(await rows(db, "SELECT id, note FROM transactions WHERE id = ?", entryId), [{ id: entryId, note: "Nagoya museum tickets" }]);
  const [split] = await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.deepEqual(split, { linked_transaction_id: entryId, total_amount_minor: 1134 });
});

// ------------------------------------- a later export no longer lists it

// An earlier export's pending charge, in Splits with a note; the later
// export covers its day but lists the charge posted again at another amount.
async function pendingChargeInSplits(api, db, accountId) {
  const fileRows = [
    { date: "2026-12-05", description: "KOPI CORNER", expense: "4.20", income: "", accountId, account: CARD, category: "Food & Drinks", type: "expense" },
    { date: "2026-12-06", description: "CLINIC BABY CARE", expense: "140.00", income: "", accountId, account: CARD, category: "Other", type: "expense" }
  ];
  await importExport(api, "Replace Card activity to 6 Dec", fileRows);
  const [entry] = await rows(db, "SELECT id FROM transactions WHERE account_id = ? AND amount_minor = 14000", accountId);
  await db.prepare("UPDATE transactions SET note = 'River check-up' WHERE id = ?").bind(entry.id).run();
  const split = await api("/api/splits/expenses/from-entry", { entryId: entry.id, splitGroupId: null });
  assert.equal(split.status, 200, JSON.stringify(split.payload));
  return { entryId: entry.id, splitExpenseId: split.payload.splitExpenseId };
}

async function importExport(api, label, fileRows) {
  const preview = await api("/api/imports/preview", {
    sourceLabel: label, sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: fileRows, defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: []
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const commit = await api("/api/imports/commit", {
    sourceLabel: label, sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: preview.payload.preview.previewRows.filter((row) => row.commitStatus === "included"),
    noLongerListedEntries: preview.payload.preview.noLongerListedEntries ?? []
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  return preview.payload.preview;
}

const laterExport = (accountId, clinicRow) => [
  { date: "2026-12-05", description: "KOPI CORNER", expense: "4.20", income: "", accountId, account: CARD, category: "Food & Drinks", type: "expense" },
  { ...clinicRow, income: "", accountId, account: CARD, category: "Other", type: "expense" },
  { date: "2026-12-09", description: "TOAST HOUSE", expense: "6.80", income: "", accountId, account: CARD, category: "Food & Drinks", type: "expense" }
];

test("a charge a later export posts again at another amount takes over the dropped entry's split and note", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await pendingChargeInSplits(api, db, accountId);
  const preview = await importExport(api, "Replace Card activity to 9 Dec", laterExport(accountId, { date: "2026-12-07", description: "CLINIC BABY CARE", expense: "143.90" }));
  assert.deepEqual(preview.noLongerListedEntries.map((entry) => entry.transactionId), [entryId]);

  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  const [posted] = await rows(db, "SELECT id, note FROM transactions WHERE account_id = ? AND amount_minor = 14390", accountId);
  assert.equal(posted.note, "River check-up");
  const [split] = await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.deepEqual(split, { linked_transaction_id: posted.id, total_amount_minor: 14390 });
});

test("negative: a dropped charge with no clear replacement leaves its split for the person", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await pendingChargeInSplits(api, db, accountId);
  // A different shop at a similar amount is not the same charge.
  const preview = await importExport(api, "Replace Card activity to 9 Dec", laterExport(accountId, { date: "2026-12-07", description: "TOY STORE ORCHARD", expense: "143.90" }));
  assert.deepEqual(preview.noLongerListedEntries.map((entry) => [entry.transactionId, entry.replacedByRowId]), [[entryId, undefined]]);
  const [split] = await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.equal(split.linked_transaction_id, null);
});
