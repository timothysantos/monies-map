// Card payments linked at import: the commit's new rows and its clear-pair
// links, and the rollback that undoes them, are all-or-nothing. Each case
// makes one statement fail partway and proves the database is exactly what
// it was before (no half-linked card payment, no import without its links).
// Near-real statement: the sanitized UOB two-card statement, whose "PAYMENT
// VIA FAST" $150.00 is the other side of the bank's bill payment.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createEntry,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";
import { commitBody, parseUobTwoCardStatement, previewBody } from "./support/uob-wrong-card-scenario.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

async function seedImport(api) {
  for (const [name, openingBalanceMinor] of [["UOB One Card", 15000], ["UOB Lady's Card", -1250]]) {
    const { status } = await api("/api/accounts/create", { name, institution: "UOB", kind: "credit_card", currency: "SGD", openingBalanceMinor, ownerPersonId: "person-tim", isJoint: false });
    assert.equal(status, 200);
  }
  const bankEntryId = await createEntry(api, {
    accountName: "UOB Savings",
    date: "2026-04-13",
    description: "BILL PAYMENT UOB CARDS 0000",
    amountMinor: 15000,
    categoryName: "Transfer",
    entryType: "transfer",
    transferDirection: "out"
  });
  const statement = parseUobTwoCardStatement();
  const preview = await api("/api/imports/preview", previewBody(statement));
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const body = commitBody(statement, preview.payload.preview);
  assert.equal(body.rows.filter((row) => row.transferMatch?.basis === "clear_pair").length, 1);
  return { bankEntryId, body };
}

test("a commit whose card payment link fails leaves no import, no card rows and the bank entry unlinked", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { body, bankEntryId } = await seedImport(api);
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /INSERT INTO import_transfer_links/);

  const { status, payload } = await api("/api/imports/commit", body, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.equal(status, 400);
  assert.match(payload.error, /injected_failure/);
  assertSameDatabase(await dumpDatabase(db), before);
  assert.deepEqual(await rows(db, "SELECT entry_type, transfer_group_id FROM transactions WHERE id = ?", bankEntryId), [{ entry_type: "transfer", transfer_group_id: null }]);

  const retry = await api("/api/imports/commit", body);
  assert.equal(retry.status, 200, JSON.stringify(retry.payload));
  assert.notEqual((await rows(db, "SELECT transfer_group_id FROM transactions WHERE id = ?", bankEntryId))[0].transfer_group_id, null);
});

test("a commit that fails after linking (the group's own update) writes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { body } = await seedImport(api);
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /UPDATE transactions SET transfer_group_id = \?, updated_at/);

  const { status } = await api("/api/imports/commit", body, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.equal(status, 400);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("a rollback that fails while unlinking the bank entry leaves the committed import and its link exactly as they were", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { body, bankEntryId } = await seedImport(api);
  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /DELETE FROM transfer_groups/);

  const { status } = await api("/api/imports/rollback", { importId: commit.payload.importId }, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.equal(status, 500);
  assertSameDatabase(await dumpDatabase(db), before);
  assert.notEqual((await rows(db, "SELECT transfer_group_id FROM transactions WHERE id = ?", bankEntryId))[0].transfer_group_id, null);
});
