// Charged again at a different amount (DOMAIN.md "Charged Again"), through
// the real Worker routes. A shop cancels an Apple Pay charge and charges
// again at another amount: the bank's file does not list the tap and lists
// one new row at the shop, a day later, at the other amount. Before, the
// import added that row beside the tap and the purchase was counted twice,
// silently. The preview now names the pair, for activity exports and
// statements; "Use the bank's charge" replaces the tap at commit and moves
// its category, note and split (following the new amount) to the row;
// "Keep both", the default, leaves the tap and adds the row. Rolling the
// import back gives the tap and its split back.
import assert from "node:assert/strict";
import test from "node:test";

import { createEntry, createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD = "Recharge Card";

async function createCard(api) {
  const created = await api("/api/accounts/create", {
    name: CARD, institution: "Synthetic Test Bank", kind: "credit_card", openingBalanceMinor: 0, currency: "SGD", ownerPersonId: "", isJoint: false
  });
  assert.equal(created.status, 200, JSON.stringify(created.payload));
  return created.payload.accountId;
}

// The person's Apple Pay tap, with a note, split evenly with Joyce.
async function applePayTap(api, db, { date = "2026-12-03", split = true } = {}) {
  const entryId = await createEntry(api, { accountName: CARD, date, description: "Babes N Tots", amountMinor: 4820, note: "Swim nappies" });
  await db.prepare("UPDATE transactions SET external_reference = ? WHERE id = ?").bind(`shortcut:${crypto.randomUUID()}`, entryId).run();
  const created = split ? await api("/api/splits/expenses/from-entry", { entryId, splitGroupId: null }) : null;
  if (created) {
    assert.equal(created.status, 200, JSON.stringify(created.payload));
  }
  return { entryId, splitExpenseId: created?.payload.splitExpenseId };
}

const exportRows = (accountId, shopRows) => [
  { date: "2026-12-01", description: "KOPI CORNER", expense: "4.20" },
  ...shopRows,
  { date: "2026-12-09", description: "TOAST HOUSE", expense: "6.80" }
].map((row) => ({ income: "", accountId, account: CARD, category: "Other", type: "expense", ...row }));

async function previewExport(api, accountId, shopRows) {
  const preview = await api("/api/imports/preview", {
    sourceLabel: "Recharge Card activity", sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: exportRows(accountId, shopRows), defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: []
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  return preview.payload.preview;
}

function commitExport(api, preview, chargedAgainReplacements = []) {
  return api("/api/imports/commit", {
    sourceLabel: "Recharge Card activity", sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: preview.previewRows.filter((row) => row.commitStatus === "included"),
    noLongerListedEntries: preview.noLongerListedEntries ?? [],
    chargedAgainReplacements
  });
}

const statementCheckpoints = (accountId) => [{
  accountId, accountName: CARD, detectedAccountName: CARD, checkpointMonth: "2026-12",
  statementStartDate: "2026-11-13", statementEndDate: "2026-12-12", statementBalanceMinor: 420 + 5270 + 680
}];

async function previewStatement(api, accountId, chargedAgainReplacedIds = []) {
  const preview = await api("/api/imports/preview", {
    sourceLabel: "Recharge Card December statement", sourceType: "pdf", parserKey: "citibank_credit_card_pdf",
    rows: exportRows(accountId, [{ date: "2026-12-04", description: "BABES N TOTS SINGAPORE SG", expense: "52.70" }]),
    defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim",
    statementCheckpoints: statementCheckpoints(accountId), chargedAgainReplacedIds
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  return preview.payload.preview;
}

const babesRow = (preview) => preview.previewRows.find((row) => /BABES/.test(row.description));

test("an activity export that charges the tap again at another amount names the pair, with the split share it would become", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId } = await applePayTap(api, db);
  const preview = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" }]);

  assert.deepEqual(preview.chargedAgainEntries, [{
    transactionId: entryId,
    accountId,
    accountName: CARD,
    addedBy: "apple_pay_shortcut",
    date: "2026-12-03",
    description: "Babes N Tots",
    amountMinor: 4820,
    entryType: "expense",
    categoryName: "Groceries",
    hasNote: true,
    split: { personName: "Joyce", shareMinor: 2410, nextShareMinor: 2635 },
    row: { rowId: babesRow(preview).rowId, date: "2026-12-04", description: "BABES N TOTS", amountMinor: 5270 },
    defaultChoice: "keep_both",
    choice: "keep_both"
  }]);
  // Never also in the export's own list of dropped entries, and the row
  // still imports as a new row.
  assert.deepEqual(preview.noLongerListedEntries, []);
  assert.equal(babesRow(preview).commitStatus, "included");
  assert.equal(babesRow(preview).reconciliationTargetTransactionId, undefined);
});

test("a statement names the pair too, and its check balances only once the person uses the bank's charge", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId } = await applePayTap(api, db);

  const kept = await previewStatement(api, accountId);
  assert.deepEqual(kept.chargedAgainEntries.map((item) => [item.transactionId, item.row.amountMinor, item.choice]), [[entryId, 5270, "keep_both"]]);
  assert.equal(kept.statementReconciliations[0].status, "mismatch");
  assert.equal(Math.abs(kept.statementReconciliations[0].deltaMinor), 4820);
  assert.equal(kept.statementReconciliations[0].supersededLedgerRows, undefined);

  const replaced = await previewStatement(api, accountId, [entryId]);
  assert.deepEqual(replaced.chargedAgainEntries.map((item) => [item.transactionId, item.choice]), [[entryId, "use_bank"]]);
  assert.equal(replaced.statementReconciliations[0].status, "matched");
  assert.equal(replaced.statementReconciliations[0].deltaMinor, 0);

  // An id the preview did not name changes nothing.
  const stray = await previewStatement(api, accountId, ["txn-not-a-pair"]);
  assert.equal(stray.statementReconciliations[0].status, "mismatch");
});

test("negative: the bank's row at the same amount is an ordinary match, not a charge made again", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId } = await applePayTap(api, db);
  const preview = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "48.20" }]);
  assert.equal(preview.chargedAgainEntries, undefined);
  assert.equal(babesRow(preview).reconciliationTargetTransactionId, entryId);
});

test("negative: two rows at the shop that could each be the new charge name no pair", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  await applePayTap(api, db);
  const preview = await previewExport(api, accountId, [
    { date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" },
    { date: "2026-12-05", description: "BABES N TOTS", expense: "50.10" }
  ]);
  assert.equal(preview.chargedAgainEntries, undefined);
});

test("negative: an entry a statement already confirmed is never offered", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId } = await applePayTap(api, db, { split: false });
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE id = ?").bind(entryId).run();
  const preview = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" }]);
  assert.equal(preview.chargedAgainEntries, undefined);
});

test("negative: a tap from the file's last days may still post at its own amount, so it is not offered", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  await applePayTap(api, db, { date: "2026-12-07", split: false });
  const preview = await previewExport(api, accountId, [{ date: "2026-12-08", description: "BABES N TOTS", expense: "52.70" }]);
  assert.equal(preview.chargedAgainEntries, undefined);
});

test("Use the bank's charge: the tap goes, the row takes its category, note and split at the new amount; the rollback gives the tap and split back", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await applePayTap(api, db);
  const [tapBefore] = await rows(db, "SELECT * FROM transactions WHERE id = ?", entryId);
  const [groceries] = await rows(db, "SELECT id FROM categories WHERE name = 'Groceries'");
  const preview = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" }]);
  const [item] = preview.chargedAgainEntries;

  const commit = await commitExport(api, preview, [{ transactionId: item.transactionId, rowId: item.row.rowId }]);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  const [charge] = await rows(db, "SELECT id, amount_minor, note, category_id FROM transactions WHERE account_id = ? AND description = 'BABES N TOTS'", accountId);
  assert.deepEqual([charge.amount_minor, charge.note, charge.category_id], [5270, "Swim nappies", groceries.id]);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: charge.id, total_amount_minor: 5270 }]);
  assert.deepEqual((await rows(db, `
    SELECT people.display_name, split_expense_shares.amount_minor FROM split_expense_shares
    JOIN people ON people.id = split_expense_shares.person_id WHERE split_expense_id = ? ORDER BY people.display_name`, splitExpenseId)), [
    { display_name: "Joyce", amount_minor: 2635 },
    { display_name: "Tim", amount_minor: 2635 }
  ]);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE entity_id = ? AND action = 'entry_replaced_by_bank_charge'", entryId))[0].n, 1);
  // One purchase on the card, not two.
  assert.equal((await rows(db, "SELECT SUM(amount_minor) AS total FROM transactions WHERE account_id = ?", accountId))[0].total, 420 + 5270 + 680);

  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
  assert.deepEqual(await rows(db, "SELECT * FROM transactions WHERE id = ?", entryId), [tapBefore]);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId, total_amount_minor: 4820 }]);
  assert.deepEqual((await rows(db, "SELECT amount_minor FROM split_expense_shares WHERE split_expense_id = ? ORDER BY amount_minor", splitExpenseId)).map((row) => row.amount_minor), [2410, 2410]);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM import_charged_again_entries"), [{ n: 0 }]);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE account_id = ? AND description = 'BABES N TOTS'", accountId), [{ n: 0 }]);
});

test("Keep both: the tap and its split stay as they were and the bank's row imports as a new entry", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await applePayTap(api, db);
  const [tapBefore] = await rows(db, "SELECT * FROM transactions WHERE id = ?", entryId);
  const preview = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" }]);

  const commit = await commitExport(api, preview);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.deepEqual(await rows(db, "SELECT * FROM transactions WHERE id = ?", entryId), [tapBefore]);
  const [charge] = await rows(db, "SELECT amount_minor, note FROM transactions WHERE account_id = ? AND description = 'BABES N TOTS'", accountId);
  assert.deepEqual(charge, { amount_minor: 5270, note: null });
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId, total_amount_minor: 4820 }]);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM import_charged_again_entries"), [{ n: 0 }]);
});

test("a statement commit that uses the bank's charge removes the tap, moves its split and certifies the balanced card", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await applePayTap(api, db);
  const preview = await previewStatement(api, accountId, [entryId]);
  const [item] = preview.chargedAgainEntries;
  const commit = await api("/api/imports/commit", {
    sourceLabel: "Recharge Card December statement", sourceType: "pdf", parserKey: "citibank_credit_card_pdf",
    rows: preview.previewRows.filter((row) => row.commitStatus === "included"),
    statementCheckpoints: statementCheckpoints(accountId),
    statementControlRows: preview.previewRows,
    statementReconciliations: preview.statementReconciliations,
    chargedAgainReplacements: [{ transactionId: item.transactionId, rowId: item.row.rowId }]
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  const [charge] = await rows(db, "SELECT id, note, bank_certification_status FROM transactions WHERE account_id = ? AND amount_minor = 5270", accountId);
  assert.deepEqual([charge.note, charge.bank_certification_status], ["Swim nappies", "statement_certified"]);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: charge.id, total_amount_minor: 5270 }]);

  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId, total_amount_minor: 4820 }]);
});

test("negative: a replacement the preview did not name (another row) is refused and nothing is written", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId } = await applePayTap(api, db);
  const preview = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" }]);
  const toast = preview.previewRows.find((row) => row.description === "TOAST HOUSE");
  const commit = await commitExport(api, preview, [{ transactionId: entryId, rowId: toast.rowId }]);
  assert.equal(commit.status, 400);
  assert.match(commit.payload.error, /changed since the preview/);
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), [{ id: entryId }]);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?", accountId), [{ n: 1 }]);
});

// A later statement supersedes the bank's charge an export put in place of
// the tap (it lists the purchase at yet another amount) and hands the split
// to its own row. Rolling the export back then would bring the tap back next
// to the statement's row and pull the split off it: the purchase would count
// twice. The rollback is refused until the statement is rolled back.
test("negative: an export whose bank's charge a later statement replaced cannot be rolled back first", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const accountId = await createCard(api);
  const { entryId, splitExpenseId } = await applePayTap(api, db);
  const exported = await previewExport(api, accountId, [{ date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" }]);
  const [item] = exported.chargedAgainEntries;
  const exportCommit = await commitExport(api, exported, [{ transactionId: item.transactionId, rowId: item.row.rowId }]);
  assert.equal(exportCommit.status, 200, JSON.stringify(exportCommit.payload));

  const checkpoints = [{ ...statementCheckpoints(accountId)[0], statementBalanceMinor: 420 + 5310 + 680 }];
  const statement = await api("/api/imports/preview", {
    sourceLabel: "Recharge Card December statement", sourceType: "pdf", parserKey: "citibank_credit_card_pdf",
    rows: exportRows(accountId, [{ date: "2026-12-05", description: "BABES N TOTS SINGAPORE SG", expense: "53.10" }]),
    defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: checkpoints
  });
  assert.equal(statement.status, 200, JSON.stringify(statement.payload));
  const preview = statement.payload.preview;
  assert.equal(preview.statementReconciliations[0].status, "matched");
  assert.equal(preview.statementReconciliations[0].supersededLedgerRows.length, 1);
  const statementCommit = await api("/api/imports/commit", {
    sourceLabel: "Recharge Card December statement", sourceType: "pdf", parserKey: "citibank_credit_card_pdf",
    rows: preview.previewRows.filter((row) => row.commitStatus === "included"),
    statementCheckpoints: checkpoints,
    statementControlRows: preview.previewRows,
    statementReconciliations: preview.statementReconciliations
  });
  assert.equal(statementCommit.status, 200, JSON.stringify(statementCommit.payload));
  const [statementRow] = await rows(db, "SELECT id FROM transactions WHERE account_id = ? AND amount_minor = 5310", accountId);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: statementRow.id }]);

  const rollback = await api("/api/imports/rollback", { importId: exportCommit.payload.importId });
  assert.equal(rollback.status, 409, JSON.stringify(rollback.payload));
  assert.equal(rollback.payload.error, "This import cannot be rolled back yet: a later import updated one of its entries. Roll back the later import first.");
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: statementRow.id }]);

  // Statement first, then the export: the tap and its split come back.
  assert.equal((await api("/api/imports/rollback", { importId: statementCommit.payload.importId })).status, 200);
  const exportRollback = await api("/api/imports/rollback", { importId: exportCommit.payload.importId });
  assert.equal(exportRollback.status, 200, JSON.stringify(exportRollback.payload));
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId, total_amount_minor: 4820 }]);
});
