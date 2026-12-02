import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { classifyImportFile } from "../src/client/import-file-classifier.js";

const creditCardContext = {
  accountName: "Citi Rewards",
  accountKind: "credit_card",
  institution: "Citibank"
};

const ocbcContext = {
  accountName: "OCBC 365 Credit Card",
  accountKind: "credit_card",
  institution: "OCBC"
};

test("classifyImportFile routes PDFs before other formats", () => {
  assert.equal(classifyImportFile({
    fileName: "statement.pdf",
    fileType: "application/pdf",
    text: "",
    activityContext: creditCardContext
  }), "pdf");
});

test("classifyImportFile routes local OCR statement packages to statement parsing", () => {
  assert.equal(classifyImportFile({
    fileName: "HSBC-8155-apr-2026.hsbc-ocr.tsv",
    fileType: "text/tab-separated-values",
    text: "",
    activityContext: creditCardContext
  }), "ocr-statement");

  assert.equal(classifyImportFile({
    fileName: "statement.tsv",
    fileType: "text/tab-separated-values",
    text: "__OCR_TSV__\nlevel\tpage_num",
    activityContext: creditCardContext
  }), "ocr-statement");
});

test("classifyImportFile keeps XLS routing generic for current-transaction workbooks", () => {
  assert.equal(classifyImportFile({
    fileName: "ACC_TXN_History_02052026194007.xls",
    fileType: "application/vnd.ms-excel",
    text: "",
    activityContext: creditCardContext
  }), "xls");
});

test("classifyImportFile routes UOB/OCBC/Citi CSV variants explicitly", () => {
  assert.equal(classifyImportFile({
    fileName: "ACCT_12345_06_05_2026-rewards.csv",
    fileType: "text/csv",
    text: "Citibank Cardmember",
    activityContext: creditCardContext
  }), "citibank-activity-csv");

  const genericCitiActivityText = readFileSync(
    new URL("./fixtures/citibank-activity/ACCT_349_06_07_2026-sanitized.csv", import.meta.url),
    "utf8"
  );
  assert.equal(classifyImportFile({
    fileName: "ACCT_349_06_07_2026.csv",
    fileType: "text/csv",
    text: genericCitiActivityText,
    activityContext: creditCardContext
  }), "citibank-activity-csv");

  assert.equal(classifyImportFile({
    fileName: "TrxHistory_12345.csv",
    fileType: "text/csv",
    text: "Account details for: OCBC",
    activityContext: ocbcContext
  }), "ocbc-activity-csv");

  const hsbcActivityText = readFileSync(
    new URL("./fixtures/hsbc-activity/hsbc_midcycle_TransactionHistory-sanitized.csv", import.meta.url),
    "utf8"
  );
  assert.equal(classifyImportFile({
    fileName: "hsbc_midcycle_TransactionHistory.csv",
    fileType: "text/csv",
    text: hsbcActivityText,
    activityContext: {}
  }), "hsbc-activity-csv");
});

// HSBC's card export downloads as "TransactionHistory.csv": no "hsbc" in the
// name and no heading row. With no HSBC card selected it once fell through
// to the Data mapping step, which read its first transaction as headings.
test("classifyImportFile recognizes an HSBC card export by its rows alone", () => {
  const text = readFileSync(
    new URL("./fixtures/hsbc-activity/TransactionHistory-headerless-sanitized.csv", import.meta.url),
    "utf8"
  );
  for (const fileName of ["TransactionHistory.csv", "TransactionHistory (1).csv"]) {
    assert.equal(classifyImportFile({ fileName, fileType: "text/csv", text, activityContext: {} }), "hsbc-activity-csv");
  }
  // Its rows win over a name shaped like OCBC's export with an OCBC account selected.
  assert.equal(classifyImportFile({
    fileName: "TransactionHistory_20261130.csv",
    fileType: "text/csv",
    text,
    activityContext: ocbcContext
  }), "hsbc-activity-csv");
});

test("negative: a plain three-column CSV without HSBC's card text is not taken for HSBC", () => {
  const text = [
    "30/11/2026,EXAMPLE CAFE,-6.14",
    "29/11/2026,SAMPLE BAKERY,-12.80",
    "28/11/2026,EXAMPLE BOOKSTORE,-45.90"
  ].join("\n");
  assert.equal(classifyImportFile({ fileName: "TransactionHistory.csv", fileType: "text/csv", text, activityContext: {} }), "unknown");
  // One HSBC-looking line among other rows is not enough either.
  const mixed = [
    "30/11/2026,EXAMPLE CAFE Singapore SG 29/11/2026 •••• •••• •••• 4321 -6.14 SGD,-6.14",
    "Date,Description,Amount",
    "29/11/2026,SAMPLE BAKERY,-12.80"
  ].join("\n");
  assert.equal(classifyImportFile({ fileName: "TransactionHistory.csv", fileType: "text/csv", text: mixed, activityContext: {} }), "unknown");
});

test("classifyImportFile recognizes OCBC 360 exports with account preamble and compact SGD headers", () => {
  const text = readFileSync(
    new URL("./fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv", import.meta.url),
    "utf8"
  );

  assert.equal(classifyImportFile({
    fileName: "TransactionHistory_20260628140517.csv",
    fileType: "text/csv",
    text,
    activityContext: {}
  }), "ocbc-activity-csv");
});

test("classifyImportFile returns unknown for unsupported files", () => {
  assert.equal(classifyImportFile({
    fileName: "notes.txt",
    fileType: "text/plain",
    text: "hello",
    activityContext: creditCardContext
  }), "unknown");
});
