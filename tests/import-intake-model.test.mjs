import assert from "node:assert/strict";
import test from "node:test";

import {
  buildIntakeFingerprint,
  buildIntakeMatch,
  buildIntakeQueueItem,
  summarizeIntakeQueue
} from "../src/client/import-intake-model.js";

test("intake matching uses parsed statement evidence instead of filename", () => {
  const match = buildIntakeMatch({
    sourceType: "pdf",
    inbox: inbox([
      expectedFile({ id: "citi-jul", accountName: "Citi Rewards", periodMonth: "2026-07", sourceType: "pdf_statement" })
    ]),
    parsed: {
      parserKey: "citibank_credit_card_pdf",
      checkpoints: [{ accountName: "Citi Rewards", checkpointMonth: "2026-07", statementBalanceMinor: 12345 }],
      rows: []
    }
  });

  assert.deepEqual(match, { status: "matched", expectedFileIds: ["citi-jul"] });
});

test("intake matching reports ambiguity when content cannot prove which expected account owns the file", () => {
  const match = buildIntakeMatch({
    sourceType: "pdf",
    inbox: inbox([
      expectedFile({ id: "uob-card-jul", accountName: "UOB One Card", periodMonth: "2026-07", sourceType: "pdf_statement" }),
      expectedFile({ id: "uob-savings-jul", accountName: "UOB One", periodMonth: "2026-07", sourceType: "pdf_statement" })
    ]),
    parsed: {
      parserKey: "uob_credit_card_pdf",
      checkpoints: [{ accountName: "UOB One", checkpointMonth: "2026-07", statementBalanceMinor: 12345 }],
      rows: []
    }
  });

  assert.equal(match.status, "ambiguous");
  assert.deepEqual(match.expectedFileIds, ["uob-card-jul", "uob-savings-jul"]);
});

test("intake queue flags repeated content as duplicate without storing the original file", () => {
  const first = buildIntakeQueueItem({
    id: "file-1",
    fileName: "download.pdf",
    sourceType: "pdf",
    inbox: inbox([]),
    parsed: parsedStatement()
  });
  const second = buildIntakeQueueItem({
    id: "file-2",
    fileName: "download (1).pdf",
    sourceType: "pdf",
    inbox: inbox([]),
    parsed: parsedStatement(),
    existingFingerprints: new Set([first.fingerprint])
  });

  assert.equal(second.duplicate, true);
  assert.equal(second.parsed.rows.length, 1);
  assert.equal("file" in second, false);
  assert.deepEqual(summarizeIntakeQueue([first, second]), {
    total: 2,
    ready: 0,
    ambiguous: 0,
    unexpected: 2,
    duplicate: 1
  });
});

function inbox(reviewQueue) {
  return { reviewQueue };
}

function expectedFile(overrides) {
  return {
    id: overrides.id,
    institution: "Bank",
    accountId: overrides.id,
    accountName: overrides.accountName,
    ownerLabel: "Tim",
    sourceType: overrides.sourceType,
    priority: "required",
    periodMonth: overrides.periodMonth,
    label: overrides.id,
    detail: "",
    supportedFileTypes: ["PDF statement"],
    reviewOrder: 1
  };
}

function parsedStatement() {
  return {
    sourceLabel: "Citi Rewards Jul",
    parserKey: "citibank_credit_card_pdf",
    checkpoints: [{ accountName: "Citi Rewards", checkpointMonth: "2026-07", statementBalanceMinor: 12345 }],
    rows: [{ date: "2026-07-02", description: "Coffee", amountMinor: -450, accountName: "Citi Rewards" }]
  };
}

test("a two-card statement matches each card's needed file instead of reading as ambiguous", async () => {
  const { buildIntakeMatch: match } = await import("../src/client/import-intake-model.js");
  const result = match({
    sourceType: "pdf",
    inbox: inbox([
      expectedFile({ id: "uob-one-card-may", accountName: "UOB One Card", periodMonth: "2026-05", sourceType: "pdf_statement" }),
      expectedFile({ id: "uob-ladys-may", accountName: "UOB Lady's Card", periodMonth: "2026-05", sourceType: "pdf_statement" }),
      expectedFile({ id: "uob-one-savings-may", accountName: "UOB One", periodMonth: "2026-05", sourceType: "pdf_statement" })
    ]),
    parsed: {
      parserKey: "uob_credit_card_pdf",
      checkpoints: [
        { accountName: "UOB One Card", checkpointMonth: "2026-05", statementBalanceMinor: 5796 },
        { accountName: "UOB Lady's Card", checkpointMonth: "2026-05", statementBalanceMinor: 11705 }
      ],
      rows: []
    }
  });

  assert.deepEqual(result, { status: "matched", expectedFileIds: ["uob-one-card-may", "uob-ladys-may"] });
});

test("the queue reviews statements before activity, older months first, and counts activity rows a queued statement covers", async () => {
  const { orderIntakeQueue, describeIntakeCoverage } = await import("../src/client/import-intake-model.js");
  const statement = {
    id: "may-statement",
    fileName: "eStatement_UOB_Cards_12May2026.pdf",
    sourceLabel: "eStatement_UOB_Cards_12May2026",
    sourceType: "pdf",
    duplicate: false,
    parsed: { checkpoints: [{ accountName: "UOB One Card", checkpointMonth: "2026-05", statementStartDate: "2026-04-13", statementEndDate: "2026-05-12" }], rows: [] }
  };
  const aprilStatement = { ...statement, id: "apr-statement", parsed: { checkpoints: [{ accountName: "UOB One Card", checkpointMonth: "2026-04", statementStartDate: "2026-03-13", statementEndDate: "2026-04-12" }], rows: [] } };
  const activity = {
    id: "activity",
    fileName: "CC_TXN_History.xls",
    sourceLabel: "CC_TXN_History",
    sourceType: "csv",
    duplicate: false,
    parsed: {
      checkpoints: [],
      rows: [
        { date: "2026-04-22", account: "UOB One Card" },
        { date: "2026-05-06", account: "UOB One Card" },
        { date: "2026-05-15", account: "UOB One Card" },
        { date: "2026-05-01", account: "UOB Lady's Card" }
      ]
    }
  };

  assert.deepEqual(orderIntakeQueue([activity, statement, aprilStatement]).map((item) => item.id), ["apr-statement", "may-statement", "activity"]);
  // Two One Card rows fall inside the May statement; the 15 May row is after
  // it and the Lady's Card row is another card.
  assert.deepEqual(describeIntakeCoverage(activity, [activity, statement]), {
    coveredCount: 2,
    rowCount: 4,
    statementLabel: "eStatement_UOB_Cards_12May2026"
  });
  assert.equal(describeIntakeCoverage(statement, [activity, statement]), undefined);
  assert.equal(describeIntakeCoverage(activity, [activity]), undefined);
});

test("a queued file is named by bank and kind, not by parser", async () => {
  const { describeIntakeSource } = await import("../src/client/import-intake-model.js");
  assert.deepEqual(describeIntakeSource({ parserKey: "uob_credit_card_pdf" }), { kind: "card_statement", bank: "UOB" });
  assert.deepEqual(describeIntakeSource({ parserKey: "uob_savings_pdf" }), { kind: "account_statement", bank: "UOB" });
  assert.deepEqual(describeIntakeSource({ parserKey: "uob_credit_card_current_transactions_xls" }), { kind: "card_activity", bank: "UOB" });
  assert.deepEqual(describeIntakeSource({ parserKey: "ocbc_360_activity_csv" }), { kind: "account_activity", bank: "OCBC" });
  assert.deepEqual(describeIntakeSource({ parserKey: "ocbc_365_credit_card_pdf" }), { kind: "card_statement", bank: "OCBC" });
  assert.deepEqual(describeIntakeSource({ parserKey: "hsbc_visa_revolution_ocr_pdf" }), { kind: "card_statement", bank: "HSBC" });
  assert.deepEqual(describeIntakeSource({ parserKey: "generic_csv" }), { kind: "csv" });
});

test("a plain CSV in the queue is counted against a queued statement through its date and account columns", async () => {
  const { describeIntakeCoverage, orderIntakeQueue } = await import("../src/client/import-intake-model.js");
  const statement = {
    id: "may-statement",
    fileName: "eStatement_UOB_Cards_12May2026.pdf",
    sourceLabel: "eStatement_UOB_Cards_12May2026",
    sourceType: "pdf",
    duplicate: false,
    parsed: { checkpoints: [{ accountName: "UOB One Card", checkpointMonth: "2026-05", statementStartDate: "2026-04-13", statementEndDate: "2026-05-12" }], rows: [] }
  };
  const csv = {
    id: "csv",
    fileName: "one-card-activity.csv",
    sourceType: "csv",
    duplicate: false,
    parsed: null,
    csvText: "Transaction Date,Description,Amount,Account\n21/04/2026,OPENAI,-29.49,UOB One Card\n2026-05-09,BUS/MRT,-3.94,UOB One Card\n15/05/2026,GRAB,-12.30,UOB One Card\n"
  };
  assert.deepEqual(describeIntakeCoverage(csv, [csv, statement]), { coveredCount: 2, rowCount: 3, statementLabel: "eStatement_UOB_Cards_12May2026" });
  assert.deepEqual(orderIntakeQueue([csv, statement]).map((item) => item.id), ["may-statement", "csv"]);

  // Without an account column the rows cannot be tied to a card.
  const noAccount = { ...csv, id: "no-account", csvText: "date,description,amount\n2026-04-21,OPENAI,-29.49\n" };
  assert.equal(describeIntakeCoverage(noAccount, [noAccount, statement]), undefined);
});

// A parsed row carries its money as `expense` / `income` decimals and its
// wallet as `account` (src/lib/statement-import). Two different files with
// the same dates and shops are not the same file: the amounts and accounts
// tell them apart, and the same file dropped twice still matches itself.
test("the intake fingerprint tells files apart by their parsed amounts and accounts", () => {
  const row = (expense, account, income = "") => ({ date: "2026-12-06", description: "PELAGO", expense, income, account });
  const file = (rows) => buildIntakeFingerprint({ sourceType: "csv", parsed: { parserKey: "uob_activity", rows, checkpoints: [] } });
  const original = file([row("6.35", "UOB One Card"), row("50.00", "UOB One Card")]);
  assert.equal(file([row("6.35", "UOB One Card"), row("50.00", "UOB One Card")]), original);
  assert.notEqual(file([row("9.10", "UOB One Card"), row("50.00", "UOB One Card")]), original);
  assert.notEqual(file([row("6.35", "UOB Lady's Card"), row("50.00", "UOB Lady's Card")]), original);
  // Money in and money out of the same size are different rows.
  assert.notEqual(file([row("", "UOB One Card", "6.35"), row("50.00", "UOB One Card")]), original);
});
