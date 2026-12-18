// GET /api/reminders through the real Worker and a real local D1 seeded with
// the demo household. The route only reads (the whole database is identical
// before and after) and gives each view the reminders its fixed rules raise
// from the household's statements, card payments, Splits, charges and month.
// Dates are relative to the household's today.
import assert from "node:assert/strict";
import test from "node:test";

import { addDays, addMonths } from "../src/domain/money-signals/format.ts";
import {
  assertSameDatabase,
  createEntry,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";
import { buildRemindersDto } from "../src/domain/pages/reminders.ts";

let onTemplate;
test.before(async () => {
  onTemplate = await createSeededTemplate();
});
test.after(async () => {
  await onTemplate?.dispose();
});

const TIM = "person-tim";
const JOYCE = "person-joyce";
// A fixed mid-month day, pinned in each test that reads it (pinClock): the
// month-close and statement-missing rules give different cards early in a month.
const today = "2026-10-20";
const thisMonth = today.slice(0, 7);
const lastMonth = addMonths(thisMonth, -1);

async function getReminders(fetch, view) {
  const response = await fetch(`/api/reminders?view=${view}`);
  assert.equal(response.status, 200, await response.clone().text());
  return { payload: await response.json(), serverTiming: response.headers.get("server-timing") ?? "" };
}

// A statement checkpoint straight into the table: the reminders only read it.
async function addStatement(db, accountId, month, { endDate, balanceMinor = 0, dueDate = null, minimumMinor = null }) {
  const [household] = await rows(db, "SELECT id FROM households LIMIT 1");
  await db.prepare(`
    INSERT INTO account_balance_checkpoints (
      id, household_id, account_id, checkpoint_month, statement_end_date, statement_balance_minor, payment_due_date, minimum_payment_minor
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(`cp-${accountId}-${month}`, household.id, accountId, month, endDate, balanceMinor, dueDate, minimumMinor).run();
}

// A household with no statements, settle-ups or subscription charges of the
// demo's own, so each test builds exactly the facts it asserts on.
async function setUpHousehold({ db, api }) {
  await db.prepare("DELETE FROM account_balance_checkpoints").run();
  // The demo's own open Splits records would raise group reminders of their own.
  await db.prepare("UPDATE split_expenses SET deleted_at = CURRENT_TIMESTAMP").run();
  await db.prepare("UPDATE split_settlements SET deleted_at = CURRENT_TIMESTAMP").run();
  for (const [personId, name] of [[TIM, "Ethan"], [JOYCE, "Serene"]]) {
    const renamed = await api("/api/people/update", { personId, name });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.payload));
  }
  const ids = {};
  for (const account of [
    { name: "Serene Visa", institution: "UOB", kind: "credit_card", ownerPersonId: JOYCE },
    { name: "Ethan Visa", institution: "OCBC", kind: "credit_card", ownerPersonId: TIM },
    { name: "Serene DBS Account", institution: "DBS", kind: "bank", ownerPersonId: JOYCE }
  ]) {
    const created = await api("/api/accounts/create", { currency: "SGD", openingBalanceMinor: 0, ...account });
    assert.equal(created.status, 200, JSON.stringify(created.payload));
    ids[account.name] = created.payload.accountId;
  }
  return ids;
}

test("the route answers only GET and says nothing for a household with nothing coming up", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  await setUpHousehold({ db, api });
  const post = await fetch("/api/reminders", { method: "POST", body: "{}" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET");
  const { payload } = await getReminders(fetch, "household");
  assert.deepEqual(payload, { viewId: "household", today, reminders: [], waitingOnBankCount: 0 });
});

test("each view gets the reminders its rules raise, in order, and reading changes nothing", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  const ids = await setUpHousehold({ db, api });

  // Serene's Visa: a bill due in 3 days, nothing paid to it. Ethan's: due in 5.
  await addStatement(db, ids["Serene Visa"], lastMonth, { endDate: addDays(today, -12), balanceMinor: -52773, dueDate: addDays(today, 3) });
  await addStatement(db, ids["Ethan Visa"], lastMonth, { endDate: addDays(today, -12), balanceMinor: -21000, dueDate: addDays(today, 5) });
  // Her DBS statements closed on the 28th; two months ago's is the latest, so last month's is late.
  await addStatement(db, ids["Serene DBS Account"], addMonths(thisMonth, -3), { endDate: `${addMonths(thisMonth, -3)}-28` });
  await addStatement(db, ids["Serene DBS Account"], addMonths(thisMonth, -2), { endDate: `${addMonths(thisMonth, -2)}-28` });

  // An open settle-up from Serene to Ethan, dated 36 days ago.
  const expense = await api("/api/splits/expenses/create", {
    groupId: null, date: addDays(today, -40), description: "Anniversary dinner", categoryName: "Food & Drinks",
    payerPersonName: "Ethan", amountMinor: 200000, splitAmountMinor: 100000, currency: "SGD", paymentMethod: "cash", paymentStatus: "recorded"
  });
  assert.equal(expense.status, 200, JSON.stringify(expense.payload));
  const settleUp = await api("/api/splits/checkpoints/create", { viewerPersonId: JOYCE, date: addDays(today, -36), currency: "SGD" });
  assert.equal(settleUp.status, 200, JSON.stringify(settleUp.payload));
  const [checkpoint] = await rows(db, "SELECT id, from_person_id, amount_minor FROM split_settlement_checkpoints WHERE id = ?", settleUp.payload.checkpointId);

  // Spotify: 1598 for three months, then 1798 this month, on Serene's account.
  for (const [offset, amountMinor] of [[-3, 1598], [-2, 1598], [-1, 1598], [0, 1798]]) {
    await createEntry(api, {
      date: `${addMonths(thisMonth, offset)}-01`, description: "SPOTIFY P3A1B2C3D4", accountName: "Serene Visa",
      categoryName: "Entertainment", amountMinor, ownerName: "Serene"
    });
  }

  await getReminders(fetch, JOYCE);
  const before = await dumpDatabase(db);
  const serene = await getReminders(fetch, JOYCE);
  const household = await getReminders(fetch, "household");
  const ethan = await getReminders(fetch, TIM);
  assertSameDatabase(await dumpDatabase(db), before);

  assert.match(serene.serverTiming, /^app;dur=/);
  assert.equal(serene.payload.viewId, JOYCE);
  assert.equal(serene.payload.today, today);
  const summary = (reminder) => `${reminder.kind}:${reminder.accountName ?? reminder.payeeName ?? reminder.variant}`;
  assert.deepEqual(serene.payload.reminders.map(summary), [
    "card_bill:Serene Visa",
    "statement_missing:Serene DBS Account",
    "splits_waiting:settle_up",
    "price_change:Spotify"
  ]);

  const [bill, missing, splits, price] = serene.payload.reminders;
  assert.deepEqual(bill, {
    key: `card_bill:${ids["Serene Visa"]}:${lastMonth}`,
    kind: "card_bill",
    accountId: ids["Serene Visa"],
    accountName: "Serene Visa",
    statementMonth: lastMonth,
    dueDate: addDays(today, 3),
    daysUntilDue: 3,
    leftMinor: 52773,
    paidMinor: 0,
    currency: "SGD"
  });
  assert.equal(missing.statementMonth, addMonths(thisMonth, -1));
  assert.equal(missing.expectedOn, `${addMonths(thisMonth, -1)}-28`);
  assert.equal(splits.direction, checkpoint.from_person_id === JOYCE ? "you_owe" : "owed_to_you");
  assert.equal(splits.amountMinor, checkpoint.amount_minor);
  assert.equal(splits.weeks, 5);
  assert.deepEqual([price.fromMinor, price.toMinor, price.priorChargeCount, price.firstNewChargeDate], [1598, 1798, 3, `${thisMonth}-01`]);

  // The household sees Ethan's card too (the soonest bill first is Serene's, then his), and Splits between them.
  assert.deepEqual(household.payload.reminders.map(summary), [
    "card_bill:Serene Visa",
    "card_bill:Ethan Visa",
    "statement_missing:Serene DBS Account",
    "splits_waiting:settle_up",
    "price_change:Spotify"
  ]);
  assert.equal(household.payload.reminders.find((reminder) => reminder.kind === "splits_waiting").direction, "between");
  // Ethan's own view: his card, but not Serene's account, statement or Spotify. His only
  // statement account has last month's statement, but the month's only leftover is the
  // settle-up, which its own Splits reminder says: one card per subject, so the month's
  // card has no rows of its own and names that reminder (shown only where it was put away).
  assert.deepEqual(ethan.payload.reminders.map(summary), ["card_bill:Ethan Visa", "month_close:undefined", "splits_waiting:settle_up"]);
  const ethanClose = ethan.payload.reminders[1];
  assert.deepEqual([ethanClose.checks, ethanClose.coveredBy, ethanClose.coveredSplitsCount], [[], [ethan.payload.reminders[2].key], 1]);
});

test("a payment into the card since the statement clears its bill, and an imported statement clears the missing one", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  const ids = await setUpHousehold({ db, api });
  await addStatement(db, ids["Serene Visa"], lastMonth, { endDate: addDays(today, -12), balanceMinor: -52773, dueDate: addDays(today, 3) });
  await addStatement(db, ids["Serene DBS Account"], addMonths(thisMonth, -3), { endDate: `${addMonths(thisMonth, -3)}-28` });
  await addStatement(db, ids["Serene DBS Account"], addMonths(thisMonth, -2), { endDate: `${addMonths(thisMonth, -2)}-28` });
  const before = (await getReminders(fetch, JOYCE)).payload.reminders.map((reminder) => reminder.kind);
  assert.deepEqual(before, ["card_bill", "statement_missing"]);

  await createEntry(api, {
    date: addDays(today, -2), description: "PAYMENT - THANK YOU", accountName: "Serene Visa", categoryName: "Transfer",
    amountMinor: 52773, entryType: "transfer", transferDirection: "in", ownerName: "Serene"
  });
  await addStatement(db, ids["Serene DBS Account"], addMonths(thisMonth, -1), { endDate: `${addMonths(thisMonth, -1)}-28` });
  const after = (await getReminders(fetch, JOYCE)).payload.reminders;
  // Nothing left to pay or import: only last month's checklist (both accounts now have its statement).
  assert.deepEqual(after.map((reminder) => reminder.kind), ["month_close"]);
});

// ---------------------------------------------------------------------------
// To do (owner decision, 2026-12-18): the new kinds in the same answer.

// Another household's rows sit beside ours: none of them may ever count.
async function addOtherHousehold(db) {
  await db.prepare("INSERT OR IGNORE INTO households (id, name) VALUES ('household-other', 'Other household')").run();
  return "household-other";
}

async function addWaitingFile(db, householdId, id, { receivedAt, expiresAt = "2027-12-31T00:00:00.000Z", status = "waiting" }) {
  await db.prepare(`
    INSERT INTO waiting_files (id, household_id, file_name, file_kind, content_type, size_bytes, sha256, chunk_count, arrived_via, status, received_at, expires_at)
    VALUES (?, ?, ?, 'pdf', 'application/pdf', 10, ?, 0, 'shortcut', ?, ?, ?)
  `).bind(id, householdId, `${id}.pdf`, `sha-${id}`, status, receivedAt, expiresAt).run();
}

async function addSuggestion(db, householdId, id, pattern, sourceCount = 2) {
  const [category] = await rows(db, "SELECT id FROM categories WHERE name = 'Groceries' LIMIT 1");
  await db.prepare(`
    INSERT INTO category_match_rule_suggestions (id, household_id, pattern, category_id, source_count, sample_descriptions_json, status)
    VALUES (?, ?, ?, ?, ?, '[]', 'pending')
  `).bind(id, householdId, pattern, category.id, sourceCount).run();
}

test("To do: unlinked transfers, waiting files, split links and category suggestions come in the same answer, household-scoped", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  await setUpHousehold({ db, api });
  const [household] = await rows(db, "SELECT id FROM households LIMIT 1");
  const other = await addOtherHousehold(db);

  // The same $300 left Serene's DBS account and arrived on her Visa 10 days ago, not linked.
  const outId = await createEntry(api, {
    date: addDays(today, -10), description: "TRANSFER TO VISA", accountName: "Serene DBS Account", categoryName: "Transfer",
    amountMinor: 30000, entryType: "transfer", transferDirection: "out", ownerName: "Serene"
  });
  const inId = await createEntry(api, {
    date: addDays(today, -9), description: "PAYMENT RECEIVED", accountName: "Serene Visa", categoryName: "Transfer",
    amountMinor: 30000, entryType: "transfer", transferDirection: "in", ownerName: "Serene"
  });

  // Two bank files waiting (one sent yesterday evening, household time), one
  // already imported, one past its 30 days, and one of another household's.
  await addWaitingFile(db, household.id, "wf-old", { receivedAt: `${addDays(today, -3)}T02:00:00.000Z` });
  await addWaitingFile(db, household.id, "wf-new", { receivedAt: `${addDays(today, -1)}T12:30:00.000Z` });
  await addWaitingFile(db, household.id, "wf-done", { receivedAt: `${today}T01:00:00.000Z`, status: "imported" });
  await addWaitingFile(db, household.id, "wf-expired", { receivedAt: `${addDays(today, -40)}T01:00:00.000Z`, expiresAt: `${addDays(today, -10)}T01:00:00.000Z` });
  await addWaitingFile(db, other, "wf-theirs", { receivedAt: `${today}T03:00:00.000Z` });

  // One suggestion waiting, one seen only once (Settings does not list it), and another household's.
  await addSuggestion(db, household.id, "sug-1", "TIONG BAHRU BAKERY");
  await addSuggestion(db, household.id, "sug-once", "COLD STORAGE", 1);
  await addSuggestion(db, other, "sug-theirs", "SHENG SIONG");

  // A split expense typed by hand for a bank row an import already brought in.
  const [bankRow] = await rows(db, `
    SELECT t.transaction_date, t.description, t.amount_minor FROM transactions AS t INNER JOIN imports AS i ON i.id = t.import_id
    WHERE i.status = 'completed' AND t.entry_type = 'expense' AND t.currency = 'SGD' ORDER BY t.transaction_date DESC LIMIT 1
  `);
  const expense = await api("/api/splits/expenses/create", {
    groupId: null, date: bankRow.transaction_date, description: bankRow.description, categoryName: "Food & Drinks",
    payerPersonName: "Serene", amountMinor: bankRow.amount_minor, splitAmountMinor: Math.round(bankRow.amount_minor / 2), currency: "SGD", paymentMethod: "card", paymentStatus: "recorded"
  });
  assert.equal(expense.status, 200, JSON.stringify(expense.payload));
  const splitsPage = await fetch(`/api/splits-page?view=household&month=${bankRow.transaction_date.slice(0, 7)}`).then((response) => response.json());
  const pageMatchIds = splitsPage.splitsPage.matches.map((match) => match.id);
  assert.ok(pageMatchIds.length >= 1, "the Splits page offers a possible link");

  const before = await dumpDatabase(db);
  const { payload } = await getReminders(fetch, "household");
  assertSameDatabase(await dumpDatabase(db), before);
  const byKind = Object.fromEntries(payload.reminders.map((reminder) => [reminder.kind, reminder]));
  assert.deepEqual(payload.reminders.map((reminder) => reminder.kind).filter((kind) => ["needs_fixing", "waiting_files", "split_links", "category_suggestions"].includes(kind)), [
    "needs_fixing", "waiting_files", "split_links", "category_suggestions"
  ]);

  const fixing = byKind.needs_fixing;
  const findingId = `unmatched_transfer:${[outId, inId].sort().join("+")}`;
  assert.equal(fixing.group, "transfers");
  assert.equal(fixing.count, 1);
  assert.equal(fixing.clearPairCount, 1);
  assert.deepEqual(fixing.findings.map((item) => item.id), [findingId]);
  assert.match(fixing.findings[0].evidenceKey, /^[0-9a-f]+$/);

  assert.deepEqual(byKind.waiting_files, { key: "waiting_files:wf-new", kind: "waiting_files", count: 2, newestDate: addDays(today, -1) });
  // The same count the Splits page shows, in the household view.
  assert.equal(byKind.split_links.count, pageMatchIds.length);
  assert.equal(byKind.category_suggestions.count, 1);
  assert.equal(payload.waitingOnBankCount, 0);

  // Person views: Serene's accounts carry the transfers; Ethan sees the
  // household's files and suggestions and the split he shares, never her transfers.
  const kindsFor = async (view) => (await getReminders(fetch, view)).payload.reminders.map((reminder) => reminder.kind)
    .filter((kind) => ["needs_fixing", "waiting_files", "split_links", "category_suggestions"].includes(kind));
  assert.deepEqual(await kindsFor(JOYCE), ["needs_fixing", "waiting_files", "split_links", "category_suggestions"]);
  assert.deepEqual(await kindsFor(TIM), ["waiting_files", "split_links", "category_suggestions"]);

  // "This is fine" through the check-up's own route takes the transfers card away.
  const dismissed = await api("/api/ledger-checkup/dismiss", fixing.findings[0]);
  assert.equal(dismissed.status, 200, JSON.stringify(dismissed.payload));
  const after = (await getReminders(fetch, "household")).payload.reminders;
  assert.equal(after.some((reminder) => reminder.kind === "needs_fixing"), false);
});

test("To do reads tolerate a household with no waiting files table: the rest still answers", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  await setUpHousehold({ db, api });
  const [household] = await rows(db, "SELECT id FROM households LIMIT 1");
  await addSuggestion(db, household.id, "sug-1", "TIONG BAHRU BAKERY");
  await db.prepare("DROP TABLE IF EXISTS waiting_file_chunks").run();
  await db.prepare("DROP TABLE waiting_files").run();
  const { payload } = await getReminders(fetch, "household");
  assert.deepEqual(payload.reminders.map((reminder) => reminder.kind), ["category_suggestions"]);
});

// Pairs of Serene's transfers (DBS out, Visa in, a day apart), each its own
// amount and 9 days from the next (inside the check-up's 800 days), so each is a clear pair.
async function addTransferPairs(api, count, { from = 10 } = {}) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const amountMinor = 10_000 + index * 137;
    const date = addDays(today, -(from + index * 9));
    const outId = await createEntry(api, {
      date, description: `TRANSFER ${index}`, accountName: "Serene DBS Account", categoryName: "Transfer",
      amountMinor, entryType: "transfer", transferDirection: "out", ownerName: "Serene"
    });
    const inId = await createEntry(api, {
      date: addDays(date, 1), description: `RECEIVED ${index}`, accountName: "Serene Visa", categoryName: "Transfer",
      amountMinor, entryType: "transfer", transferDirection: "in", ownerName: "Serene"
    });
    ids.push(`unmatched_transfer:${[outId, inId].sort().join("+")}`);
  }
  return ids;
}

test("Needs fixing counts every open transfer, past the report's 50 a kind and past what was marked fine, and agrees with Check my books and its clear pairs", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  await setUpHousehold({ db, api });
  // 30 newer pairs (marked fine below) and 40 older ones still open. Clear
  // pairs are one grouped line on Check my books (counted, not listed), so
  // their keys come from the To do card.
  const ids = await addTransferPairs(api, 70);
  const all = (await getReminders(fetch, "household")).payload.reminders.find((reminder) => reminder.kind === "needs_fixing");
  assert.equal(all.count, 70);
  for (const id of ids.slice(0, 30)) {
    const finding = all.findings.find((item) => item.id === id);
    assert.equal((await api("/api/ledger-checkup/dismiss", finding)).status, 200);
  }

  const card = (await getReminders(fetch, "household")).payload.reminders.find((reminder) => reminder.kind === "needs_fixing");
  const after = await fetch("/api/ledger-checkup?view=household").then((response) => response.json());
  const preview = await fetch("/api/ledger-checkup/clear-pairs?view=household").then((response) => response.json());
  assert.equal(card.count, 40);
  assert.equal(card.count, after.kindCounts.unmatched_transfer.high);
  assert.deepEqual(card.findings.map((item) => item.id).sort(), ids.slice(30).sort());
  // "Link all 40": the same pairs the dialog lists and links.
  assert.equal(card.clearPairCount, preview.total);
  assert.equal(card.clearPairCount, 40);

  // "This is fine" on all of them leaves nothing to come back as a new card.
  for (const finding of card.findings) {
    assert.equal((await api("/api/ledger-checkup/dismiss", finding)).status, 200);
  }
  assert.equal((await getReminders(fetch, "household")).payload.reminders.some((reminder) => reminder.kind === "needs_fixing"), false);
  const cleared = await fetch("/api/ledger-checkup?view=household").then((response) => response.json());
  assert.equal(cleared.kindCounts.unmatched_transfer?.high ?? 0, 0);
});

test("a This is fine made in To do hides the problem on Check my books, and one made on Check my books takes the To do card away", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  await setUpHousehold({ db, api });
  const [first, second] = await addTransferPairs(api, 2);
  // A purchase of the second pair's amount on a third card two days later
  // keeps that pair from being a clear pair, so Check my books lists it on
  // its own (it is still Needs fixing).
  await createEntry(api, {
    date: addDays(today, -10 - 9 + 2), description: "SOME SHOP", accountName: "Ethan Visa", categoryName: "Groceries",
    amountMinor: 10_000 + 137, ownerName: "Ethan"
  });

  // In To do: the card's own id and evidence key.
  const card = (await getReminders(fetch, "household")).payload.reminders.find((reminder) => reminder.kind === "needs_fixing");
  assert.deepEqual([card.count, card.clearPairCount], [2, 1]);
  const fromTodo = card.findings.find((item) => item.id === first);
  assert.equal((await api("/api/ledger-checkup/dismiss", fromTodo)).status, 200);
  const report = await fetch("/api/ledger-checkup?view=household&dismissed=1").then((response) => response.json());
  assert.equal(report.findings.find((finding) => finding.id === first)?.dismissed, true);
  assert.equal(report.findings.find((finding) => finding.id === first)?.evidenceKey, fromTodo.evidenceKey);

  // On Check my books: the report's own id and evidence key.
  const onCheck = report.findings.find((finding) => finding.id === second);
  assert.equal(onCheck.dismissed, false);
  assert.equal((await api("/api/ledger-checkup/dismiss", { id: onCheck.id, evidenceKey: onCheck.evidenceKey })).status, 200);
  assert.equal((await getReminders(fetch, "household")).payload.reminders.some((reminder) => reminder.kind === "needs_fixing"), false);
});

test("a failed To do read keeps the other reminders and says To do is incomplete; a failed waiting files read does too", async (t) => {
  pinClock(t, today);
  const { db, api } = await openSeededDatabase(t, onTemplate);
  const ids = await setUpHousehold({ db, api });
  const [household] = await rows(db, "SELECT id FROM households LIMIT 1");
  await addStatement(db, ids["Serene Visa"], lastMonth, { endDate: addDays(today, -12), balanceMinor: -52773, dueDate: addDays(today, 3) });
  await addSuggestion(db, household.id, "sug-1", "TIONG BAHRU BAKERY");

  const fine = await buildRemindersDto(db, "household", today);
  const kindsOf = (dto) => dto.reminders.map((reminder) => reminder.kind);
  assert.ok(kindsOf(fine).includes("card_bill") && kindsOf(fine).includes("category_suggestions"));
  assert.equal(fine.todoIncomplete, undefined);

  // The batch (its first statement is the check-up's transfer read) fails.
  const batchFails = failingStatement(db, /WITH unmatched AS/);
  const withoutTodo = await buildRemindersDto(batchFails.db, "household", today);
  assert.equal(batchFails.state.fired, true);
  assert.deepEqual(kindsOf(withoutTodo), kindsOf(fine).filter((kind) => kind !== "category_suggestions"));
  assert.equal(withoutTodo.todoIncomplete, true);

  // The waiting files read fails for another reason than a missing table: no throw.
  const filesFail = failingStatement(db, /FROM waiting_files/);
  const withoutFiles = await buildRemindersDto(filesFail.db, "household", today);
  assert.equal(filesFail.state.fired, true);
  assert.deepEqual(kindsOf(withoutFiles), kindsOf(fine));
  assert.equal(withoutFiles.todoIncomplete, true);
});

test("the scheduled check: a bank account whose recent statement can't cover a payment that repeats from it, through the real reads; a stale statement says nothing", async (t) => {
  pinClock(t, today);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  const ids = await setUpHousehold({ db, api });
  // Ifast takes $500 on the 25th; three months in a row, the last before the statement.
  for (const month of [addMonths(thisMonth, -3), addMonths(thisMonth, -2), addMonths(thisMonth, -1)]) {
    await createEntry(api, {
      date: `${month}-25`, description: "IBG GIRO IFAST FINANCIAL PL", accountName: "Serene DBS Account",
      categoryName: "Investments", amountMinor: 50_000, ownerName: "Serene"
    });
  }
  // The statement 10 days ago says $300 is in the account: the next $500 on the 25th won't fit.
  await addStatement(db, ids["Serene DBS Account"], thisMonth, { endDate: addDays(today, -10), balanceMinor: 30_000 });

  const kinds = async (view) => (await getReminders(fetch, view)).payload.reminders.filter((reminder) => reminder.kind === "scheduled_check");
  const [card] = await kinds(JOYCE);
  assert.deepEqual(card, {
    key: `scheduled_check:${ids["Serene DBS Account"]}:${thisMonth}-25`,
    kind: "scheduled_check",
    accountId: ids["Serene DBS Account"],
    accountName: "Serene DBS Account",
    currency: "SGD",
    statementEndDate: addDays(today, -10),
    shortMinor: 20_000,
    firstShortDate: `${thisMonth}-25`,
    payees: [card.payees[0]]
  });
  assert.match(card.payees[0], /Ifast/i);
  // Ethan's view does not see Serene's account.
  assert.deepEqual(await kinds(TIM), []);

  // A statement older than 40 days says nothing.
  await db.prepare("UPDATE account_balance_checkpoints SET statement_end_date = ? WHERE account_id = ?").bind(addDays(today, -45), ids["Serene DBS Account"]).run();
  assert.deepEqual(await kinds(JOYCE), []);
});

// The month-close rule depends on today: the last complete month, plus the one
// before it for 45 days after it ended. So the clock is pinned (the Worker runs
// in this process, so a mocked Date reaches it) and every month is worked out
// from the pinned day, never the real one.
function pinClock(t, isoDay) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(`${isoDay}T04:00:00Z`) });
  const pinnedMonth = isoDay.slice(0, 7);
  return { pinnedLast: addMonths(pinnedMonth, -1), pinnedBefore: addMonths(pinnedMonth, -2) };
}

async function seedStatements(t, isoDay) {
  const { pinnedLast, pinnedBefore } = pinClock(t, isoDay);
  const { db, api, fetch } = await openSeededDatabase(t, onTemplate);
  const ids = await setUpHousehold({ db, api });
  for (const name of ["Serene Visa", "Serene DBS Account"]) {
    await addStatement(db, ids[name], pinnedBefore, { endDate: `${pinnedBefore}-20` });
    await addStatement(db, ids[name], pinnedLast, { endDate: `${pinnedLast}-20` });
  }
  return { db, api, fetch, pinnedLast, pinnedBefore };
}

// Late in the month: the month before last ended more than 45 days ago, so the
// last complete month is the only card. Includes a year boundary.
for (const isoDay of ["2026-10-20", "2027-01-20"]) {
  test(`last month's leftovers once every statement is in: expenses in Other and unconfirmed estimates, never the note (on ${isoDay})`, async (t) => {
    const { db, api, fetch, pinnedLast } = await seedStatements(t, isoDay);
    // Two entries left in Other, one categorised.
    for (const [description, categoryName] of [["MYSTERY SHOP", "Other"], ["MYSTERY GIFT", "Other - Income"], ["FAIRPRICE", "Groceries"]]) {
      await createEntry(api, {
        date: `${pinnedLast}-10`, description, accountName: "Serene DBS Account", categoryName, amountMinor: 1250,
        entryType: categoryName === "Other - Income" ? "income" : "expense", ownerName: "Serene"
      });
    }

    // A foreign currency estimate the bank has not confirmed, on the categorised entry.
    await db.prepare("UPDATE transactions SET original_currency = 'IDR', bank_certification_status = 'provisional' WHERE description = 'FAIRPRICE'").run();
    // Another household's estimate in the same month never counts.
    await db.prepare("INSERT OR IGNORE INTO households (id, name) VALUES ('hh-other', 'Other household')").run();
    await db.prepare(`
      INSERT INTO transactions (id, household_id, account_id, transaction_date, description, amount_minor, entry_type, original_currency, bank_certification_status)
      SELECT 'other-household-estimate', 'hh-other', account_id, transaction_date, 'ELSEWHERE', amount_minor, 'expense', 'IDR', 'provisional'
      FROM transactions WHERE description = 'FAIRPRICE'
    `).run();

    const cards = (await getReminders(fetch, JOYCE)).payload.reminders;
    assert.deepEqual(cards.map((card) => [card.kind, card.month]), [["month_close", pinnedLast]]);
    const [card] = cards;
    assert.equal(card.allDone, false);
    // Only what is left: one expense in Other (money in under Other is not one) and one estimate.
    assert.deepEqual(card.checks.map((check) => [check.id, check.done, check.count]), [
      ["other", false, 1], ["estimates", false, 1]
    ]);

    // Ethan's view counts only his own entries and accounts: none of Serene's.
    const ethanCard = (await getReminders(fetch, TIM)).payload.reminders;
    assert.deepEqual(ethanCard, []);

    // Categorise the entry and let the statement confirm the estimate; no note is written.
    await db.prepare("UPDATE transactions SET category_id = (SELECT id FROM categories WHERE name = 'Groceries') WHERE description = 'MYSTERY SHOP'").run();
    await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE description = 'FAIRPRICE'").run();
    const [done] = (await getReminders(fetch, JOYCE)).payload.reminders;
    assert.deepEqual([done.kind, done.allDone, done.checks], ["month_close", true, []]);
  });
}

// Early in the month: the month before last ended 45 days ago or less, so its
// card still shows, oldest month first. Includes a year boundary.
for (const [isoDay, expectedMonths] of [
  ["2026-11-10", ["2026-09", "2026-10"]],
  ["2027-01-05", ["2026-11", "2026-12"]]
]) {
  test(`the month before last still shows for 45 days, oldest first (on ${isoDay})`, async (t) => {
    const { fetch, pinnedBefore, pinnedLast } = await seedStatements(t, isoDay);
    assert.deepEqual([pinnedBefore, pinnedLast], expectedMonths);
    const cards = (await getReminders(fetch, JOYCE)).payload.reminders;
    assert.deepEqual(cards.map((card) => [card.kind, card.month]), expectedMonths.map((month) => ["month_close", month]));
  });
}
