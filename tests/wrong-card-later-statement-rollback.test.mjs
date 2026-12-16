// A wrong-card removal's twin replaced by a later statement, through the
// real Worker routes (Miniflare D1). An activity export removed the Apple Pay
// entries saved on Lady's Card because One Card's bank rows hold the same
// purchases (the twins). Then One Card's statement lists one of those
// purchases at another amount: it supersedes the twin with its own row.
// Rolling the export back then would bring the Apple Pay entry back beside
// the statement's row, and the purchase would count twice. The rollback is
// refused, with the existing "a later import updated one of its entries"
// wording, until the statement is rolled back first. This holds whether the
// twin was already in the ledger or came in with the export itself.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import {
  LADYS_CARD,
  LADYS_FILE,
  ONE_CARD,
  ONE_CARD_FILE,
  commitFile,
  createCards,
  previewFile,
  saveApplePayEntries
} from "./support/wrong-card-scenario.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const ONE_LABEL = "CC_TXN_History_14Oct2026-onecard";
const LADY_LABEL = "CC_TXN_History_13Oct2026-ladys";
const STATEMENT_LABEL = "UOB One Card October statement";
const REFUSAL = "This import cannot be rolled back yet: a later import updated one of its entries. Roll back the later import first.";

const toCents = (amount) => Math.round(Number(amount) * 100);

// One Card's statement: the activity file's rows, with Cold Storage's 1.80
// listed at `coldStorage` (1.80 certifies the twin in place; anything else
// supersedes it with the statement's own row).
function oneCardStatement(accountId, coldStorage) {
  const statementRows = ONE_CARD_FILE.map((row) => ({
    ...row,
    accountId,
    expense: /^COLD STORAGE/.test(row.description) && row.expense === "1.80" ? coldStorage : row.expense
  }));
  const balance = statementRows.reduce((sum, row) => sum + toCents(row.expense || 0) - toCents(row.income || 0), 0);
  return {
    rows: statementRows,
    checkpoints: [{
      accountId, accountName: ONE_CARD, detectedAccountName: ONE_CARD, checkpointMonth: "2026-10",
      statementStartDate: "2026-09-15", statementEndDate: "2026-10-14", statementBalanceMinor: balance
    }]
  };
}

async function importStatement(api, accountId, coldStorage) {
  const { rows: statementRows, checkpoints } = oneCardStatement(accountId, coldStorage);
  const preview = await api("/api/imports/preview", {
    sourceLabel: STATEMENT_LABEL, sourceType: "pdf", parserKey: "uob_credit_card_pdf",
    rows: statementRows, defaultAccountName: ONE_CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: checkpoints
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const { previewRows, statementReconciliations } = preview.payload.preview;
  assert.equal(statementReconciliations[0].status, "matched", JSON.stringify(statementReconciliations[0]));
  const commit = await api("/api/imports/commit", {
    sourceLabel: STATEMENT_LABEL, sourceType: "pdf", parserKey: "uob_credit_card_pdf",
    rows: previewRows.filter((row) => row.commitStatus === "included"),
    statementCheckpoints: checkpoints,
    statementControlRows: previewRows,
    statementReconciliations
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  return { importId: commit.payload.importId, superseded: statementReconciliations[0].supersededLedgerRows ?? [] };
}

// Every copy of the 1.80 Cold Storage purchase, on either card.
const coldStorageCopies = (db) => rows(db, `
  SELECT a.account_name, t.amount_minor FROM transactions t JOIN accounts a ON a.id = t.account_id
  WHERE (t.description LIKE 'Cold Storage%' OR t.description LIKE 'COLD STORAGE%') AND t.amount_minor IN (180, 185)
  ORDER BY a.account_name, t.amount_minor`);

// One Card's file first; Lady's export removes the entries against its rows
// (twins already in the ledger).
async function ledgerTwins(t) {
  const workspace = await openSeededDatabase(t, template);
  const cards = await createCards(workspace.api);
  const entryIds = await saveApplePayEntries(workspace);
  await commitFile(workspace.api, await previewFile(workspace.api, ONE_CARD_FILE, ONE_LABEL), ONE_LABEL);
  const preview = await previewFile(workspace.api, LADYS_FILE, LADY_LABEL);
  assert.deepEqual(preview.wrongCardDuplicates.map((card) => card.twin.kind), ["ledger", "ledger", "ledger"]);
  const exportId = await commitFile(workspace.api, preview, LADY_LABEL, { remove: preview.wrongCardDuplicates });
  return { ...workspace, cards, entryIds, exportId };
}

// Lady's file first; One Card's export removes the entries against its own
// new rows (twins in this file).
async function thisFileTwins(t) {
  const workspace = await openSeededDatabase(t, template);
  const cards = await createCards(workspace.api);
  const entryIds = await saveApplePayEntries(workspace);
  await commitFile(workspace.api, await previewFile(workspace.api, LADYS_FILE, LADY_LABEL), LADY_LABEL);
  const preview = await previewFile(workspace.api, ONE_CARD_FILE, ONE_LABEL);
  assert.deepEqual(preview.wrongCardDuplicates.map((card) => card.twin.kind), ["this_file", "this_file", "this_file"]);
  const exportId = await commitFile(workspace.api, preview, ONE_LABEL, { remove: preview.wrongCardDuplicates });
  return { ...workspace, cards, entryIds, exportId };
}

for (const [name, setUp] of [["already in the ledger", ledgerTwins], ["in the export's own file", thisFileTwins]]) {
  test(`negative: an export whose wrong-card twin (${name}) a later statement replaced cannot be rolled back first`, async (t) => {
    const { db, api, cards, entryIds, exportId } = await setUp(t);
    const statement = await importStatement(api, cards[ONE_CARD], "1.85");
    assert.equal(statement.superseded.length, 1);
    assert.deepEqual(await coldStorageCopies(db), [{ account_name: ONE_CARD, amount_minor: 185 }]);

    const rollback = await api("/api/imports/rollback", { importId: exportId });
    assert.equal(rollback.status, 409, JSON.stringify(rollback.payload));
    assert.equal(rollback.payload.error, REFUSAL);
    // Nothing came back: the purchase is still counted once.
    assert.deepEqual(await rows(db, `SELECT id FROM transactions WHERE id IN (${entryIds.map(() => "?").join(", ")})`, ...entryIds), []);
    assert.deepEqual(await coldStorageCopies(db), [{ account_name: ONE_CARD, amount_minor: 185 }]);
    assert.deepEqual(await rows(db, "SELECT status FROM imports WHERE id = ?", exportId), [{ status: "completed" }]);

    // Statement first, then the export: the twin and the entries come back.
    assert.equal((await api("/api/imports/rollback", { importId: statement.importId })).status, 200);
    const exportRollback = await api("/api/imports/rollback", { importId: exportId });
    assert.equal(exportRollback.status, 200, JSON.stringify(exportRollback.payload));
    assert.equal((await rows(db, `SELECT COUNT(*) AS n FROM transactions WHERE id IN (${entryIds.map(() => "?").join(", ")})`, ...entryIds))[0].n, 3);
  });

  test(`a statement that lists the twin (${name}) as it is certifies it in place, and the export still rolls back`, async (t) => {
    const { db, api, cards, entryIds, exportId } = await setUp(t);
    const statement = await importStatement(api, cards[ONE_CARD], "1.80");
    assert.equal(statement.superseded.length, 0);

    const rollback = await api("/api/imports/rollback", { importId: exportId });
    assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
    assert.equal((await rows(db, `SELECT COUNT(*) AS n FROM transactions WHERE id IN (${entryIds.map(() => "?").join(", ")})`, ...entryIds))[0].n, 3);
  });
}

// The twin's transaction is saved with the removal, for the guard above.
test("each removal keeps its twin's transaction, whether the twin was in the ledger or in the file", async (t) => {
  const ledger = await ledgerTwins(t);
  const ledgerSaved = await rows(ledger.db, "SELECT twin_id, twin_transaction_id FROM import_wrong_card_duplicates WHERE import_id = ?", ledger.exportId);
  assert.equal(ledgerSaved.length, 3);
  for (const row of ledgerSaved) {
    assert.equal(row.twin_transaction_id, row.twin_id);
  }
  const inFile = await thisFileTwins(t);
  const fileSaved = await rows(inFile.db, `
    SELECT removed.twin_transaction_id, twin.import_id, twin.account_id
    FROM import_wrong_card_duplicates removed JOIN transactions twin ON twin.id = removed.twin_transaction_id
    WHERE removed.import_id = ?`, inFile.exportId);
  assert.deepEqual(fileSaved.map((row) => [row.import_id, row.account_id]), Array(3).fill([inFile.exportId, inFile.cards[ONE_CARD]]));
});

// A later One Card export that lists the purchase at another amount and no
// longer lists the twin: the person removes the twin with that export.
test("negative: an export whose ledger twin a later export removed as no longer listed cannot be rolled back first", async (t) => {
  const { db, api, entryIds, exportId } = await ledgerTwins(t);
  const laterRows = ONE_CARD_FILE.map((row) => (/^COLD STORAGE/.test(row.description) && row.expense === "1.80"
    ? { ...row, expense: "1.85", reference: "70000000000000000000099" }
    : row));
  const later = await previewFile(api, laterRows, "CC_TXN_History_20Oct2026-onecard");
  const dropped = (later.noLongerListedEntries ?? []).filter((entry) => entry.amountMinor === 180);
  assert.equal(dropped.length, 1, JSON.stringify(later.noLongerListedEntries));
  const laterCommit = await api("/api/imports/commit", {
    sourceLabel: "CC_TXN_History_20Oct2026-onecard", sourceType: "csv", parserKey: "uob_credit_card_current_transactions_xls",
    rows: later.previewRows.filter((row) => row.commitStatus === "included"),
    noLongerListedEntries: dropped
  });
  assert.equal(laterCommit.status, 200, JSON.stringify(laterCommit.payload));
  assert.deepEqual(await coldStorageCopies(db), [{ account_name: ONE_CARD, amount_minor: 185 }]);

  const rollback = await api("/api/imports/rollback", { importId: exportId });
  assert.equal(rollback.status, 409, JSON.stringify(rollback.payload));
  assert.equal(rollback.payload.error, REFUSAL);
  assert.deepEqual(await coldStorageCopies(db), [{ account_name: ONE_CARD, amount_minor: 185 }]);

  assert.equal((await api("/api/imports/rollback", { importId: laterCommit.payload.importId })).status, 200);
  assert.equal((await api("/api/imports/rollback", { importId: exportId })).status, 200);
  assert.equal((await rows(db, `SELECT COUNT(*) AS n FROM transactions WHERE id IN (${entryIds.map(() => "?").join(", ")})`, ...entryIds))[0].n, 3);
});

// A removal saved before the twin's entry was kept has no
// twin_transaction_id. A ledger twin is its own twin_id; a twin in the file
// falls back to any row of the export a later statement superseded.
test("negative: a removal saved before the twin's entry was kept is still refused once a statement replaces the twin", async (t) => {
  for (const setUp of [ledgerTwins, thisFileTwins]) {
    const { db, api, cards, exportId } = await setUp(t);
    await db.prepare("UPDATE import_wrong_card_duplicates SET twin_transaction_id = NULL WHERE import_id = ?").bind(exportId).run();
    await importStatement(api, cards[ONE_CARD], "1.85");
    const rollback = await api("/api/imports/rollback", { importId: exportId });
    assert.equal(rollback.status, 409, `${setUp.name}: ${JSON.stringify(rollback.payload)}`);
    assert.equal(rollback.payload.error, REFUSAL);
  }
});
