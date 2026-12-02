import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { canRecognizeCitibankActivityCsv, parseCitibankActivityCsv, parseHsbcActivityCsv, parseStatementText } from "../src/lib/statement-import.ts";
import { parseOcbcActivityCsv } from "../src/lib/statement-import.ts";
import { parseCurrentTransactionSpreadsheet } from "../src/lib/statement-import/xls.ts";

function readWorkbookFixture(name) {
  const file = new URL(`./fixtures/uob-current-transactions/${name}`, import.meta.url);
  const buffer = readFileSync(file);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function readTextFixture(path) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

test("parseStatementText rejects unsupported statement layouts with a clear error", () => {
  assert.throws(
    () => parseStatementText("not a supported statement", "unsupported.pdf"),
    /Unsupported statement PDF/
  );
});

test("parseStatementText preserves UOB credit card post and event date lanes", () => {
  const parsed = parseStatementText(`
Credit Card(s) Statement
Statement Date
12 MAY 2026
UOB ONE CARD
1234-5678-9012-3456
PREVIOUS BALANCE
0.00
13 APR
11 APR
HONG KONG ZHAI DIMI S Singapore
Ref No. : 12712986102759374477422
11.40
14 APR
13 APR
PAYMENT VIA FAST
Ref No. : 12712986102759374477500
3.00 CR
SUB TOTAL
TOTAL BALANCE FOR UOB ONE CARD
8.40
End of Transaction Details
`, "uob-may.pdf");

  assert.equal(parsed.parserKey, "uob_credit_card_pdf");
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows.map((row) => ({
    date: row.date,
    note: row.note,
    description: row.description,
    expense: row.expense,
    income: row.income
  })), [
    {
      date: "2026-04-13",
      note: "txn date: 2026-04-11",
      description: "HONG KONG ZHAI DIMI S Singapore",
      expense: "11.40",
      income: ""
    },
    {
      date: "2026-04-14",
      note: "txn date: 2026-04-13",
      description: "PAYMENT VIA FAST",
      expense: "",
      income: "3.00"
    }
  ]);
  assert.deepEqual(parsed.checkpoints[0], {
    accountName: "UOB One Card",
    checkpointMonth: "2026-05",
    statementStartDate: "2026-04-13",
    statementEndDate: "2026-05-12",
    statementBalanceMinor: 840,
    previousBalanceMinor: 0,
    accountLast4: "3456",
    note: "Imported from UOB credit card statement"
  });
});

test("parseStatementText supports OCBC Infinity Cashback credit card statements", () => {
  const parsed = parseStatementText(`
__PDF_SPACED_LAYOUT_TEXT__
STATEMENT DATE PAYMENT DUE DATE TOTAL CREDIT LIMIT TOTAL AVAILABLE CREDIT LIMIT TOTAL MINIMUM DUE
27 - 05 - 2026 19 - 06 - 2026 S $ 32 , 400 S $ 30 , 272 . 59 S $ 64 . 00
TRANSACTION DATE DESCRIPTION AMOUNT (SGD)
OCBC INFINITY CASHBACK
TEST TEST 5000-0000-0000-2572
LAST MONTH ' S BALANCE 1 , 349 . 33
04 / 05 PAYMENT - MONEY SEND ( 1 , 349 . 33 )
09 / 05 - 5038 PERCOLATE PTE LTD N / A SGP 2 , 149 . 00
30 / 04 CASH REBATE ( 21 . 59 )
SUBTOTAL 2 , 127 . 41
TOTAL 2,127.41
TOTAL AMOUNT DUE 2 , 127 . 41
`, "OCBC INFINITY CASHBACK-2572-May-26.pdf");

  assert.equal(parsed.parserKey, "ocbc_infinity_cashback_pdf");
  assert.equal(parsed.sourceLabel, "OCBC INFINITY CASHBACK-2572-May-26");
  assert.deepEqual(parsed.checkpoints[0], {
    accountName: "OCBC Infinity Cashback",
    checkpointMonth: "2026-05",
    // The cycle opens the day after the previous statement date (27 Apr),
    // not on the first row (30 Apr).
    statementStartDate: "2026-04-28",
    statementEndDate: "2026-05-27",
    statementBalanceMinor: 212741,
    previousBalanceMinor: 134933,
    accountLast4: "2572",
    paymentDueDate: "2026-06-19",
    minimumPaymentMinor: 6400,
    note: "Imported from OCBC credit card statement"
  });
  assert.deepEqual(parsed.rows.map((row) => ({
    date: row.date,
    description: row.description,
    expense: row.expense,
    income: row.income,
    account: row.account,
    type: row.type
  })), [
    {
      date: "2026-04-30",
      description: "CASH REBATE",
      expense: "",
      income: "21.59",
      account: "OCBC Infinity Cashback",
      type: "income"
    },
    {
      date: "2026-05-04",
      description: "PAYMENT - MONEY SEND",
      expense: "",
      income: "1349.33",
      account: "OCBC Infinity Cashback",
      type: "transfer"
    },
    {
      date: "2026-05-09",
      description: "PERCOLATE PTE LTD N / A SGP",
      expense: "2149.00",
      income: "",
      account: "OCBC Infinity Cashback",
      type: "expense"
    }
  ]);
});

test("parseStatementText uses OCBC Infinity printed last-month balance for first statement opening balance", () => {
  const parsed = parseStatementText(`
__PDF_SPACED_LAYOUT_TEXT__
STATEMENT DATE PAYMENT DUE DATE TOTAL CREDIT LIMIT TOTAL AVAILABLE CREDIT LIMIT TOTAL MINIMUM DUE
27 - 04 - 2026 19 - 05 - 2026 S $ 32 , 400 S $ 31 , 050 . 67 S $ 40 . 00
TRANSACTION DATE DESCRIPTION AMOUNT (SGD)
OCBC INFINITY CASHBACK
TEST TEST 5000-0000-0000-2572
LAST MONTH ' S BALANCE 0 . 00
23 / 04 ROBOROCK SINGAPORE SINGAPORE SGP 1 , 349 . 33
SUBTOTAL 1 , 349 . 33
TOTAL 1,349.33
TOTAL AMOUNT DUE 1 , 349 . 33
`, "OCBC INFINITY CASHBACK-2572-Apr-26.pdf");

  assert.equal(parsed.parserKey, "ocbc_infinity_cashback_pdf");
  assert.deepEqual(parsed.checkpoints[0], {
    accountName: "OCBC Infinity Cashback",
    checkpointMonth: "2026-04",
    statementStartDate: "2026-03-28",
    statementEndDate: "2026-04-27",
    statementBalanceMinor: 134933,
    previousBalanceMinor: 0,
    accountLast4: "2572",
    paymentDueDate: "2026-05-19",
    minimumPaymentMinor: 4000,
    note: "Imported from OCBC credit card statement"
  });
  assert.deepEqual(parsed.rows.map((row) => ({
    date: row.date,
    description: row.description,
    expense: row.expense,
    income: row.income,
    account: row.account,
    type: row.type
  })), [
    {
      date: "2026-04-23",
      description: "ROBOROCK SINGAPORE SINGAPORE SGP",
      expense: "1349.33",
      income: "",
      account: "OCBC Infinity Cashback",
      type: "expense"
    }
  ]);
});

test("parseStatementText supports OCBC Child Development Acc statements with no activity", () => {
  const parsed = parseStatementText(`
__PDF_SPACED_LAYOUT_TEXT__
RIVER LI TEST STATEMENT OF ACCOUNT
OCBC CENTRE BRANCH
CHILD DEVELOPMENT ACC (CDA) 29 MAY 2026 TO 31 MAY 2026
Account No. 705656593001
Transaction Value
Date Date Description Cheque Withdrawal Deposit Balance
BALANCE B/F 0.00
BALANCE C/F 0.00
Total Withdrawals/Deposits 0.00 0.00
`, "CHILD DEVELOPMENT ACC (CDA)-3001-May-26.pdf");

  assert.equal(parsed.parserKey, "ocbc_cda_pdf");
  assert.equal(parsed.sourceLabel, "CHILD DEVELOPMENT ACC (CDA)-3001-May-26");
  assert.deepEqual(parsed.rows, []);
  assert.deepEqual(parsed.checkpoints[0], {
    accountName: "Child Development Acc (CDA)",
    checkpointMonth: "2026-05",
    statementStartDate: "2026-05-29",
    statementEndDate: "2026-05-31",
    statementBalanceMinor: 0,
    note: "Imported from OCBC deposit statement"
  });
});

test("parseOcbcActivityCsv preserves a near-real OCBC 360 current-activity export", () => {
  const parsed = parseOcbcActivityCsv(
    readTextFixture("./fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv"),
    "TransactionHistory_20260628140517.csv"
  );

  assert.equal(parsed.parserKey, "ocbc_360_activity_csv");
  assert.equal(parsed.sourceLabel, "TransactionHistory_20260628140517");
  assert.equal(parsed.checkpoints.length, 0);
  assert.equal(parsed.rows.length, 14);
  assert.deepEqual(parsed.rows.slice(0, 3).map((row) => ({
    date: row.date,
    description: row.description,
    expense: row.expense,
    income: row.income,
    account: row.account,
    category: row.category,
    note: row.note,
    type: row.type
  })), [
    {
      date: "2026-05-29",
      description: "BILL PAYMENT INB INTERNET BANKING SINGAPORE0000000000000000",
      expense: "459.12",
      income: "",
      account: "OCBC 360",
      category: "Transfer",
      note: "",
      type: "transfer"
    },
    {
      date: "2026-05-30",
      description: "INTEREST CREDIT",
      expense: "",
      income: "2.14",
      account: "OCBC 360",
      category: "Other - Income",
      note: "transaction date: 2026-05-31",
      type: "income"
    },
    {
      date: "2026-06-02",
      description: "FUND TRANSFER OTHR - 00000000 REDACTED PAYEE to EXAMPLE PAYEE via PayNow-UEN",
      expense: "1000.00",
      income: "",
      account: "OCBC 360",
      category: "Transfer",
      note: "transaction date: 2026-05-31",
      type: "transfer"
    }
  ]);
  assert.deepEqual(parsed.rows.at(-1), {
    date: "2026-06-26",
    description: "FAST PAYMENT SALA-PayNow Transfer via PayNow-Mobile to REDACTED PAYEE",
    expense: "5000.00",
    income: "",
    account: "OCBC 360",
    category: "Transfer",
    "transaction date": "2026-06-26",
    "value date": "2026-06-26",
    note: "",
    type: "transfer"
  });
  assert.equal(parsed.rows[2]["transaction date"], "2026-05-31");
  assert.equal(parsed.rows[2]["value date"], "2026-06-02");
});

test("parseCitibankActivityCsv preserves a near-real Citi activity export even with a generic file name", () => {
  const parsed = parseCitibankActivityCsv(
    readTextFixture("./fixtures/citibank-activity/ACCT_349_06_07_2026-sanitized.csv"),
    "ACCT_349_06_07_2026.csv",
    {
      accountName: "Citi Rewards",
      accountKind: "credit_card",
      institution: "Citibank"
    }
  );

  assert.equal(parsed.parserKey, "citibank_credit_card_activity_csv");
  assert.equal(parsed.sourceLabel, "ACCT_349_06_07_2026");
  assert.equal(parsed.rows.length, 4);
  assert.deepEqual(parsed.rows[0], {
    date: "2026-08-20",
    description: "SHOPEE SG MP SINGAPORE SGP",
    expense: "7.62",
    income: "",
    account: "Citi Rewards",
    category: "Shopping",
    note: "card ending: 6349",
    type: "expense"
  });
});

test("parseCitibankActivityCsv recognizes pasted headerless Citi activity from selected account context", () => {
  const csvText = [
    `"23/08/2026","CLOUDFLARE             SAN FRANCISCO USA USD 3.34 USD 3.34","-4.25","","'5000000000006349'"`,
    `"22/08/2026","HBOMax help.hbomax.com SG            SGP","-18.98","","'5000000000006349'"`,
    `"20/08/2026","SHOPEE SG MP           SINGAPORE     SGP","-7.62","","'5000000000006349'"`
  ].join("\n");
  const context = {
    accountName: "Citi Rewards",
    institution: "Citibank"
  };

  assert.equal(canRecognizeCitibankActivityCsv(csvText, undefined, context), true);

  const parsed = parseCitibankActivityCsv(csvText, undefined, context);

  assert.equal(parsed.parserKey, "citibank_credit_card_activity_csv");
  assert.equal(parsed.sourceLabel, "Citibank card activity");
  assert.deepEqual(parsed.rows.map((row) => ({
    date: row.date,
    description: row.description,
    expense: row.expense,
    account: row.account,
    note: row.note,
    type: row.type
  })), [
    {
      date: "2026-08-20",
      description: "SHOPEE SG MP SINGAPORE SGP",
      expense: "7.62",
      account: "Citi Rewards",
      note: "card ending: 6349",
      type: "expense"
    },
    {
      date: "2026-08-22",
      description: "HBOMax help.hbomax.com SG SGP",
      expense: "18.98",
      account: "Citi Rewards",
      note: "card ending: 6349",
      type: "expense"
    },
    {
      date: "2026-08-23",
      description: "CLOUDFLARE SAN FRANCISCO USA USD 3.34 USD 3.34",
      expense: "4.25",
      account: "Citi Rewards",
      note: "card ending: 6349",
      type: "expense"
    }
  ]);
});

test("parseCitibankActivityCsv keeps the filename card hint over the selected default account", () => {
  const csvText = [
    `"12/09/2026","AMAZE* EXIMBAY CO., LTD Seoul KR KRW 60,300","-60.30","","'5425503003296349'"`,
    `"10/09/2026","AMAZE* EXIMBAY CO., LTD Seoul KR KRW 16,610","-16.61","","'5425503003296349'"`
  ].join("\n");
  const context = {
    accountName: "Citi Miles",
    accountKind: "credit_card",
    institution: "Citibank"
  };

  const parsed = parseCitibankActivityCsv(
    csvText,
    "citi_rewards_midcycle_ACCT_349_01_09_2026-19oct.csv",
    context
  );

  assert.deepEqual(parsed.rows.map((row) => row.account), ["Citi Rewards", "Citi Rewards"]);
});

// The HSBC activity file names its card only by its last four digits. With
// no HSBC card selected the parser once fell back to a made-up "HSBC Visa
// Revolution" (7e85fa0d); it now maps the card by its last four digits to
// the household's own HSBC card, and otherwise names what the file says so
// the preview asks which account it is (the unknown-account step).
const HSBC_ACTIVITY = "./fixtures/hsbc-activity/hsbc_midcycle_TransactionHistory-sanitized.csv";
const UOB_SELECTED = { accountName: "UOB One", accountKind: "bank", institution: "UOB" };
const card = (name, institution = "HSBC") => ({ name, kind: "credit_card", institution });
const hsbcAccountsOf = (context) => [...new Set(parseHsbcActivityCsv(readTextFixture(HSBC_ACTIVITY), "hsbc_midcycle_TransactionHistory.csv", context).rows.map((row) => row.account))];

test("parseHsbcActivityCsv maps the file's card to the household's HSBC card by its last four digits", () => {
  assert.deepEqual(hsbcAccountsOf({ ...UOB_SELECTED, accounts: [card("UOB One", "UOB"), card("HSBC Live+ 9876"), card("HSBC Revolution 1234")] }), ["HSBC Revolution 1234"]);
  // The household's only HSBC card is the file's card.
  assert.deepEqual(hsbcAccountsOf({ ...UOB_SELECTED, accounts: [card("UOB One", "UOB"), card("My HSBC card")] }), ["My HSBC card"]);
  // A selected HSBC card wins, as before.
  assert.deepEqual(hsbcAccountsOf({ accountName: "HSBC Live+ 9876", accountKind: "credit_card", institution: "HSBC", accounts: [card("HSBC Live+ 9876"), card("HSBC Revolution 1234")] }), ["HSBC Live+ 9876"]);
});

test("negative: parseHsbcActivityCsv never invents an account; an unmatched card is left for the person to choose", () => {
  // No HSBC card in the household: the file's own card, by its last four digits.
  assert.deepEqual(hsbcAccountsOf({ ...UOB_SELECTED, accounts: [card("UOB One", "UOB")] }), ["HSBC card ending 1234"]);
  // Two HSBC cards and neither ends 1234: which one is the person's choice.
  assert.deepEqual(hsbcAccountsOf({ ...UOB_SELECTED, accounts: [card("HSBC Live+ 9876"), card("HSBC Revolution 5555")] }), ["HSBC card ending 1234"]);
  // No context at all.
  assert.deepEqual(hsbcAccountsOf(undefined), ["HSBC card ending 1234"]);
  const source = readFileSync(new URL("../src/lib/statement-import/hsbc-activity-csv.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Visa Revolution/);
});

test("parseHsbcActivityCsv preserves a mid-cycle HSBC activity export", () => {
  const parsed = parseHsbcActivityCsv(
    readTextFixture("./fixtures/hsbc-activity/hsbc_midcycle_TransactionHistory-sanitized.csv"),
    "hsbc_midcycle_TransactionHistory.csv",
    { accountName: "HSBC Visa Revolution", accountKind: "credit_card", institution: "HSBC" }
  );

  assert.equal(parsed.parserKey, "hsbc_credit_card_activity_csv");
  assert.equal(parsed.rows.length, 5);
  assert.deepEqual(parsed.rows[0], {
    date: "2026-10-06",
    description: "PAYMENT VIA UOB VISA DIRECT",
    expense: "",
    income: "218.35",
    account: "HSBC Visa Revolution",
    category: "Transfer",
    note: "txn date: 2026-10-05; card ending: 1234; original: 218.35 SGD",
    type: "transfer"
  });
  assert.deepEqual(parsed.rows.at(-1), {
    date: "2026-10-15",
    description: "EXAMPLE GROCER SINGAPORE",
    expense: "16.90",
    income: "",
    account: "HSBC Visa Revolution",
    category: "Groceries",
    note: "txn date: 2026-10-13; card ending: 1234; original: -16.90 SGD",
    type: "expense"
  });
  assert.match(parsed.rows.find((row) => row.date === "2026-10-13")?.note ?? "", /original: -21\.80 USD/);
});

// The export as it downloads ("TransactionHistory.csv"), with no HSBC card
// selected: every line is a transaction, the first one included, and a
// bank charge with no country before its date still reads cleanly.
test("parseHsbcActivityCsv reads every line of a headerless export named TransactionHistory.csv", () => {
  const parsed = parseHsbcActivityCsv(
    readTextFixture("./fixtures/hsbc-activity/TransactionHistory-headerless-sanitized.csv"),
    "TransactionHistory.csv",
    undefined
  );

  assert.equal(parsed.parserKey, "hsbc_credit_card_activity_csv");
  assert.equal(parsed.rows.length, 8);
  const byDate = Object.fromEntries(parsed.rows.map((row) => [row.date, row]));
  assert.deepEqual(byDate["2026-11-30"], {
    date: "2026-11-30",
    description: "EXAMPLEAIR.ABCDEF Singapore",
    expense: "6.14",
    income: "",
    account: "HSBC card ending 4321",
    category: byDate["2026-11-30"].category,
    note: "txn date: 2026-11-29; card ending: 4321; original: -6.14 SGD",
    type: "expense"
  });
  assert.equal(byDate["2026-11-28"].description, "LATE CHARGE ASSESSMENT");
  assert.equal(byDate["2026-11-28"].expense, "100.00");
  assert.equal(byDate["2026-11-28"].note, "card ending: 4321; original: -100.00 SGD");
  assert.equal(byDate["2026-11-24"].expense, "1024.60");
  assert.equal(byDate["2026-11-24"].note, "txn date: 2026-11-23; card ending: 4321; original: -1,024.60 SGD");
  assert.equal(byDate["2026-11-26"].expense, "21.37");
  assert.match(byDate["2026-11-26"].note, /original: -15\.99 USD/);
  assert.equal(byDate["2026-11-21"].income, "500.00");
});

test("parseStatementText keeps OCBC 360 disclosure text out of transaction descriptions", () => {
  const parsed = parseStatementText(`
__PDF_SPACED_LAYOUT_TEXT__
360 ACCOUNT 1 MAY 2026 TO 31 MAY 2026
BALANCE B/F 52,811.40
01 MAY 02 MAY FAST PAYMENT 200.00 52,611.40
via PayNow-Mobile
to REDACTED PERSON
18 MAY 18 MAY BILL PAYMENT INB 791.72 51,819.68
4524192012247528
INTERNET BANKING
SINGAPORE
RNB05ESNI\\1
Deposit Insurance Scheme
Your Account balances are protected under the Deposit Insurance Scheme.
TRANSACTION CODE DESCRIPTION
A/C Account
Contact for Consumer Banking: 1800 363 3333
OCBC Bank
65 Chulia Street, OCBC Centre
Singapore 049513
LI LITING, JOYCE STATEMENT OF ACCOUNT
Page 2 of 3
360 ACCOUNT 1 MAY 2026 TO 31 MAY 2026
Account No. 604271908001
Transaction Value
Date Date Description Cheque Withdrawal Deposit Balance
22 MAY 22 MAY FAST PAYMENT 50,000.00 1,819.68
4503629482
to REDACTED PAYEE
31 MAY 30 MAY INTEREST CREDIT 2.14 1,821.82
BALANCE C/F 1,821.82
`, "360 ACCOUNT-8001-May-26.pdf");

  assert.equal(parsed.parserKey, "ocbc_360_pdf");
  assert.equal(parsed.rows.length, 4);
  const billPayment = parsed.rows.find((row) => row.description.startsWith("BILL PAYMENT INB"));
  assert.equal(billPayment?.description, "BILL PAYMENT INB 4524192012247528 INTERNET BANKING SINGAPORE");
  for (const row of parsed.rows) {
    assert.ok(row.description.length < 120, row.description);
    assert.doesNotMatch(row.description, /Deposit Insurance|TRANSACTION CODE|APPLICATIONS FOR|STATEMENT OF ACCOUNT/i);
  }
});

test("parseStatementText trims inline OCBC 360 disclosure contamination", () => {
  const parsed = parseStatementText(`
__PDF_SPACED_LAYOUT_TEXT__
360 ACCOUNT 1 MAY 2026 TO 31 MAY 2026
BALANCE B/F 52,811.40
18 MAY 18 MAY BILL PAYMENT INB 791.72 52,019.68
4524192012247528
INTERNET BANKING
SINGAPORE
RNB05ESNI\\1 Oversea-Chinese Banking Corporation Limited Deposit Insurance Scheme TRANSACTION CODE DESCRIPTION Account No. 604271908001 Transaction Value Date Date Description Cheque Withdrawal Deposit Balance
BALANCE C/F 52,019.68
`, "360 ACCOUNT-8001-May-26.pdf");

  assert.equal(parsed.parserKey, "ocbc_360_pdf");
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].description, "BILL PAYMENT INB 4524192012247528 INTERNET BANKING SINGAPORE");
  assert.doesNotMatch(parsed.rows[0].description, /Deposit Insurance|TRANSACTION CODE|STATEMENT OF ACCOUNT|Oversea-Chinese/i);
});

test("parseCurrentTransactionSpreadsheet rejects empty or unreadable XLS buffers", () => {
  const emptyBuffer = new ArrayBuffer(0);

  assert.throws(
    () => parseCurrentTransactionSpreadsheet(emptyBuffer, "empty.xls"),
    /Unsupported XLS file/
  );
});

test("parseCurrentTransactionSpreadsheet preserves the normalized UOB current-transaction contract", () => {
  const parsed = parseCurrentTransactionSpreadsheet(
    readWorkbookFixture("ACC_TXN_History_02052026194007.xls"),
    "ACC_TXN_History_02052026194007.xls"
  );

  assert.equal(parsed.parserKey, "uob_current_transactions_xls");
  assert.equal(parsed.sourceLabel, "ACC_TXN_History_02052026194007");
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(Object.keys(parsed.rows[0]).sort(), [
    "account",
    "category",
    "date",
    "description",
    "expense",
    "income",
    "note",
    "type"
  ]);
  assert.equal(parsed.checkpoints.length, 0);
  assert.equal(parsed.warnings.length, 0);
});

for (const [scenarioId, fixtureName, expectedAccountName] of [
  ["I13", "CC_TXN_History_06052026211223-onecard-tim-06-may.xls", "UOB One Card"],
  ["I14", "CC_TXN_History_06052026211316-ladys-tim-06-may.xls", "UOB Lady's Card"]
]) {
  test(`parseCurrentTransactionSpreadsheet preserves the ${scenarioId} UOB credit-card contract`, () => {
    const parsed = parseCurrentTransactionSpreadsheet(
      readWorkbookFixture(fixtureName),
      fixtureName
    );

    assert.equal(parsed.parserKey, "uob_credit_card_current_transactions_xls");
    assert.equal(parsed.rows[0].account, expectedAccountName);
    assert.equal(parsed.sourceLabel.endsWith(fixtureName.replace(/\.xls$/i, "")), true);
    assert.equal(parsed.rows.length > 0, true);
    assert.deepEqual(Object.keys(parsed.rows[0]).sort(), [
      "account",
      "category",
      "date",
      "description",
      "expense",
      "income",
      "note",
      "postedDate",
      "reference",
      "transactionDate",
      "type"
    ]);
    assert.match(parsed.rows[0].transactionDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(parsed.rows[0].postedDate, parsed.rows[0].date);
    assert.equal(parsed.checkpoints.length, 0);
    assert.equal(parsed.warnings.length, 0);
  });
}

// A file that does not say which account it is from reports where its
// account came from, so the preview can show it before saving.
test("activity exports say when their account is only the one selected for the upload", () => {
  const hsbc = (context) => parseHsbcActivityCsv(readTextFixture(HSBC_ACTIVITY), "hsbc_midcycle_TransactionHistory.csv", context).accountSource;
  assert.equal(hsbc({ accountName: "HSBC Live+ 9876", accountKind: "credit_card", institution: "HSBC", accounts: [card("HSBC Live+ 9876")] }), "selected_account");
  // Matched by the card's last four digits in the file: the file says it.
  assert.equal(hsbc({ ...UOB_SELECTED, accounts: [card("HSBC Revolution 1234")] }), undefined);
  assert.equal(hsbc(undefined), undefined);

  const ocbc = (context) => parseOcbcActivityCsv(
    readTextFixture("./fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv"),
    "TransactionHistory_20260628140517.csv",
    context
  ).accountSource;
  assert.equal(ocbc({ accountName: "OCBC 360", accountKind: "bank", institution: "OCBC" }), "selected_account");
  assert.equal(ocbc(undefined), undefined);
  assert.equal(ocbc(UOB_SELECTED), undefined);
});
