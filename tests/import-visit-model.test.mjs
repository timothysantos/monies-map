// One summary for the whole visit (friction fix 2): what each commit saved,
// added up per account, the statements that do not add up and the
// after-import check's items, each with the file it came from.
import assert from "node:assert/strict";
import test from "node:test";

import { buildVisitFileRecord, buildVisitSummary, shouldShowVisitCard } from "../src/client/import-visit-model.js";
import { AFTER_IMPORT_ITEM_KINDS, listAfterImportItems } from "../src/client/import-after-check-model.js";
import { importMessages } from "../src/client/copy/en-SG-imports.js";

const ACCOUNTS = [
  { id: "acct-one", name: "UOB One Card", ownerLabel: "Tim" },
  { id: "acct-ladys", name: "UOB Lady's Card", ownerLabel: "Tim" },
  { id: "acct-ocbc", name: "OCBC 360 Account", ownerLabel: "Joyce" }
];
const row = (accountId, date, confirmed = false) => ({ accountId, date, ...(confirmed ? { reconciliationTargetTransactionId: `txn-${date}` } : {}) });

const statementFile = buildVisitFileRecord({
  id: "file-statement",
  label: "UOB cards Dec",
  fileName: "eStatement_UOB_Cards_12Dec2026.pdf",
  importId: "import-1",
  committedAt: "2026-12-15T13:40:00.000Z",
  accounts: ACCOUNTS,
  rows: [row("acct-one", "2026-11-20"), row("acct-one", "2026-11-25", true), row("acct-ladys", "2026-12-01")],
  statementReconciliations: [
    { accountId: "acct-one", accountName: "UOB One Card", status: "matched", statementStartDate: "2026-11-13", statementEndDate: "2026-12-12", deltaMinor: 0 },
    { accountId: "acct-ladys", accountName: "UOB Lady's Card", status: "mismatch", statementEndDate: "2026-12-12", deltaMinor: -605 }
  ]
});
const activityFile = buildVisitFileRecord({
  id: "file-ocbc",
  label: "OCBC activity",
  fileName: "TransactionHistory_20261214.csv",
  importId: "import-2",
  committedAt: "2026-12-15T13:42:00.000Z",
  accounts: ACCOUNTS,
  rows: [row("acct-ocbc", "2026-12-02"), row("acct-ocbc", "2026-12-10", true), row("acct-ocbc", "2026-12-14", true)]
});

test("each commit keeps what it saved per account and its statement checks", () => {
  assert.deepEqual(statementFile.accounts, [
    { accountId: "acct-one", name: "UOB One Card", label: "UOB One Card - Tim", added: 1, confirmed: 1, firstDate: "2026-11-13", lastDate: "2026-12-12" },
    { accountId: "acct-ladys", name: "UOB Lady's Card", label: "UOB Lady's Card - Tim", added: 1, confirmed: 0, firstDate: "2026-12-01", lastDate: "2026-12-12" }
  ]);
  assert.deepEqual(statementFile.statements, [
    { accountId: "acct-one", endDate: "2026-12-12", isBalanced: true, deltaMinor: 0 },
    { accountId: "acct-ladys", endDate: "2026-12-12", isBalanced: false, deltaMinor: 605 }
  ]);
});

test("the visit adds the files up per account and lists what is left with its file", () => {
  const report = {
    findings: [
      { id: "transfer-1", kind: "unmatched_transfer", tier: "check", title: "$1,500 to Joyce has no other side yet", fix: { label: "Open", path: "/entries?entry=txn-9" }, evidence: [{ accountName: "OCBC 360 Account", date: "2026-12-10" }] },
      // Outside the file's dates, another account, a background note and a
      // kind the card does not list: none of them is this visit's.
      { id: "old-double", kind: "duplicate_entry", tier: "check", title: "Two entries look the same", evidence: [{ accountName: "OCBC 360 Account", date: "2026-10-01" }] },
      { id: "other-account", kind: "duplicate_entry", tier: "high", title: "The same bank record was added twice", evidence: [{ accountName: "Citi Rewards", date: "2026-12-05" }] },
      { id: "note", kind: "duplicate_entry", tier: "note", title: "Background", evidence: [{ accountName: "OCBC 360 Account", date: "2026-12-10" }] },
      { id: "plan", kind: "plan_overspent", tier: "high", title: "Over plan", evidence: [{ accountName: "OCBC 360 Account", date: "2026-12-10" }] }
    ]
  };
  const afterItems = listAfterImportItems(report, [statementFile, activityFile]);
  assert.deepEqual(afterItems, [
    { id: "transfer-1", kind: "unmatched_transfer", fileId: "file-ocbc", fileLabel: "OCBC activity", text: "$1,500 to Joyce has no other side yet", path: "/entries?entry=txn-9" }
  ]);

  const summary = buildVisitSummary({
    files: [statementFile, activityFile],
    afterItems,
    skipped: [{ fileName: "HSBC_Statement_Dec2026.pdf", reason: importMessages.visitSkipReasons.locked }]
  });
  assert.equal(summary.fileCount, 2);
  assert.equal(summary.committedAt, "2026-12-15T13:42:00.000Z");
  assert.equal(summary.added, 3);
  assert.equal(summary.confirmed, 3);
  assert.deepEqual(summary.accountRows, [
    { accountId: "acct-one", label: "UOB One Card - Tim", added: 1, confirmed: 1, statement: { kind: "adds_up", endDate: "2026-12-12" } },
    { accountId: "acct-ladys", label: "UOB Lady's Card - Tim", added: 1, confirmed: 0, statement: { kind: "off", amountMinor: 605 } },
    { accountId: "acct-ocbc", label: "OCBC 360 Account - Joyce", added: 1, confirmed: 2, statement: { kind: "activity_only" } }
  ]);
  assert.deepEqual(summary.items.map(({ id, fileLabel }) => ({ id, fileLabel })), [
    { id: "statement-off:acct-ladys", fileLabel: "UOB cards Dec" },
    { id: "transfer-1", fileLabel: "OCBC activity" }
  ]);
  assert.equal(importMessages.visitTitle(summary.fileCount), "This visit: 2 files saved");
  assert.equal(
    importMessages.visitTotals({ added: 97, confirmed: 41, left: 3 }),
    "97 entries added, 41 of your own entries confirmed by the bank. 3 things left, listed below."
  );
  assert.equal(importMessages.visitLeftTitle(3, 4), "3 things left, from all 4 files");
  assert.equal(importMessages.visitSkipped(summary.skipped), "Skipped: HSBC_Statement_Dec2026.pdf (locked, no password)");
});

test("a later statement for the same card decides its column", () => {
  const later = buildVisitFileRecord({
    id: "file-later",
    label: "UOB cards Jan",
    importId: "import-3",
    accounts: ACCOUNTS,
    statementReconciliations: [{ accountId: "acct-ladys", accountName: "UOB Lady's Card", status: "matched", checkpointMonth: "2027-01" }]
  });
  const summary = buildVisitSummary({ files: [statementFile, later] });
  assert.deepEqual(summary.accountRows.find((item) => item.accountId === "acct-ladys").statement, { kind: "adds_up", endDate: "2027-01-31" });
  assert.deepEqual(summary.items, []);
});

test("negative: one file in the visit keeps the Done card, and a file still waiting does too", () => {
  assert.equal(shouldShowVisitCard({ committedCount: 1, hasNextFile: false }), false);
  assert.equal(shouldShowVisitCard({ committedCount: 3, hasNextFile: true }), false);
  assert.equal(shouldShowVisitCard({ committedCount: 2, hasNextFile: false }), true);
  assert.deepEqual(listAfterImportItems(null, [statementFile]), []);
  assert.deepEqual(listAfterImportItems({ findings: [{ id: "x", kind: "duplicate_entry", tier: "high", title: "t", evidence: [{ accountName: "UOB One Card", date: "2026-11-20" }] }] }, []), []);
});

test("the list's kinds are an extension point other checks add to", () => {
  assert.deepEqual(AFTER_IMPORT_ITEM_KINDS, ["wrong_card_duplicate", "duplicate_entry", "unmatched_transfer", "unlisted_entry"]);
  const finding = { id: "again", kind: "charged_again", tier: "check", title: "Babes N Tots was charged again at a new amount", evidence: [{ accountName: "UOB One Card", date: "2026-11-25" }] };
  assert.deepEqual(listAfterImportItems({ findings: [finding] }, [statementFile]), []);
  assert.deepEqual(
    listAfterImportItems({ findings: [finding] }, [statementFile], { kinds: [...AFTER_IMPORT_ITEM_KINDS, "charged_again"] }).map((item) => item.fileLabel),
    ["UOB cards Dec"]
  );
});

test("an entry this visit's statement does not list is a thing left; other good-to-know findings are not", () => {
  const unlisted = { id: "u1", kind: "unlisted_entry", tier: "note", title: "Sabai Sabai · $6.05 · 25 Nov", evidence: [{ role: "fact", label: "Apple Pay, on UOB One Card", accountName: "UOB One Card", date: "2026-11-25" }], fix: { path: "/entries?entry=x" } };
  const otherNote = { ...unlisted, id: "n1", kind: "stale_estimate" };
  const outside = { ...unlisted, id: "u2", evidence: [{ role: "fact", label: "x", accountName: "UOB One Card", date: "2025-01-01" }] };
  const items = listAfterImportItems({ findings: [unlisted, otherNote, outside] }, [statementFile]);
  assert.deepEqual(items.map((item) => [item.id, item.kind, item.fileLabel, item.text, item.path]), [["u1", "unlisted_entry", "UOB cards Dec", "Sabai Sabai · $6.05 · 25 Nov", "/entries?entry=x"]]);
});
