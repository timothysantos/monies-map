// Replacing a tap with the bank's charge (charged again at a different
// amount) is all or nothing: the import commit removes the tap, saves it
// for the rollback, moves its split and writes its audit event in the one
// batch, and the rollback puts it back in its own batch. A failure at any
// of those statements leaves the database exactly as it was.
import assert from "node:assert/strict";
import test from "node:test";

import { assertSameDatabase, createEntry, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD = "Recharge Card";

async function tapAndPreview(api, db) {
  const created = await api("/api/accounts/create", {
    name: CARD, institution: "Synthetic Test Bank", kind: "credit_card", openingBalanceMinor: 0, currency: "SGD", ownerPersonId: "", isJoint: false
  });
  assert.equal(created.status, 200, JSON.stringify(created.payload));
  const accountId = created.payload.accountId;
  const entryId = await createEntry(api, { accountName: CARD, date: "2026-12-03", description: "Babes N Tots", amountMinor: 4820, note: "Swim nappies" });
  await db.prepare("UPDATE transactions SET external_reference = ? WHERE id = ?").bind(`shortcut:${crypto.randomUUID()}`, entryId).run();
  const split = await api("/api/splits/expenses/from-entry", { entryId, splitGroupId: null });
  assert.equal(split.status, 200, JSON.stringify(split.payload));
  const preview = await api("/api/imports/preview", {
    sourceLabel: "Recharge Card activity", sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: [
      { date: "2026-12-01", description: "KOPI CORNER", expense: "4.20" },
      { date: "2026-12-04", description: "BABES N TOTS", expense: "52.70" },
      { date: "2026-12-09", description: "TOAST HOUSE", expense: "6.80" }
    ].map((row) => ({ income: "", accountId, account: CARD, category: "Other", type: "expense", ...row })),
    defaultAccountName: CARD, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: []
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  return { entryId, splitExpenseId: split.payload.splitExpenseId, preview: preview.payload.preview };
}

function commit(api, preview, options) {
  const [item] = preview.chargedAgainEntries;
  return api("/api/imports/commit", {
    sourceLabel: "Recharge Card activity", sourceType: "csv", parserKey: "citibank_activity_csv",
    rows: preview.previewRows.filter((row) => row.commitStatus === "included"),
    chargedAgainReplacements: [{ transactionId: item.transactionId, rowId: item.row.rowId }]
  }, options);
}

for (const [name, pattern] of [
  ["the saved copy of the tap", /INSERT INTO import_charged_again_entries/],
  ["the audit event", /'entry_replaced_by_bank_charge'/],
  ["the tap's removal", /DELETE FROM transactions\s+WHERE household_id = \? AND id = \? AND account_id = \? AND import_id IS NULL/],
  ["the split's move to the bank's charge", /UPDATE split_expenses SET linked_transaction_id = \? WHERE/]
]) {
  test(`a commit that fails at ${name} writes nothing: the tap keeps its split`, async (t) => {
    const { db, api } = await openSeededDatabase(t, template);
    const { entryId, splitExpenseId, preview } = await tapAndPreview(api, db);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);

    const response = await commit(api, preview, { database: faulty.db });
    assert.equal(faulty.state.fired, true);
    assert.equal(response.status, 400);
    assertSameDatabase(await dumpDatabase(db), before);
    assert.deepEqual(await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId }]);
  });
}

test("a rollback whose restore of the tap fails writes nothing: the bank's charge keeps the split", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId, preview } = await tapAndPreview(api, db);
  const committed = await commit(api, preview);
  assert.equal(committed.status, 200, JSON.stringify(committed.payload));
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /INSERT OR IGNORE INTO transactions/);

  const rollback = await api("/api/imports/rollback", { importId: committed.payload.importId }, { database: faulty.db });
  assert.equal(faulty.state.fired, true);
  assert.notEqual(rollback.status, 200);
  assertSameDatabase(await dumpDatabase(db), before);
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  const [split] = await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.notEqual(split.linked_transaction_id, null);
});

// The tap changes between the commit's reads and its batch (an edit saved in
// another tab): the guarded removal skips it, and so must everything that
// moves with it. The tap keeps its split, category and note; the bank's
// charge imports as a plain new row.
test("a tap edited between the commit's reads and its batch keeps its split: nothing moves without the removal", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId, preview } = await tapAndPreview(api, db);
  let edited = false;
  const racing = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return async (statements) => {
          if (!edited) {
            edited = true;
            await target.prepare("UPDATE transactions SET amount_minor = 4830 WHERE id = ?").bind(entryId).run();
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  const response = await commit(api, preview, { database: racing });
  assert.equal(edited, true);
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  assert.deepEqual(await rows(db, "SELECT amount_minor, note FROM transactions WHERE id = ?", entryId), [{ amount_minor: 4830, note: "Swim nappies" }]);
  assert.deepEqual(await rows(db, "SELECT linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [{ linked_transaction_id: entryId, total_amount_minor: 4820 }]);
  const [charge] = await rows(db, "SELECT note FROM transactions WHERE description = 'BABES N TOTS'");
  assert.equal(charge.note, null);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM import_charged_again_entries"), [{ n: 0 }]);
  assert.deepEqual(await rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'entry_replaced_by_bank_charge'"), [{ n: 0 }]);
});
