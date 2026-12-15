// "Not in any bank file" (DOMAIN.md "Not In Any Bank File"): the pure rule.
// An entry made by hand or by a tool, on an account whose saved statement
// covers its day and does not list it, is a heads-up; beside it, the one bank
// row of the same purchase on another account when there is exactly one.
import assert from "node:assert/strict";
import test from "node:test";

import { assessUnlistedEntries, detectUnlistedEntries, statementCovers } from "../src/domain/ledger-checkup/unlisted-entries.ts";
import { runLedgerCheckup } from "../src/domain/ledger-checkup/runner.ts";
import { checkupContext, emptyFacts } from "./support/ledger-checkup-facts.mjs";

const NOV = { accountId: "acct-ladys", start: "2026-10-16", end: "2026-11-15" };
const NOV_NEXT = { accountId: "acct-ladys", start: "2026-11-16", end: "2026-12-15" };
const OCBC_SEP = { accountId: "acct-joyce-bank", start: "2026-09-01", end: "2026-09-30" };

const entry = (overrides = {}) => ({
  id: "txn-sabai",
  accountId: "acct-ladys",
  date: "2026-11-01",
  description: "Sabai Sabai",
  amountMinor: 605,
  currency: "SGD",
  entryType: "expense",
  source: "apple_pay",
  ownerPersonId: "person-tim",
  categoryName: "Food & Drinks",
  splitPersonIds: ["person-tim", "person-joyce"],
  ...overrides
});

const bankRow = (overrides = {}) => ({
  id: "txn-bank-sabai",
  accountId: "acct-one",
  date: "2026-11-02",
  description: "SABAI SABAI",
  amountMinor: 605,
  currency: "SGD",
  entryType: "expense",
  transferGroupId: null,
  isBankRow: true,
  isPaired: false,
  isOpenProvisional: false,
  ...overrides
});

test("a statement covers an entry only when it also covers the days the bank takes to post it", () => {
  assert.equal(statementCovers([NOV], "acct-ladys", "2026-11-01"), true);
  // 12 Nov posts after the statement closed on 15 Nov: the next one is not in yet.
  assert.equal(statementCovers([NOV], "acct-ladys", "2026-11-12"), false);
  assert.equal(statementCovers([NOV, NOV_NEXT], "acct-ladys", "2026-11-12"), true);
  assert.equal(statementCovers([NOV], "acct-one", "2026-11-01"), false, "another account's statement says nothing");
  assert.equal(statementCovers([NOV], "acct-ladys", "2026-10-10"), false, "before the period");
});

test("the one bank row of the same purchase on another card is the candidate, with the words and the move the page shows", () => {
  const facts = { entries: [entry()], periods: [NOV], nearby: [bankRow()] };
  const findings = detectUnlistedEntries(facts, checkupContext());
  assert.equal(findings.length, 1);
  const [item] = findings;
  assert.equal(item.id, "unlisted_entry:txn-sabai");
  assert.equal(item.kind, "unlisted_entry");
  assert.equal(item.tier, "note");
  assert.equal(item.title, "Sabai Sabai · $6.05 · 1 Nov");
  assert.equal(item.summary, "UOB One Card's statement has $6.05 at SABAI SABAI on 2 Nov.");
  assert.deepEqual(item.evidence, [{ role: "fact", label: "Apple Pay, on UOB Lady's Card · Food & Drinks · split with Joyce", accountName: "UOB Lady's Card", date: "2026-11-01" }]);
  assert.deepEqual(item.unlisted, { entryId: "txn-sabai", description: "Sabai Sabai", date: "2026-11-01", bankEntryId: "txn-bank-sabai", bankAccountName: "UOB One Card" });
  assert.deepEqual(item.fix, { label: "Move to another card", path: "/entries?view=household&month=2026-11&editing_entry=txn-sabai" });
  assert.equal(item.amountMinor, 605);
  assert.deepEqual(item.personIds, ["person-tim"]);
});

test("with no bank row anywhere it says so, by source: by hand, Ask, another app", () => {
  const facts = {
    entries: [
      entry({ id: "txn-kopi", accountId: "acct-joyce-bank", date: "2026-09-02", description: "Kopi Tiam", amountMinor: 420, source: "by_hand", ownerPersonId: "person-joyce", splitPersonIds: [] }),
      entry({ id: "txn-ask", accountId: "acct-joyce-bank", date: "2026-09-03", description: "Lunch", amountMinor: 1200, source: "ask", categoryName: null, splitPersonIds: [] }),
      entry({ id: "txn-app", accountId: "acct-joyce-bank", date: "2026-09-04", description: "Grocer", amountMinor: 3300, source: "another_app", categoryName: null, splitPersonIds: [] })
    ],
    periods: [OCBC_SEP],
    nearby: []
  };
  const byId = new Map(detectUnlistedEntries(facts, checkupContext()).map((item) => [item.unlisted.entryId, item]));
  assert.equal(byId.get("txn-kopi").summary, "No other file lists $4.20 near that day.");
  assert.equal(byId.get("txn-kopi").evidence[0].label, "Added by hand, on OCBC 365 · Food & Drinks");
  assert.equal(byId.get("txn-kopi").unlisted.bankEntryId, null);
  assert.equal(byId.get("txn-ask").evidence[0].label, "Ask, on OCBC 365");
  assert.equal(byId.get("txn-app").evidence[0].label, "From another app, on OCBC 365");
});

test("no candidate when the bank row is not a clear one: two fit, another open entry could be it, it already took one in, or it is on the same card", () => {
  const run = (nearby) => assessUnlistedEntries({ entries: [entry()], periods: [NOV], nearby })[0];
  const two = run([bankRow(), bankRow({ id: "txn-bank-2", accountId: "acct-tim-bank" })]);
  assert.equal(two.candidate, null);
  assert.equal(two.ambiguous, true);
  const contested = run([bankRow(), bankRow({ id: "txn-open", accountId: "acct-one", isBankRow: false, isOpenProvisional: true, date: "2026-11-03" })]);
  assert.equal(contested.candidate, null, "an Apple Pay entry on One Card itself could be that row");
  assert.equal(contested.ambiguous, true);
  assert.equal(run([bankRow({ isPaired: true })]).candidate, null);
  assert.equal(run([bankRow({ isPaired: true })]).ambiguous, false);
  assert.equal(run([bankRow({ accountId: "acct-ladys" })]).candidate, null);
  assert.equal(run([bankRow({ date: "2026-11-05" })]).candidate, null, "4 days apart");
  assert.equal(run([bankRow({ date: "2026-10-29" })]).candidate?.id, "txn-bank-sabai", "3 days before");
  assert.equal(run([bankRow({ amountMinor: 606 })]).candidate, null);
  assert.equal(run([bankRow({ entryType: "income" })]).candidate, null);
  assert.equal(run([bankRow({ isBankRow: false })]).candidate, null, "a hand-made entry is not a bank file");
  assert.equal(run([bankRow({ transferGroupId: "tg-1" })]).candidate, null);
});

test("silent when no saved statement covers the day and its posting days, or the wrong-card check already names it", () => {
  assert.deepEqual(assessUnlistedEntries({ entries: [entry({ date: "2026-11-12" })], periods: [NOV], nearby: [] }), []);
  assert.deepEqual(assessUnlistedEntries({ entries: [entry()], periods: [OCBC_SEP], nearby: [] }), []);
  assert.deepEqual(assessUnlistedEntries({ entries: [entry()], periods: [NOV], nearby: [], skipEntryIds: new Set(["txn-sabai"]) }), []);
});

test("through the runner it is Good to know, and This is fine hides it until a bank row turns up", () => {
  const facts = emptyFacts({ unlisted: { entries: [entry()], periods: [NOV], nearby: [] } });
  const first = runLedgerCheckup(facts, new Map());
  assert.deepEqual(first.tierCounts, { high: 0, check: 0, note: 1 });
  assert.deepEqual(first.kindCounts.unlisted_entry, { high: 0, check: 0, note: 1 });
  const [found] = first.findings;
  const hidden = runLedgerCheckup(facts, new Map([[found.id, found.evidenceKey]]));
  assert.equal(hidden.findings.length, 0);
  assert.equal(hidden.dismissedCount, 1);
  const withRow = runLedgerCheckup(emptyFacts({ unlisted: { entries: [entry()], periods: [NOV], nearby: [bankRow()] } }), new Map([[found.id, found.evidenceKey]]));
  assert.equal(withRow.findings.length, 1, "a new bank row brings it back");
});
