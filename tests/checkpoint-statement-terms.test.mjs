// Correcting a saved statement in the app (Settings > Accounts > Reconcile >
// Edit checkpoint): the minimum payment and the payment due date are saved
// with the rest of the checkpoint through POST /api/accounts/reconcile, read
// through limited-body, checked first (zero or more, a real date, this
// household's account), and written with their audit event in one batch.
// The answer carries what the checkpoint was before, and Undo
// (POST /api/accounts/checkpoints/restore) puts exactly that back. Real
// Worker, real local D1, demo household.
import assert from "node:assert/strict";
import test from "node:test";

import { addDays, addMonths } from "../src/domain/money-signals/format.ts";
import { readCheckpointTermsInput, readCheckpointSnapshot } from "../src/domain/checkpoint-edit.ts";
import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD = "acct-citi-rewards";
const MONTH = "2026-12";

async function readCheckpoint(db, accountId = CARD, month = MONTH) {
  const [row] = await rows(db, `
    SELECT statement_start_date, statement_end_date, statement_balance_minor, payment_due_date, minimum_payment_minor, note
    FROM account_balance_checkpoints WHERE account_id = ? AND checkpoint_month = ?
  `, accountId, month);
  return row ?? null;
}

// The statement as the import read it: a wrong minimum of 4,912.30.
async function saveImported(api) {
  const saved = await api("/api/accounts/reconcile", {
    accountId: CARD, checkpointMonth: MONTH, statementStartDate: "2026-11-13", statementEndDate: "2026-12-12",
    statementBalanceMinor: 84216, minimumPaymentMinor: 491230, paymentDueDate: "2027-01-05", note: ""
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  return saved.payload;
}

test("the input readers: kept when left out, nothing when cleared, refused when not a whole amount of zero or more or not a real date", () => {
  assert.deepEqual(readCheckpointTermsInput({}), { minimumPaymentMinor: undefined, paymentDueDate: undefined });
  assert.deepEqual(readCheckpointTermsInput({ minimumPaymentMinor: null, paymentDueDate: "" }), { minimumPaymentMinor: null, paymentDueDate: null });
  assert.deepEqual(readCheckpointTermsInput({ minimumPaymentMinor: 0, paymentDueDate: "2028-02-29" }), { minimumPaymentMinor: 0, paymentDueDate: "2028-02-29" });
  for (const minimumPaymentMinor of [-1, 12.5, "100", Number.NaN, Infinity, true, 1e13]) {
    assert.throws(() => readCheckpointTermsInput({ minimumPaymentMinor }), /minimum payment/i, String(minimumPaymentMinor));
  }
  for (const paymentDueDate of ["2027-02-30", "2027-13-01", "5 Jan 2027", "2027-1-5", 20270105]) {
    assert.throws(() => readCheckpointTermsInput({ paymentDueDate }), /payment due/i, String(paymentDueDate));
  }
  assert.equal(readCheckpointSnapshot(null), null);
  assert.throws(() => readCheckpointSnapshot({ statementBalanceMinor: "x" }), /could not be put back/);
  assert.throws(() => readCheckpointSnapshot({ statementBalanceMinor: 1, minimumPaymentMinor: -5 }), /minimum payment/i);
});

test("a corrected minimum and due date are saved, kept when left out, and cleared to no value", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const first = await saveImported(api);
  assert.equal(first.previous, null);

  const edited = await api("/api/accounts/reconcile", {
    accountId: CARD, checkpointMonth: MONTH, statementStartDate: "2026-11-13", statementEndDate: "2026-12-12",
    statementBalanceMinor: 84216, minimumPaymentMinor: 0, paymentDueDate: "2027-01-06", note: "Minimum fixed by hand"
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.payload));
  // What Undo needs: the checkpoint exactly as it was stored.
  assert.deepEqual(edited.payload.previous, {
    statementStartDate: "2026-11-13", statementEndDate: "2026-12-12", statementBalanceMinor: -84216,
    paymentDueDate: "2027-01-05", minimumPaymentMinor: 491230, note: null
  });
  assert.deepEqual(await readCheckpoint(db), {
    statement_start_date: "2026-11-13", statement_end_date: "2026-12-12", statement_balance_minor: -84216,
    payment_due_date: "2027-01-06", minimum_payment_minor: 0, note: "Minimum fixed by hand"
  });
  const [audit] = await rows(db, "SELECT entity_id, detail FROM audit_events WHERE action = 'checkpoint_saved' ORDER BY created_at DESC, rowid DESC LIMIT 1");
  assert.equal(audit.entity_id, CARD);
  assert.match(audit.detail, /minimum payment \$4,912\.30 -> \$0\.00/);
  assert.match(audit.detail, /payment due 2027-01-05 -> 2027-01-06/);

  // Settings shows the saved minimum of 0, not nothing.
  const settings = await api("/api/settings-page");
  const card = settings.payload.settingsPage.accounts.find((account) => account.id === CARD);
  const checkpoint = card.checkpointHistory.find((item) => item.month === MONTH);
  assert.equal(checkpoint.minimumPaymentMinor, 0);
  assert.equal(checkpoint.paymentDueDate, "2027-01-06");

  // An older client that does not send the two fields keeps them.
  const older = await api("/api/accounts/reconcile", { accountId: CARD, checkpointMonth: MONTH, statementBalanceMinor: 84216, note: "Older client" });
  assert.equal(older.status, 200);
  assert.deepEqual([(await readCheckpoint(db)).minimum_payment_minor, (await readCheckpoint(db)).payment_due_date], [0, "2027-01-06"]);

  // Negative: a cleared field saves no value (NULL), not 0 or the old value.
  const cleared = await api("/api/accounts/reconcile", {
    accountId: CARD, checkpointMonth: MONTH, statementBalanceMinor: 84216, minimumPaymentMinor: null, paymentDueDate: null
  });
  assert.equal(cleared.status, 200);
  const row = await readCheckpoint(db);
  assert.equal(row.minimum_payment_minor, null);
  assert.equal(row.payment_due_date, null);
});

test("refused: a negative or broken minimum, a date that is not real, another household's or unknown account; nothing is written", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await saveImported(api);
  const before = await dumpDatabase(db);
  const base = { accountId: CARD, checkpointMonth: MONTH, statementBalanceMinor: 84216 };
  for (const [body, message] of [
    [{ ...base, minimumPaymentMinor: -100 }, /minimum payment/i],
    [{ ...base, minimumPaymentMinor: "abc" }, /minimum payment/i],
    [{ ...base, paymentDueDate: "2027-02-30" }, /payment due/i],
    [{ ...base, checkpointMonth: "December" }, /statement month/i],
    [{ ...base, accountId: "acct-not-here" }, /Unknown account/]
  ]) {
    const refused = await api("/api/accounts/reconcile", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal(refused.payload.ok, false);
    assert.match(refused.payload.error, message);
  }
  // Another household's account is unknown here.
  await db.prepare("INSERT INTO households (id, name) VALUES ('household-other', 'Other')").run();
  await db.prepare("UPDATE accounts SET household_id = 'household-other' WHERE id = 'acct-uob-lady'").run();
  const afterMove = await dumpDatabase(db);
  const other = await api("/api/accounts/reconcile", { ...base, accountId: "acct-uob-lady" });
  assert.equal(other.status, 400);
  assert.match(other.payload.error, /Unknown account/);
  assertSameDatabase(await dumpDatabase(db), afterMove);
  await db.prepare("UPDATE accounts SET household_id = (SELECT household_id FROM accounts WHERE id = ?) WHERE id = 'acct-uob-lady'").bind(CARD).run();
  await db.prepare("DELETE FROM households WHERE id = 'household-other'").run();
  assertSameDatabase(await dumpDatabase(db), before);
});

test("the body is read through limited-body: an oversized body is 413 and not JSON is 400, with nothing written", async (t) => {
  const { fetch, db } = await openSeededDatabase(t, template);
  const before = await dumpDatabase(db);
  const huge = await fetch("/api/accounts/reconcile", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: CARD, checkpointMonth: MONTH, statementBalanceMinor: 1, note: "x".repeat(70 * 1024) })
  });
  assert.equal(huge.status, 413);
  const broken = await fetch("/api/accounts/reconcile", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
  assert.equal(broken.status, 400);
  const restoreBroken = await fetch("/api/accounts/checkpoints/restore", { method: "POST", headers: { "content-type": "application/json" }, body: "[]" });
  assert.equal(restoreBroken.status, 400);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("Undo puts the checkpoint back exactly, minimum and due date included; Undo of a new checkpoint takes it away", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await saveImported(api);
  const asImported = await readCheckpoint(db);
  const edited = await api("/api/accounts/reconcile", {
    accountId: CARD, checkpointMonth: MONTH, statementStartDate: "2026-11-14", statementEndDate: "2026-12-13",
    statementBalanceMinor: 90000, minimumPaymentMinor: 0, paymentDueDate: null, note: "By hand"
  });
  assert.equal(edited.status, 200);
  const undone = await api("/api/accounts/checkpoints/restore", { accountId: CARD, checkpointMonth: MONTH, previous: edited.payload.previous });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal(undone.payload.restored, true);
  assert.deepEqual(await readCheckpoint(db), asImported);
  const [audit] = await rows(db, "SELECT detail FROM audit_events WHERE action = 'checkpoint_restored'");
  assert.match(audit.detail, /2026-12 statement checkpoint put back/);

  // A checkpoint that did not exist before the save: Undo removes it.
  const fresh = await api("/api/accounts/reconcile", { accountId: CARD, checkpointMonth: "2027-01", statementBalanceMinor: 100 });
  assert.equal(fresh.payload.previous, null);
  const removed = await api("/api/accounts/checkpoints/restore", { accountId: CARD, checkpointMonth: "2027-01", previous: null });
  assert.equal(removed.status, 200);
  assert.equal(await readCheckpoint(db, CARD, "2027-01"), null);

  // Negative: a broken snapshot or another account is refused, and changes nothing.
  const before = await dumpDatabase(db);
  for (const body of [
    { accountId: CARD, checkpointMonth: MONTH, previous: { statementBalanceMinor: 1, paymentDueDate: "2027-02-30" } },
    { accountId: CARD, checkpointMonth: MONTH, previous: { statementBalanceMinor: "lots" } },
    { accountId: CARD, checkpointMonth: MONTH },
    { accountId: "acct-not-here", checkpointMonth: MONTH, previous: null }
  ]) {
    const refused = await api("/api/accounts/checkpoints/restore", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
  }
  assertSameDatabase(await dumpDatabase(db), before);
});

test("a reader shows the edited values: the card bill reminder follows the corrected due date and minimum", async (t) => {
  const today = "2026-10-20";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(`${today}T04:00:00Z`) });
  const { api, fetch } = await openSeededDatabase(t, template);
  // A card of its own, so no demo statement or payment is in the way.
  const created = await api("/api/accounts/create", { name: "Test Visa", institution: "UOB", kind: "credit_card", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce" });
  assert.equal(created.status, 200, JSON.stringify(created.payload));
  const visa = created.payload.accountId;
  const lastMonth = addMonths(today.slice(0, 7), -1);
  const statement = { accountId: visa, checkpointMonth: lastMonth, statementEndDate: addDays(today, -20), statementBalanceMinor: 52773 };
  const cardBill = async () => {
    const response = await fetch("/api/reminders?view=household");
    assert.equal(response.status, 200);
    return (await response.json()).reminders.find((reminder) => reminder.kind === "card_bill" && reminder.accountId === visa) ?? null;
  };

  // Read as due in 3 days: the bill shows that day.
  await api("/api/accounts/reconcile", { ...statement, paymentDueDate: addDays(today, 3), minimumPaymentMinor: 491230 });
  assert.equal((await cardBill())?.dueDate, addDays(today, 3));

  // Corrected to 5 days ago: the bill shows the corrected day, overdue, since less than the minimum is paid.
  await api("/api/accounts/reconcile", { ...statement, paymentDueDate: addDays(today, -5), minimumPaymentMinor: 491230 });
  const overdue = await cardBill();
  assert.deepEqual([overdue?.dueDate, overdue?.daysUntilDue], [addDays(today, -5), -5]);

  // The minimum corrected to 0: nothing was required by the due date, so no overdue bill.
  await api("/api/accounts/reconcile", { ...statement, paymentDueDate: addDays(today, -5), minimumPaymentMinor: 0 });
  assert.equal(await cardBill(), null);

  // Cleared due date: no bill at all (the reminder needs a due date).
  await api("/api/accounts/reconcile", { ...statement, paymentDueDate: null, minimumPaymentMinor: null });
  assert.equal(await cardBill(), null);
});
