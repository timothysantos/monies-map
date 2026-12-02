import assert from "node:assert/strict";
import test from "node:test";

import { buildImportInbox } from "../src/domain/import-inbox.ts";

const NOW = new Date("2026-08-18T00:00:00.000Z");

test("import inbox isolates only stale Citibank cards when other accounts are current", () => {
  const inbox = buildImportInbox({
    now: NOW,
    pendingSplitMatchCount: 0,
    recentImports: [],
    accounts: [
      account({ id: "citi-rewards", institution: "Citibank", name: "Citi Rewards", latestCheckpointMonth: "2026-06" }),
      account({ id: "citi-miles", institution: "Citibank", name: "Citi Miles", latestCheckpointMonth: "2026-06" }),
      account({ id: "uob-one", institution: "UOB", name: "UOB One Card", latestCheckpointMonth: "2026-07", latestImportAt: "2026-08-12T00:00:00.000Z" }),
      account({ id: "ocbc-360", institution: "OCBC", name: "OCBC 360", latestCheckpointMonth: "2026-07", latestImportAt: "2026-08-10T00:00:00.000Z" })
    ]
  });

  assert.equal(inbox.summary.staleAccountCount, 2);
  assert.equal(inbox.summary.requiredFileCount, 2);
  assert.equal(inbox.sessions[0].institution, "Citibank");
  assert.equal(inbox.sessions[0].status, "needs_files");
  assert.deepEqual(
    inbox.sessions[0].expectedFiles.filter((file) => file.priority === "required").map((file) => file.label),
    ["Citi Miles 2026-07 statement", "Citi Rewards 2026-07 statement"]
  );
  assert.equal(inbox.sessions.filter((session) => session.status === "needs_files").length, 1);
});

test("import inbox batches two-month catch-up by bank session and reviews oldest statements first", () => {
  const inbox = buildImportInbox({
    now: NOW,
    pendingSplitMatchCount: 0,
    recentImports: [],
    accounts: [
      account({ id: "uob-card", institution: "UOB", name: "UOB One Card", latestCheckpointMonth: "2026-05", latestImportAt: "2026-07-01T00:00:00.000Z" }),
      account({ id: "uob-bank", institution: "UOB", name: "UOB One", latestCheckpointMonth: "2026-05", latestImportAt: "2026-07-01T00:00:00.000Z" }),
      account({ id: "citi", institution: "Citibank", name: "Citi Rewards", latestCheckpointMonth: "2026-05", latestImportAt: "2026-07-01T00:00:00.000Z" }),
      account({ id: "hsbc", institution: "HSBC", name: "HSBC Visa", latestCheckpointMonth: "2026-05" })
    ]
  });

  const uobSession = inbox.sessions.find((session) => session.institution === "UOB");
  assert.equal(uobSession.status, "needs_files");
  assert.deepEqual(
    uobSession.expectedFiles.filter((file) => file.priority === "required").map((file) => file.label),
    [
      "UOB One 2026-06 statement",
      "UOB One 2026-07 statement",
      "UOB One Card 2026-06 statement",
      "UOB One Card 2026-07 statement"
    ]
  );

  assert.deepEqual(
    inbox.reviewQueue.filter((file) => file.priority === "required").map((file) => `${file.periodMonth}:${file.institution}:${file.accountName}`),
    [
      "2026-06:Citibank:Citi Rewards",
      "2026-06:HSBC:HSBC Visa",
      "2026-06:UOB:UOB One",
      "2026-06:UOB:UOB One Card",
      "2026-07:Citibank:Citi Rewards",
      "2026-07:HSBC:HSBC Visa",
      "2026-07:UOB:UOB One",
      "2026-07:UOB:UOB One Card"
    ]
  );
});

test("import inbox keeps split cleanup separate from required bank files", () => {
  const inbox = buildImportInbox({
    now: NOW,
    pendingSplitMatchCount: 9,
    recentImports: [],
    accounts: [
      account({ id: "ocbc", institution: "OCBC", name: "OCBC 360", latestCheckpointMonth: "2026-07", latestImportAt: "2026-08-16T00:00:00.000Z" })
    ]
  });

  assert.equal(inbox.summary.requiredFileCount, 0);
  assert.equal(inbox.summary.pendingSplitMatchCount, 9);
  assert.equal(inbox.cleanup.status, "needs_review");
  assert.equal(inbox.sessions[0].status, "current");
});

test("cards whose last statement arrived on one PDF are asked for as one statement", () => {
  const inbox = buildImportInbox({
    now: NOW,
    pendingSplitMatchCount: 0,
    recentImports: [{
      id: "uob-may",
      sourceLabel: "eStatement_UOB_Cards_12May2026",
      sourceType: "pdf",
      importedAt: "2026-06-01T00:00:00.000Z",
      status: "completed",
      transactionCount: 10,
      accountNames: ["UOB One Card - Tim", "UOB Lady's Card - Tim"],
      statementCertificateCount: 2
    }],
    accounts: [
      account({ id: "uob-one-card", institution: "UOB", name: "UOB One Card", latestCheckpointMonth: "2026-05", latestImportAt: "2026-08-12T00:00:00.000Z" }),
      account({ id: "uob-ladys", institution: "UOB", name: "UOB Lady's Card", latestCheckpointMonth: "2026-05", latestImportAt: "2026-08-12T00:00:00.000Z" }),
      account({ id: "uob-savings", institution: "UOB", name: "UOB Savings", kind: "bank", latestCheckpointMonth: "2026-06", latestImportAt: "2026-08-12T00:00:00.000Z" })
    ]
  });

  const uobFiles = inbox.sessions.find((session) => session.institution === "UOB").expectedFiles.filter((file) => file.priority === "required");
  // Two months each for both cards become two statements, plus savings.
  assert.deepEqual(uobFiles.map((file) => [file.accountName, file.periodMonth]), [
    ["UOB Lady's Card and UOB One Card", "2026-06"],
    ["UOB Lady's Card and UOB One Card", "2026-07"],
    ["UOB Savings", "2026-07"]
  ]);
  assert.deepEqual(uobFiles[0].coveredAccounts, [
    { accountId: "uob-ladys", accountName: "UOB Lady's Card" },
    { accountId: "uob-one-card", accountName: "UOB One Card" }
  ]);
  assert.equal(uobFiles[0].detail, "One UOB statement covers UOB Lady's Card and UOB One Card. Download the 2026-06 PDF statement while signed in to UOB.");
  assert.equal(inbox.summary.requiredFileCount, 3);
});

function account(overrides) {
  return {
    id: overrides.id,
    institutionId: `${overrides.institution.toLowerCase()}-id`,
    name: overrides.name,
    institution: overrides.institution,
    kind: overrides.kind ?? "credit_card",
    ownerLabel: overrides.ownerLabel ?? "Tim",
    currency: "SGD",
    openingBalanceMinor: 0,
    isJoint: false,
    isActive: true,
    ...overrides
  };
}

test("each account gets a check line: balanced or not, how far its entries go, and the months still missing", () => {
  const difference = {
    remainingMinor: 0,
    notOnStatement: {
      totalMinor: -750,
      entryCount: 1,
      oneOf: false,
      entries: [{ entryId: "txn-fish", date: "2026-07-27", description: "Lixin Fishball", signedAmountMinor: -750 }]
    }
  };
  const inbox = buildImportInbox({
    now: NOW,
    pendingSplitMatchCount: 0,
    recentImports: [],
    accounts: [
      account({
        id: "uob-card", institution: "UOB", name: "UOB One Card", kind: "credit_card",
        latestCheckpointMonth: "2026-07", latestCheckpointEndDate: "2026-07-12", latestCheckpointDeltaMinor: -750,
        latestTransactionDate: "2026-08-16", latestImportAt: "2026-08-17T00:00:00.000Z",
        checkpointHistory: [{ month: "2026-07", statementBalanceMinor: -73200, computedBalanceMinor: -73950, deltaMinor: -750, difference }]
      }),
      account({
        id: "citi", institution: "Citibank", name: "Citi Rewards", kind: "credit_card",
        latestCheckpointMonth: "2026-05", latestCheckpointEndDate: "2026-05-11", latestCheckpointDeltaMinor: 0,
        latestTransactionDate: "2026-05-30", latestImportAt: "2026-08-17T00:00:00.000Z",
        // An older month that is off never makes the account read as off.
        checkpointHistory: [
          { month: "2026-05", statementBalanceMinor: -100, computedBalanceMinor: -100, deltaMinor: 0 },
          { month: "2026-04", statementBalanceMinor: -100, computedBalanceMinor: -500, deltaMinor: -400 }
        ]
      }),
      account({ id: "new-bank", institution: "OCBC", name: "OCBC 360", latestImportAt: "2026-08-17T00:00:00.000Z" })
    ]
  });

  assert.deepEqual(inbox.accountChecks.find((check) => check.accountId === "uob-card"), {
    accountId: "uob-card",
    accountName: "UOB One Card",
    ownerLabel: "Tim",
    kind: "credit_card",
    balance: "off",
    latestStatementMonth: "2026-07",
    latestStatementEndDate: "2026-07-12",
    deltaMinor: -750,
    difference,
    latestEntryDate: "2026-08-16",
    // The August statement closed on the 12th and is out by the 15th.
    missingStatementMonths: ["2026-08"],
    expectedStatement: { month: "2026-08", on: "2026-08-15", state: "came_out" }
  });
  assert.deepEqual(inbox.accountChecks.find((check) => check.accountId === "citi"), {
    accountId: "citi",
    accountName: "Citi Rewards",
    ownerLabel: "Tim",
    kind: "credit_card",
    balance: "matched",
    latestStatementMonth: "2026-05",
    latestStatementEndDate: "2026-05-11",
    latestEntryDate: "2026-05-30",
    missingStatementMonths: ["2026-06", "2026-07", "2026-08"],
    expectedStatement: { month: "2026-08", on: "2026-08-14", state: "came_out" }
  });
  const fresh = inbox.accountChecks.find((check) => check.accountId === "new-bank");
  assert.equal(fresh.balance, "no_statement");
  assert.equal(fresh.deltaMinor, undefined);
  // No statement saved: last month is asked for, and no day is guessed.
  assert.deepEqual(fresh.missingStatementMonths, ["2026-07"]);
  assert.equal(fresh.expectedStatement, undefined);
});


// Which statements are missing (DOMAIN.md "Statement Schedule"): today is
// 2 December 2026 in Singapore.
const DEC_2 = new Date("2026-12-02T02:00:00.000Z");

function statementAccounts() {
  const history = (endDates) => endDates.map(([month, statementEndDate]) => ({
    month, statementEndDate, statementBalanceMinor: 0, computedBalanceMinor: 0, deltaMinor: 0
  })).reverse();
  const withHistory = (overrides, endDates) => {
    const [latestMonth, latestEnd] = endDates.at(-1);
    return account({
      ...overrides,
      latestCheckpointMonth: latestMonth,
      latestCheckpointEndDate: latestEnd,
      latestCheckpointDeltaMinor: 0,
      latestImportAt: "2026-11-30T00:00:00.000Z",
      checkpointHistory: history(endDates)
    });
  };
  return [
    withHistory({ id: "rewards", institution: "Harbour Bank", name: "Rewards Card" }, [["2026-08", "2026-08-12"], ["2026-10", "2026-10-12"], ["2026-11", "2026-11-12"]]),
    withHistory({ id: "cashback", institution: "Lion Bank", name: "Cashback Card" }, [["2026-06", "2026-06-12"], ["2026-07", "2026-07-12"]]),
    withHistory({ id: "bills", institution: "Lion Bank", name: "Bills Account", kind: "bank" }, [["2026-09", "2026-09-30"], ["2026-10", "2026-10-31"]]),
    withHistory({ id: "everyday", institution: "Lion Bank", name: "Everyday Account", kind: "bank" }, [["2026-10", "2026-10-31"], ["2026-11", "2026-11-30"]]),
    account({ id: "fresh", institution: "Lion Bank", name: "New Savings", kind: "bank", latestImportAt: "2026-11-30T00:00:00.000Z" })
  ];
}

test("the account check names gap months, overdue months and when each account's next statement is expected", () => {
  const inbox = buildImportInbox({ now: DEC_2, pendingSplitMatchCount: 0, recentImports: [], accounts: statementAccounts() });
  const check = (id) => inbox.accountChecks.find((item) => item.accountId === id);

  assert.deepEqual(
    inbox.accountChecks.map((item) => [item.accountId, item.missingStatementMonths, item.expectedStatement ?? null]),
    [
      ["rewards", ["2026-09"], { month: "2026-12", on: "2026-12-15", state: "next" }],
      ["bills", [], { month: "2026-11", on: "2026-12-03", state: "not_out_yet" }],
      ["cashback", ["2026-08", "2026-09", "2026-10", "2026-11"], { month: "2026-11", on: "2026-11-15", state: "came_out" }],
      ["everyday", [], { month: "2026-12", on: "2027-01-03", state: "next" }],
      ["fresh", ["2026-11"], null]
    ]
  );
  // Dates only: the new fields carry no amount.
  assert.deepEqual(Object.keys(check("bills").expectedStatement), ["month", "on", "state"]);

  // The gap month is a file to bring in, as is each overdue month.
  const required = inbox.reviewQueue.filter((file) => file.priority === "required").map((file) => `${file.accountId}:${file.periodMonth}`);
  assert.deepEqual(required.sort(), [
    "cashback:2026-08", "cashback:2026-09", "cashback:2026-10", "cashback:2026-11",
    "fresh:2026-11",
    "rewards:2026-09"
  ]);
  // Accounts with nothing to bring in are current; the one not out yet too.
  const status = Object.fromEntries(inbox.sessions.flatMap((session) => session.accounts).map((item) => [item.accountId, item.status]));
  assert.deepEqual(status, { rewards: "statement_due", cashback: "statement_due", bills: "current", everyday: "current", fresh: "needs_setup" });
  assert.equal(inbox.summary.currentAccountCount, 2);
});

test("a statement not out yet is not asked for before its expected day, and is from that day in Singapore", () => {
  const before = buildImportInbox({ now: DEC_2, pendingSplitMatchCount: 0, recentImports: [], accounts: statementAccounts() });
  assert.equal(before.reviewQueue.some((file) => file.accountId === "bills" && file.sourceType === "pdf_statement"), false);

  // 5 pm UTC on 2 December is 1 am on 3 December in Singapore.
  const after = buildImportInbox({ now: new Date("2026-12-02T17:00:00.000Z"), pendingSplitMatchCount: 0, recentImports: [], accounts: statementAccounts() });
  const bills = after.accountChecks.find((item) => item.accountId === "bills");
  assert.deepEqual(bills.missingStatementMonths, ["2026-11"]);
  assert.deepEqual(bills.expectedStatement, { month: "2026-11", on: "2026-12-03", state: "came_out" });
  assert.equal(after.currentMonth, "2026-12");
  assert.ok(after.reviewQueue.some((file) => file.id === "bills:2026-11:statement"));
});
