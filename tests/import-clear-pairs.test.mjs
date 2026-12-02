// Clear transfer pairs at import (DOMAIN.md "Clear Transfer Pair"; docs/
// flows/imports-flow.md, "Card payments at import"): a card statement's
// payment received and the bank's bill payment already in the books, or the
// other way round, are offered ticked and linked by the import's own commit,
// with Check my books' own pair rule. Near-real statements: the sanitized UOB
// two-card statement (card side, "PAYMENT VIA FAST" $150.00 on 14 Apr) and
// the sanitized UOB One savings statement (bank side, "Bill Payment mBK-
// CITIBANK CARD" $1,208.20 on 3 Apr), parsed by the real parsers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createEntry, createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { commitBody, parseUobTwoCardStatement, previewBody } from "./support/uob-wrong-card-scenario.mjs";
import { parseStatementText } from "../src/lib/statement-import.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD_PAYMENT_ROW = "PAYMENT VIA FAST";

async function createCards(api) {
  for (const [name, openingBalanceMinor] of [["UOB One Card", 15000], ["UOB Lady's Card", -1250]]) {
    const { status, payload } = await api("/api/accounts/create", {
      name, institution: "UOB", kind: "credit_card", currency: "SGD", openingBalanceMinor, ownerPersonId: "person-tim", isJoint: false
    });
    assert.equal(status, 200, JSON.stringify(payload));
  }
}

// The bank's side of the card payment, already in the books.
const bankPayment = (api, extra = {}) => createEntry(api, {
  accountName: "UOB Savings",
  date: "2026-04-13",
  description: "BILL PAYMENT UOB CARDS 0000",
  amountMinor: 15000,
  categoryName: "Transfer",
  entryType: "transfer",
  transferDirection: "out",
  ...extra
});

async function previewCardStatement(api) {
  const statement = parseUobTwoCardStatement();
  const { status, payload } = await api("/api/imports/preview", previewBody(statement));
  assert.equal(status, 200, JSON.stringify(payload));
  return { statement, preview: payload.preview };
}

const cardPaymentRow = (preview) => preview.previewRows.find((row) => row.description === CARD_PAYMENT_ROW);
const linkedRows = (db, entryId) => rows(db, "SELECT entry_type, transfer_direction, transfer_group_id IS NOT NULL AS linked FROM transactions WHERE id = ?", entryId);

test("a card statement's payment received is offered as a clear pair with the bank's bill payment, and the commit links them", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await createCards(api);
  const bankEntryId = await bankPayment(api);

  const { statement, preview } = await previewCardStatement(api);
  const row = cardPaymentRow(preview);
  assert.equal(row.entryType, "transfer");
  assert.equal(row.transferDirection, "in");
  assert.deepEqual(row.transferMatch, {
    transactionId: bankEntryId,
    accountId: "acct-uob-savings",
    accountName: "UOB Savings",
    date: "2026-04-13",
    description: "BILL PAYMENT UOB CARDS 0000",
    amountMinor: 15000,
    basis: "clear_pair"
  });
  assert.equal(row.transferMatchDeclined, undefined);
  // Only that row: purchases are never offered.
  assert.deepEqual(preview.previewRows.filter((item) => item.transferMatch).map((item) => item.description), [CARD_PAYMENT_ROW]);
  // The preview saved nothing.
  assert.deepEqual(await linkedRows(db, bankEntryId), [{ entry_type: "transfer", transfer_direction: "out", linked: 0 }]);

  const commit = await api("/api/imports/commit", commitBody(statement, preview));
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const [cardEntry] = await rows(db, "SELECT id, transfer_group_id FROM transactions WHERE import_id = ? AND description = ?", commit.payload.importId, CARD_PAYMENT_ROW);
  assert.ok(cardEntry.transfer_group_id);
  assert.deepEqual(await rows(db, "SELECT id, transfer_group_id FROM transactions WHERE transfer_group_id = ? ORDER BY id", cardEntry.transfer_group_id),
    [{ id: bankEntryId, transfer_group_id: cardEntry.transfer_group_id }, cardEntry].sort((a, b) => a.id.localeCompare(b.id)));
  assert.deepEqual(await rows(db, "SELECT transaction_id, counterpart_transaction_id, previous_entry_type, previous_transfer_direction FROM import_transfer_links WHERE import_id = ?", commit.payload.importId),
    [{ transaction_id: cardEntry.id, counterpart_transaction_id: bankEntryId, previous_entry_type: "transfer", previous_transfer_direction: "out" }]);
  assert.deepEqual(await rows(db, "SELECT matched_confidence FROM transfer_groups WHERE id = ?", cardEntry.transfer_group_id), [{ matched_confidence: 1 }]);
  // Check my books no longer counts it.
  const report = await api("/api/ledger-checkup");
  assert.equal(report.payload.findings.some((finding) => finding.id.includes(bankEntryId)), false);

  // Rolling the import back undoes the link: the bank entry is an unlinked transfer out again.
  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
  assert.deepEqual(await linkedRows(db, bankEntryId), [{ entry_type: "transfer", transfer_direction: "out", linked: 0 }]);
  assert.deepEqual(await rows(db, "SELECT id FROM transfer_groups WHERE id = ?", cardEntry.transfer_group_id), []);
});

test("a purchase of the same amount on the card being paid does not keep the pair out", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await createCards(api);
  const bankEntryId = await bankPayment(api);
  await createEntry(api, { accountName: "UOB One Card", date: "2026-04-16", description: "SHOPEE SINGAPORE", amountMinor: 15000, categoryName: "Shopping" });

  const { preview } = await previewCardStatement(api);
  assert.equal(cardPaymentRow(preview).transferMatch?.transactionId, bankEntryId);
});

test("an ambiguous pair is not offered: a second bill payment or a lookalike on another account keeps it out", async (t) => {
  await t.test("a second $150 transfer out from another account", async (t2) => {
    const { api } = await openSeededDatabase(t2, template);
    await createCards(api);
    await bankPayment(api);
    await bankPayment(api, { accountName: "Household Float", date: "2026-04-12", ownershipType: "shared", ownerName: undefined, description: "FAST TO UOB CARD" });
    const { preview } = await previewCardStatement(api);
    assert.equal(cardPaymentRow(preview).transferMatch, undefined);
  });
  await t.test("a $150 purchase on a third card the same week", async (t2) => {
    const { api } = await openSeededDatabase(t2, template);
    await createCards(api);
    await bankPayment(api);
    await createEntry(api, { accountName: "Citi Rewards", date: "2026-04-15", description: "IKEA TAMPINES", amountMinor: 15000, categoryName: "Shopping", ownerName: "Joyce" });
    const { preview } = await previewCardStatement(api);
    assert.equal(cardPaymentRow(preview).transferMatch, undefined);
  });
  await t.test("no bank side in the books yet: nothing to pair", async (t2) => {
    const { api } = await openSeededDatabase(t2, template);
    await createCards(api);
    const { preview } = await previewCardStatement(api);
    assert.equal(cardPaymentRow(preview).transferMatch, undefined);
  });
});

test("an unticked pair is not linked, and a refreshed preview keeps it unticked", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await createCards(api);
  const bankEntryId = await bankPayment(api);
  const { statement, preview } = await previewCardStatement(api);

  // A refreshed preview carries the untick in the raw row, as the page sends it.
  const unticked = previewBody(statement);
  unticked.rows = statement.rows.map((raw) => (raw.description === CARD_PAYMENT_ROW ? { ...raw, leaveUnlinked: "1" } : raw));
  const refreshed = await api("/api/imports/preview", unticked);
  assert.equal(refreshed.status, 200);
  assert.equal(cardPaymentRow(refreshed.payload.preview).transferMatchDeclined, true);
  assert.equal(cardPaymentRow(refreshed.payload.preview).transferMatch.transactionId, bankEntryId);

  const body = commitBody(statement, preview);
  body.rows = body.rows.map((row) => (row.description === CARD_PAYMENT_ROW ? { ...row, transferMatchDeclined: true } : row));
  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.deepEqual(await linkedRows(db, bankEntryId), [{ entry_type: "transfer", transfer_direction: "out", linked: 0 }]);
  assert.deepEqual(await rows(db, "SELECT transfer_group_id FROM transactions WHERE import_id = ? AND description = ?", commit.payload.importId, CARD_PAYMENT_ROW), [{ transfer_group_id: null }]);
  assert.deepEqual(await rows(db, "SELECT id FROM import_transfer_links WHERE import_id = ?", commit.payload.importId), []);
});

test("a bank entry that changed after the preview refuses the whole commit before writing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await createCards(api);
  const bankEntryId = await bankPayment(api);
  const { statement, preview } = await previewCardStatement(api);
  await db.prepare("UPDATE transactions SET amount_minor = 15100 WHERE id = ?").bind(bankEntryId).run();
  const importsBefore = await rows(db, "SELECT COUNT(*) AS count FROM imports");

  const commit = await api("/api/imports/commit", commitBody(statement, preview));
  assert.equal(commit.status, 400);
  assert.match(commit.payload.error, /no longer available/);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS count FROM imports"), importsBefore);
});

test("a clear pair sent for an ordinary entry or one more than a week away is refused", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await createCards(api);
  const bankEntryId = await bankPayment(api);
  const farEntryId = await bankPayment(api, { date: "2026-04-01", description: "BILL PAYMENT UOB CARDS 9999" });
  const purchaseId = await createEntry(api, { accountName: "UOB Savings", date: "2026-04-13", description: "NTUC FAIRPRICE", amountMinor: 15000, categoryName: "Groceries" });
  const { statement, preview } = await previewCardStatement(api);
  for (const transactionId of [farEntryId, purchaseId]) {
    const body = commitBody(statement, preview);
    body.rows = body.rows.map((row) => (row.description === CARD_PAYMENT_ROW
      ? { ...row, transferMatch: { ...row.transferMatch, transactionId, basis: "clear_pair" } }
      : row));
    const commit = await api("/api/imports/commit", body);
    assert.equal(commit.status, 400, `${transactionId}: ${JSON.stringify(commit.payload)}`);
  }
  assert.ok(bankEntryId);
});

test("a bank statement's bill payment pairs with the card's payment received already in the books", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const cardEntryId = await createEntry(api, {
    accountName: "Citi Rewards",
    date: "2026-04-04",
    description: "PAYMENT RECEIVED - THANK YOU",
    amountMinor: 120820,
    categoryName: "Transfer",
    entryType: "transfer",
    transferDirection: "in",
    ownerName: "Joyce"
  });
  const text = readFileSync(new URL("./fixtures/pdf-statement-text/uob-one-savings-apr-2026-sanitized.pdf-text.txt", import.meta.url), "utf8");
  const parsed = parseStatementText(text, "eStatement_UOB_One_Apr2026.pdf");
  // The household calls this account UOB Savings (the demo's "UOB One" is a card).
  const statementRows = parsed.rows.map((raw) => ({ ...raw, account: "UOB Savings" }));
  const checkpoints = parsed.checkpoints.map((checkpoint) => ({ ...checkpoint, accountName: "UOB Savings" }));
  const { status, payload } = await api("/api/imports/preview", {
    sourceLabel: "eStatement_UOB_One_Apr2026", sourceType: "pdf", rows: statementRows, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: checkpoints
  });
  assert.equal(status, 200, JSON.stringify(payload));
  const billRow = payload.preview.previewRows.find((row) => row.description.startsWith("Bill Payment mBK-CITIBANK CARD"));
  assert.equal(billRow.transferDirection, "out");
  assert.equal(billRow.transferMatch?.transactionId, cardEntryId);
  assert.equal(billRow.transferMatch?.accountName, "Citi Rewards");
  // The salary credit is not a transfer and is never offered.
  assert.deepEqual(payload.preview.previewRows.filter((row) => row.transferMatch).length, 1);

  const commit = await api("/api/imports/commit", {
    sourceLabel: "eStatement_UOB_One_Apr2026",
    sourceType: "pdf",
    parserKey: parsed.parserKey,
    statementCheckpoints: checkpoints,
    statementControlRows: payload.preview.previewRows,
    statementReconciliations: payload.preview.statementReconciliations,
    rows: payload.preview.previewRows.filter((row) => row.commitStatus === "included")
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.deepEqual(await linkedRows(db, cardEntryId), [{ entry_type: "transfer", transfer_direction: "in", linked: 1 }]);
});
