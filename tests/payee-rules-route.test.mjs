// "Say what this is" and "Who you pay" through the real Worker and a real
// local D1 (DOMAIN.md "Payee Rule"; docs/flows/check-flow.md "Say what this
// is"): the Check card's payments are filed as the person said, later
// payments from the same account with the same bank words are filed the same
// way in an import preview, and the remembered list can be changed and
// forgotten without touching entries. Dates are relative to today.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, dumpDatabase, assertSameDatabase, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { JOYCE_CARD, SAVINGS, daysAgo, insertEntry } from "./support/ledger-checkup-seed.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const KOPI = "FAST PAYMENT via PayNow-UEN to KOPI CORNER PTE LTD";

async function seedKopi(db, { account = SAVINGS, description = KOPI, amountMinor = 1840, count = 4, firstDaysAgo = 30 } = {}) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(await insertEntry(db, { account, date: daysAgo(firstDaysAgo + index * 7), amountMinor, type: "transfer", direction: "out", description }));
  }
  return ids;
}

async function unmatchedSeries(api, entryId) {
  const { payload } = await api("/api/ledger-checkup");
  return payload.findings.find((item) => item.kind === "unmatched_transfer" && item.tier === "note" && item.fix?.path.includes(entryId)) ?? null;
}

async function entry(db, id) {
  const [row] = await rows(db, `
    SELECT t.entry_type, t.transfer_direction, t.amount_minor, t.transaction_date, t.description, t.transfer_review_dismissed_at, c.name AS category_name
    FROM transactions AS t LEFT JOIN categories AS c ON c.id = t.category_id WHERE t.id = ?`, id);
  return row;
}

test("the sheet reads the Check card's payments: name, account, owner, bank words and whether later ones can be matched", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db);
  const card = await unmatchedSeries(api, ids[0]);
  assert.ok(card, "the four payments are one Check card");
  assert.match(card.fix.path, new RegExp(`editing_entry=${ids[0]}`), "the card opens on the latest one");

  const { status, payload } = await api(`/api/payee-rules/series?entryId=${ids[0]}`);
  assert.equal(status, 200, JSON.stringify(payload));
  assert.deepEqual(payload.entryIds, ids);
  assert.equal(payload.name, "Kopi Corner");
  assert.equal(payload.bankWords, KOPI);
  assert.equal(payload.quality, "ok");
  assert.equal(payload.latestDate, daysAgo(30));
  assert.equal(payload.accountId, SAVINGS);
  assert.ok(payload.accountName);
  assert.equal(payload.rule, null);

  // Any of the card's payments finds the same card; one on no card does not.
  assert.deepEqual((await api(`/api/payee-rules/series?entryId=${ids[3]}`)).payload.entryIds, ids);
  const missing = await api("/api/payee-rules/series?entryId=txn-not-there");
  assert.equal(missing.status, 404);
  assert.equal(missing.payload.reason, "changed");
});

test("Spending files every payment on the card in the chosen category, keeps the bank's facts, and remembers later ones", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db);
  const before = await Promise.all(ids.map((id) => entry(db, id)));

  const saved = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "spending", categoryName: "Food & Drinks", remember: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  assert.equal(saved.payload.changedCount, 4);
  assert.equal(saved.payload.remembered, true);

  for (const [index, id] of ids.entries()) {
    const after = await entry(db, id);
    assert.equal(after.entry_type, "expense");
    assert.equal(after.transfer_direction, null);
    assert.equal(after.category_name, "Food & Drinks");
    // The bank's date, amount and words stay as they are.
    assert.deepEqual([after.amount_minor, after.transaction_date, after.description], [before[index].amount_minor, before[index].transaction_date, before[index].description]);
  }
  assert.equal(await unmatchedSeries(api, ids[0]), null, "the card is gone from Check my books");

  const { payload } = await api("/api/payee-rules");
  assert.equal(payload.available, true);
  assert.equal(payload.rules.length, 1);
  const [rule] = payload.rules;
  assert.deepEqual({ name: rule.name, bankWords: rule.bankWords, answer: rule.answer, categoryName: rule.categoryName }, { name: "Kopi Corner", bankWords: KOPI, answer: "spending", categoryName: "Food & Drinks" });
  assert.ok(rule.accountName);

  const [audit] = await rows(db, "SELECT entity_type, action, detail FROM audit_events WHERE action = 'payee_answer_saved'");
  assert.equal(audit.detail, "Filed 4 payments to Kopi Corner as spending on Food & Drinks. Later payments are filed the same way.");
  assert.doesNotMatch(audit.detail, /1840|18\.40|acct-/, "the audit line is plain words, no ids or amounts");
});

test("a save is refused, and nothing changes, when the card changed, the answer is unknown, or Spending names no spending category", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db);
  await api("/api/ledger-checkup");
  const before = await dumpDatabase(db);

  const stale = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids.slice(0, 3), answer: "investing", remember: true });
  assert.equal(stale.status, 409);
  assert.equal(stale.payload.error, "These payments changed since you looked. Check again.");
  const extra = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: [...ids, "txn-other"], answer: "investing", remember: true });
  assert.equal(extra.status, 409);
  const unknown = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "income", remember: true });
  assert.equal(unknown.status, 400);
  const notSpending = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "spending", categoryName: "Transfer", remember: true });
  assert.equal(notSpending.status, 400);
  assert.equal(notSpending.payload.error, "Choose a spending category.");
  const noCategory = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "spending", remember: true });
  assert.equal(noCategory.status, 400);

  assertSameDatabase(await dumpDatabase(db), before);
});

test("a name the bank hides part of changes only the payments shown, never a rule, whatever was sent", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db, { description: "FAST PAYMENT via PayNow-Mobile to TAN ** LI**", amountMinor: 5000, count: 2 });
  const series = (await api(`/api/payee-rules/series?entryId=${ids[0]}`)).payload;
  assert.equal(series.quality, "masked");
  assert.equal(series.name, "Tan Li");

  const saved = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "spending", categoryName: "Groceries", remember: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  assert.equal(saved.payload.remembered, false);
  assert.equal((await entry(db, ids[1])).category_name, "Groceries");
  assert.deepEqual((await api("/api/payee-rules")).payload.rules, []);
  assert.equal((await rows(db, "SELECT detail FROM audit_events WHERE action = 'payee_answer_saved'"))[0].detail, "Filed 2 payments to Tan Li as spending on Groceries.");
});

test("Another card or account of yours stays a transfer, leaves Check, and later ones from that account are not asked about again", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db, { description: "BILL PAYMENT HB PLATINUM CARD", amountMinor: 21_235, count: 1 });
  const saved = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "own_account", remember: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  const after = await entry(db, ids[0]);
  assert.deepEqual([after.entry_type, after.transfer_direction, after.category_name], ["transfer", "out", "Transfer"]);
  assert.ok(after.transfer_review_dismissed_at, "it leaves Settings' unresolved transfers too");
  assert.equal(await unmatchedSeries(api, ids[0]), null);

  // A later bill payment from the same account, with the same words but a
  // new amount and reference, is not a problem; from another account it is.
  const later = await insertEntry(db, { account: SAVINGS, date: daysAgo(10), amountMinor: 30_000, type: "transfer", direction: "out", description: "BILL PAYMENT HB PLATINUM CARD 20261103" });
  const elsewhere = await insertEntry(db, { account: JOYCE_CARD, date: daysAgo(10), amountMinor: 30_100, type: "transfer", direction: "out", description: "BILL PAYMENT HB PLATINUM CARD" });
  assert.equal(await unmatchedSeries(api, later), null);
  assert.ok(await unmatchedSeries(api, elsewhere));
});

test("an import preview files later payments from the same account as before, and leaves other accounts, money in and changed rows alone", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db);
  await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "spending", categoryName: "Food & Drinks", remember: true });
  const [account] = await rows(db, "SELECT account_name FROM accounts WHERE id = ?", SAVINGS);
  const [other] = await rows(db, "SELECT account_name FROM accounts WHERE id = ?", JOYCE_CARD);

  const preview = async (rawRows) => {
    const { status, payload } = await api("/api/imports/preview", { sourceLabel: "Bank file", sourceType: "csv", rows: rawRows, ownershipType: "direct" });
    assert.equal(status, 200, JSON.stringify(payload).slice(0, 400));
    return payload.preview.previewRows;
  };
  const rowsOut = await preview([
    { date: daysAgo(2), description: `${KOPI} 20261124`, expense: "18.40", account: account.account_name, type: "transfer" },
    { date: daysAgo(2), description: KOPI, expense: "21.10", account: other.account_name, type: "transfer" },
    { date: daysAgo(3), description: KOPI, income: "5.00", account: account.account_name, type: "transfer" },
    { date: daysAgo(3), description: "NTUC FAIRPRICE TAMPINES", expense: "64.25", account: account.account_name, category: "Groceries" }
  ]);
  const [filed, otherAccount, moneyIn, groceries] = rowsOut;
  assert.equal(filed.entryType, "expense");
  assert.equal(filed.categoryName, "Food & Drinks");
  assert.equal(filed.transferDirection, undefined);
  assert.deepEqual(filed.filedAsBefore, { name: "Kopi Corner", answer: "spending", entryType: "expense", categoryName: "Food & Drinks" });
  assert.equal(otherAccount.entryType, "transfer");
  assert.equal(otherAccount.filedAsBefore, undefined);
  assert.equal(moneyIn.filedAsBefore, undefined);
  assert.equal(moneyIn.entryType, "transfer");
  assert.equal(groceries.filedAsBefore, undefined);

  // Read again: a row still filed that way keeps its cue; one the person
  // changed is theirs.
  const again = await preview([
    { date: filed.date, description: filed.description, expense: "18.40", account: account.account_name, type: "expense", category: "Food & Drinks", filedAsBefore: "1" },
    { date: filed.date, description: filed.description, expense: "18.40", account: account.account_name, type: "expense", category: "Groceries", filedAsBefore: "1" }
  ]);
  assert.equal(again[0].filedAsBefore?.name, "Kopi Corner");
  assert.equal(again[1].filedAsBefore, undefined);
  assert.equal(again[1].categoryName, "Groceries");
});

test("Who you pay: change and forget a rule; entries are never changed", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seedKopi(db);
  await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "spending", categoryName: "Food & Drinks", remember: true });
  const [rule] = (await api("/api/payee-rules")).payload.rules;
  const entriesBefore = await rows(db, "SELECT * FROM transactions ORDER BY id");

  const changed = await api("/api/payee-rules/update", { id: rule.id, answer: "investing" });
  assert.equal(changed.status, 200, JSON.stringify(changed.payload));
  const [now] = (await api("/api/payee-rules")).payload.rules;
  assert.deepEqual([now.answer, now.categoryName], ["investing", null]);
  const badChange = await api("/api/payee-rules/update", { id: rule.id, answer: "spending", categoryName: "Transfer" });
  assert.equal(badChange.status, 400);
  assert.equal((await api("/api/payee-rules/update", { id: "payee-gone", answer: "investing" })).status, 400);

  const forgot = await api("/api/payee-rules/forget", { id: rule.id });
  assert.equal(forgot.status, 200);
  assert.deepEqual((await api("/api/payee-rules")).payload.rules, []);
  assert.equal((await api("/api/payee-rules/forget", { id: rule.id })).status, 400, "forgetting twice is refused");
  assert.deepEqual(await rows(db, "SELECT * FROM transactions ORDER BY id"), entriesBefore);
  const actions = (await rows(db, "SELECT action, detail FROM audit_events WHERE entity_type = 'payee_rule' ORDER BY rowid")).map((row) => row.detail);
  assert.deepEqual(actions.slice(1), [
    "Later payments to Kopi Corner are now filed as investing.",
    "Forgot what later payments to Kopi Corner are. Entries were not changed."
  ]);
});

test("with no payee_rules table the feature is off: nothing is remembered, Check, the sheet and imports still work", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await db.prepare("DROP TABLE payee_rules").run();
  const ids = await seedKopi(db);
  assert.ok(await unmatchedSeries(api, ids[0]));
  const { payload } = await api("/api/payee-rules");
  assert.deepEqual([payload.ok, payload.available, payload.rules], [true, false, []]);
  assert.equal((await api(`/api/payee-rules/series?entryId=${ids[0]}`)).payload.name, "Kopi Corner");
  const saved = await api("/api/payee-rules/save", { entryId: ids[0], entryIds: ids, answer: "investing", remember: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  assert.equal(saved.payload.remembered, false);
  assert.equal((await entry(db, ids[0])).category_name, "Investments");
});
