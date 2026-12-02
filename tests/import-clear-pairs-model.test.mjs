// What the import review says about card payments that match a payment
// already in the books (import-clear-pairs-model.js): the strip line, the
// ticked list, the commit bar's count, the row line and the Done card's
// line, in the approved words, read from the preview rows alone.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildClearPairsView,
  clearPairRows,
  describeClearPairRowLink,
  describeClearPairsCommit,
  describeClearPairsDone
} from "../src/client/import-clear-pairs-model.js";
import { buildImportDoneSummary } from "../src/client/import-done-model.js";

const accounts = [
  { id: "acct-everyday", name: "Everyday account", kind: "bank" },
  { id: "acct-joint", name: "Joint account", kind: "bank" },
  { id: "acct-rewards", name: "Rewards card", kind: "credit_card" }
];
const money = (minor) => `$${(minor / 100).toLocaleString("en-SG", { minimumFractionDigits: 2 })}`;

let next = 0;
function cardRow(date, amountMinor, bankDate, extra = {}) {
  next += 1;
  return {
    rowId: `preview-${next}`,
    date,
    description: "PAYMENT RECEIVED - THANK YOU",
    amountMinor,
    entryType: "transfer",
    transferDirection: "in",
    categoryName: "Transfer",
    accountId: "acct-rewards",
    accountName: "Rewards card",
    commitStatus: "included",
    transferMatch: { transactionId: `txn-${next}`, accountId: "acct-everyday", accountName: "Everyday account", date: bankDate, description: "BILL PAYMENT", amountMinor, basis: "clear_pair" },
    ...extra
  };
}

// The approved mockup's six pairs, one unticked.
function mockupRows() {
  return [
    cardRow("2026-11-03", 124_050, "2026-11-03"),
    cardRow("2026-10-06", 98_000, "2026-10-06"),
    cardRow("2026-10-22", 30_000, "2026-10-21"),
    cardRow("2026-10-15", 4_500, "2026-10-14", { transferMatchDeclined: true }),
    cardRow("2026-10-10", 61_280, "2026-10-09"),
    cardRow("2026-10-08", 100_000, "2026-10-08"),
    { rowId: "preview-grab", date: "2026-11-02", description: "GRAB *TRANSPORT", amountMinor: 1_460, entryType: "expense", categoryName: "Transport", accountId: "acct-rewards", accountName: "Rewards card", commitStatus: "included" }
  ];
}

test("the strip, the box and its ticked list say exactly what the approved mockup says", () => {
  const view = buildClearPairsView({ previewRows: mockupRows(), accounts, money });
  assert.equal(view.count, 6);
  assert.equal(view.linkCount, 5);
  assert.equal(view.stripLabel, "6 card payments match payments from your bank account");
  assert.equal(view.title, "Card payments from your bank account");
  assert.equal(view.text, "Each one left Everyday account and arrived on Rewards card: the same amount, a day apart at most, with no other entry it could be. Ticked pairs are linked when you commit, so each counts once, as a move between your accounts.");
  assert.equal(view.foot, "Only pairs with exactly one possible match on each side. Untick one to leave it as it is.");
  assert.deepEqual(view.pairs.map((pair) => [pair.amount, pair.line, pair.ticked]), [
    ["$1,240.50", "3 Nov → 3 Nov · Everyday account → Rewards card", true],
    ["$980.00", "6 Oct → 6 Oct · Everyday account → Rewards card", true],
    ["$300.00", "21 Oct → 22 Oct · Everyday account → Rewards card", true],
    ["$45.00", "14 Oct → 15 Oct · Everyday account → Rewards card", false],
    ["$612.80", "9 Oct → 10 Oct · Everyday account → Rewards card", true],
    ["$1,000.00", "8 Oct → 8 Oct · Everyday account → Rewards card", true]
  ]);
});

test("the commit bar counts only ticked pairs, and the row line names the account only on a row that will link", () => {
  const rows = mockupRows();
  assert.equal(describeClearPairsCommit(rows), "5 pairs will link");
  assert.equal(describeClearPairsCommit(rows.slice(0, 1)), "1 pair will link");
  assert.equal(describeClearPairsCommit(rows.slice(3, 4)), "");
  assert.equal(describeClearPairRowLink(rows[0]), "links to Everyday account");
  assert.equal(describeClearPairRowLink(rows[3]), "", "an unticked pair does not say it links");
  assert.equal(describeClearPairRowLink(rows[6]), "");
});

test("a row that is skipped, waits on a decision or certifies an existing entry is not offered", () => {
  const rows = [
    cardRow("2026-10-03", 5_000, "2026-10-03", { commitStatus: "skipped" }),
    cardRow("2026-10-04", 6_000, "2026-10-04", { commitStatus: "needs_review" }),
    cardRow("2026-10-05", 7_000, "2026-10-05", { reconciliationTargetTransactionId: "txn-existing" }),
    // An investment statement's pair is not a clear pair.
    cardRow("2026-10-06", 8_000, "2026-10-06", { transferMatch: { transactionId: "txn-giro", accountId: "acct-everyday", accountName: "Everyday account", date: "2026-10-06", description: "GIRO", amountMinor: 8_000, basis: "reference" } })
  ];
  assert.deepEqual(clearPairRows(rows), []);
  assert.equal(buildClearPairsView({ previewRows: rows, accounts, money }), null);
  assert.equal(describeClearPairsCommit(rows), "");
});

test("payments that are not all card payments, several accounts and pairs days apart are worded for what they are", () => {
  const bankToBank = cardRow("2026-10-04", 45_000, "2026-10-01", { accountId: "acct-joint", accountName: "Joint account", description: "FUND TRANSFER" });
  const view = buildClearPairsView({ previewRows: [bankToBank], accounts, money });
  assert.equal(view.stripLabel, "1 payment matches a payment from your other accounts");
  assert.equal(view.title, "Payments from your other accounts");
  assert.match(view.text, /^Each one left Everyday account and arrived in Joint account: the same amount, 3 days apart at most,/);

  const mixed = buildClearPairsView({ previewRows: [bankToBank, cardRow("2026-10-08", 100_000, "2026-10-08")], accounts, money });
  assert.equal(mixed.stripLabel, "2 payments match payments from your other accounts");
  assert.match(mixed.text, /^Each one left one of your accounts and arrived in another: the same amount, 3 days apart at most,/);

  const one = buildClearPairsView({ previewRows: [cardRow("2026-10-08", 100_000, "2026-10-08")], accounts, money });
  assert.equal(one.stripLabel, "1 card payment matches a payment from your bank account");
});

test("with money hidden the list shows no amount, and the counts stay", () => {
  const view = buildClearPairsView({ previewRows: mockupRows(), accounts, money: () => "••••" });
  assert.deepEqual([...new Set(view.pairs.map((pair) => pair.amount))], ["••••"]);
  assert.equal(view.stripLabel, "6 card payments match payments from your bank account");
  assert.ok(view.pairs.every((pair) => !/\$/.test(pair.line)));
});

test("the Done card says how many each card linked, from the rows the commit saved", () => {
  assert.deepEqual(describeClearPairsDone(mockupRows()), ["5 linked to payments from Everyday account"]);
  // A bank statement's bill payment links to the card's payment received.
  const billPayment = cardRow("2026-10-03", 120_820, "2026-10-04", { transferDirection: "out", accountId: "acct-everyday", accountName: "Everyday account", transferMatch: { transactionId: "txn-card", accountId: "acct-rewards", accountName: "Rewards card", date: "2026-10-04", description: "PAYMENT RECEIVED", amountMinor: 120_820, basis: "clear_pair" } });
  assert.deepEqual(describeClearPairsDone([billPayment]), ["1 linked to payments into Rewards card"]);
  assert.deepEqual(describeClearPairsDone([{ ...billPayment, transferMatchDeclined: true }]), []);

  const reconciliation = { accountId: "acct-rewards", accountName: "Rewards card", status: "matched", statementBalanceMinor: -231_845, accountKind: "credit_card", checkpointMonth: "2026-11" };
  const summary = buildImportDoneSummary({
    importId: "import-1", title: "Rewards card statement", sourceLabel: "rewards-nov", fileName: "rewards-nov.pdf", accounts,
    preview: {}, previewRows: mockupRows(), statementReconciliations: [reconciliation], isStatement: true
  });
  assert.deepEqual(summary.cards[0].linked, ["5 linked to payments from Everyday account"]);
});
