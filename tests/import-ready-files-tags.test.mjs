// A locked statement and a statement read by AI never look right, proved
// through the real intake read (import-pdf-intake.js, which Imports uses for
// every PDF), the real unlocker (pdf-unlock.js) and the real queue item, not
// through hand-set flags. The file's text is a statement that would
// otherwise be ready, and the preview would say so: the tags alone stop it,
// and no preview is even sent.
import assert from "node:assert/strict";
import test from "node:test";

import { readPdfStatementForIntake, tagIntakeItem } from "../src/client/import-pdf-intake.js";
import { createPdfUnlocker, isPasswordException, openLockedPdf } from "../src/client/pdf-unlock.js";
import { buildIntakeQueueItem } from "../src/client/import-intake-model.js";
import { checkReadyFile } from "../src/client/import-ready-files.js";

const ONE = { id: "acct-one", name: "UOB One Card", ownerLabel: "Tim", isJoint: false, isActive: true };
const PASSWORD = "TESTCARD12345678";
const STATEMENT = {
  parserKey: "uob_credit_card_pdf",
  sourceLabel: "UOB card statement",
  rows: [{ date: "2026-05-03", description: "GRAB RIDES", amount: "-12.30", account: ONE.name }],
  checkpoints: [{ accountName: ONE.name, checkpointMonth: "2026-05", statementBalanceMinor: -1230 }],
  warnings: []
};
const CLEAN_PREVIEW = {
  sourceLabel: "UOB card statement",
  previewRows: [{ rowId: "preview-1", date: "2026-05-03", description: "GRAB RIDES", amountMinor: 1230, entryType: "expense", accountId: ONE.id, accountName: ONE.name, ownershipType: "direct", ownerName: "Tim", commitStatus: "included", rawRow: {} }],
  unknownAccounts: [],
  unknownCategories: [],
  overlapImports: [],
  statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -1230, status: "matched" }],
  statementDiagnosis: { findings: [] }
};

// pdf.js as the import helpers use it: a locked file refuses until it is
// given its password, then opens.
function fakePdfjs({ locked }) {
  return {
    getDocument: ({ password }) => ({
      promise: locked && password !== PASSWORD
        ? Promise.reject(Object.assign(new Error("No password given"), { name: "PasswordException", code: password ? 2 : 1 }))
        : Promise.resolve({ numPages: 1 })
    })
  };
}

// importService.extractPdfText's shape: open, and on a password refusal go
// through openLockedPdf with the file's unlocker.
function extractTextWith(pdfjs) {
  return async (file) => {
    try {
      await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    } catch (error) {
      if (!isPasswordException(error)) throw error;
      await openLockedPdf({ pdfjs, file, code: error.code });
    }
    return "statement text";
  };
}

function readers(overrides = {}) {
  return {
    extractText: extractTextWith(fakePdfjs({ locked: false })),
    parse: () => structuredClone(STATEMENT),
    isTextEmpty: () => false,
    extractOcrText: async () => "",
    parseImageStatement: async () => {
      throw new Error("not an image");
    },
    aiFallback: async () => {
      throw new Error("AI fallback not allowed");
    },
    finish: (parsed) => parsed,
    onStatus: () => {},
    ...overrides
  };
}

function unlockerFor(file, asked) {
  return createPdfUnlocker({
    fileName: file.name,
    askPassword: async (request) => {
      asked.push(request.fileName);
      return { password: PASSWORD, useForBatch: false };
    }
  });
}

async function queueItemFor(file, read) {
  return tagIntakeItem(buildIntakeQueueItem({ id: `file-${file.name}`, fileName: file.name, parsed: read.parsed, sourceType: read.sourceType, inbox: null }), read);
}

async function check(item) {
  const sent = [];
  const result = await checkReadyFile({
    item,
    accounts: [ONE],
    memory: null,
    ownerName: "Tim",
    previewImport: async (input) => {
      sent.push(input);
      return { preview: CLEAN_PREVIEW };
    }
  });
  return { result, sent };
}

const pdfFile = (name) => ({ name, type: "application/pdf", arrayBuffer: async () => new ArrayBuffer(8) });

test("the same statement, not locked and read by the statement readers, looks right", async () => {
  const file = pdfFile("eStatement_UOB_One_May2026.pdf");
  const asked = [];
  const read = await readPdfStatementForIntake({ file, unlocker: unlockerFor(file, asked), readers: readers() });
  assert.equal(read.locked, undefined);
  assert.equal(read.readByAi, undefined);
  assert.deepEqual(asked, []);
  const { result, sent } = await check(await queueItemFor(file, read));
  assert.deepEqual(result.assessment, { isReady: true, reasons: [] });
  assert.equal(sent.length, 1);
});

test("negative: a statement opened with its password is tagged locked by the real read and never looks right", async () => {
  const file = pdfFile("eStatement_UOB_One_May2026_locked.pdf");
  const asked = [];
  const read = await readPdfStatementForIntake({
    file,
    unlocker: unlockerFor(file, asked),
    readers: readers({ extractText: extractTextWith(fakePdfjs({ locked: true })) })
  });
  assert.deepEqual(asked, [file.name]);
  assert.equal(read.locked, true);
  const item = await queueItemFor(file, read);
  assert.equal(item.locked, true);
  const { result, sent } = await check(item);
  assert.deepEqual(result.assessment, { isReady: false, reasons: ["locked"] });
  assert.equal(sent.length, 0);
});

test("negative: a statement the AI fallback read is tagged by the real read and never looks right", async () => {
  const file = pdfFile("odd-bank-statement.pdf");
  const asked = [];
  const read = await readPdfStatementForIntake({
    file,
    unlocker: unlockerFor(file, asked),
    readers: readers({
      parse: () => {
        throw new Error("No statement reader matched");
      },
      aiFallback: async () => structuredClone(STATEMENT)
    })
  });
  assert.equal(read.readByAi, true);
  const { result, sent } = await check(await queueItemFor(file, read));
  assert.deepEqual(result.assessment, { isReady: false, reasons: ["read_by_ai"] });
  assert.equal(sent.length, 0);

  // The image path's AI fallback is tagged the same way.
  const scanned = pdfFile("scanned.pdf");
  const scannedRead = await readPdfStatementForIntake({
    file: scanned,
    unlocker: unlockerFor(scanned, asked),
    readers: readers({
      parse: () => {
        throw new Error("No statement reader matched");
      },
      isTextEmpty: () => true,
      aiFallback: async () => structuredClone(STATEMENT)
    })
  });
  assert.equal(scannedRead.readByAi, true);
  assert.deepEqual((await check(await queueItemFor(scanned, scannedRead))).result.assessment.reasons, ["read_by_ai"]);
});
