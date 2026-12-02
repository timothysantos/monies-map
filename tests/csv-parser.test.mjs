import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { inspectCsv, parseCsv } from "../src/lib/csv.ts";
import { inferImportMapping } from "../src/client/import-column-mapping.js";

test("parseCsv repairs unquoted commas inside description columns", () => {
  const rows = parseCsv([
    "date,description,expense,income,account,category,note,type",
    "2026-01-10,PAYNOW OTHR LI LITING, JOYCE Jeju bebemoon,,1164.70,UOB One,Other - Income,,income"
  ].join("\n"));

  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, "PAYNOW OTHR LI LITING, JOYCE Jeju bebemoon");
  assert.equal(rows[0].expense, "");
  assert.equal(rows[0].income, "1164.70");
  assert.equal(rows[0].account, "UOB One");
});

// A bank export with no heading row (HSBC's card "TransactionHistory" CSV:
// date, description, signed amount). Its first line is a transaction, so it
// must not be read as the headings: the columns are named by what they hold
// and every line stays a row.
const HEADERLESS_HSBC = new URL("./fixtures/hsbc-activity/TransactionHistory-headerless-sanitized.csv", import.meta.url);

test("inspectCsv reads a file with no heading row as all data, its columns named by content", () => {
  const { headers, rows } = inspectCsv(readFileSync(HEADERLESS_HSBC, "utf8"));

  assert.deepEqual(headers, ["Date", "Description", "Amount"]);
  assert.equal(rows.length, 8);
  assert.equal(rows[0].Date, "30/11/2026");
  assert.match(rows[0].Description, /^EXAMPLEAIR\.ABCDEF\s+Singapore\s+SG 29\/11\/2026 •••• •••• •••• 4321 -6\.14 SGD$/);
  assert.equal(rows[0].Amount, "-6.14");
  assert.equal(rows[2].Description, "LATE CHARGE ASSESSMENT 28/11/2026 •••• •••• •••• 4321 -100.00 SGD");
  assert.equal(rows[6].Amount, "-1,024.60");
  assert.equal(rows[7].Amount, "500.00");
  // The Data mapping step's first guess maps all three columns.
  assert.deepEqual(headers.map(inferImportMapping), ["date", "description", "amount"]);
});

test("negative: inspectCsv keeps a real heading row as the headings", () => {
  const { headers, rows } = inspectCsv([
    "Date,Description,Amount",
    "30/11/2026,EXAMPLE CAFE,-6.14",
    "29/11/2026,SAMPLE BAKERY,-12.80"
  ].join("\n"));
  assert.deepEqual(headers, ["Date", "Description", "Amount"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].Description, "EXAMPLE CAFE");

  // Headings the mapping does not know are still headings, never data.
  const custom = inspectCsv([
    "Posted,Item,SGD",
    "30/11/2026,EXAMPLE CAFE,-6.14"
  ].join("\n"));
  assert.deepEqual(custom.headers, ["Posted", "Item", "SGD"]);
  assert.equal(custom.rows.length, 1);
});

test("negative: inspectCsv does not mistake a title or preamble line for data", () => {
  const titled = inspectCsv([
    "Transaction history as at 30/11/2026",
    "30/11/2026,EXAMPLE CAFE,-6.14",
    "29/11/2026,SAMPLE BAKERY,-12.80"
  ].join("\n"));
  assert.deepEqual(titled.headers, ["Transaction history as at 30/11/2026"]);
  assert.equal(titled.rows.length, 2);

  // A three-cell preamble with a date and a figure inside words is not a row.
  const preamble = inspectCsv([
    "Card ending 4321,Statement date 30/11/2026,Balance SGD -1024.60",
    "30/11/2026,EXAMPLE CAFE,-6.14"
  ].join("\n"));
  assert.deepEqual(preamble.headers, ["Card ending 4321", "Statement date 30/11/2026", "Balance SGD -1024.60"]);
  assert.equal(preamble.rows.length, 1);

  // A first line shaped like data but unlike the lines below it stays the headings.
  const unlike = inspectCsv([
    "30/11/2026,Opening balance,-6.14",
    "EXAMPLE CAFE,30/11/2026,SGD,-6.14"
  ].join("\n"));
  assert.deepEqual(unlike.headers, ["30/11/2026", "Opening balance", "-6.14"]);
});
