// Files that look right (DOMAIN.md "Ready File"): which queued files may be
// saved together under one "Save all" tap, and how Save all runs. The rule
// reads the review's own blockers and warnings, so these tests pin that a
// file the review would stop, ask about or warn on is never ready, and that
// Save all stops at the first file that is not saved, keeping the ones
// before it and leaving the rest untouched.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assessReadyFile,
  buildReadyFileCommit,
  findReasonsBeforePreview,
  isCommitOutcomeUnknown,
  prepareReadyFile,
  splitReadyFiles
} from "../src/client/import-ready-files-model.js";
import { checkReadyFile, saveReadyFiles, withTimeout } from "../src/client/import-ready-files.js";
import { findNextIntakeItem } from "../src/client/import-batch-model.js";
import { buildImportBlockers } from "../src/client/import-blockers-model.js";
import { buildImportPreviewModel } from "../src/client/import-preview-model.js";

const ONE = { id: "acct-one", name: "UOB One Card", ownerLabel: "Tim", isJoint: false, isActive: true };
const LADYS = { id: "acct-ladys", name: "UOB Lady's Card", ownerLabel: "Tim", isJoint: false, isActive: true };
const JOINT = { id: "acct-joint", name: "Joint Account", ownerLabel: "Shared", isJoint: true, isActive: true };
const ACCOUNTS = [ONE, LADYS, JOINT];

// A one-card statement, as the browser read it.
function statementItem(overrides = {}) {
  return {
    id: "waiting:wf-1",
    fileName: "eStatement_UOB_One_May2026.pdf",
    sourceType: "pdf",
    waitingFile: { id: "wf-1", fileName: "eStatement_UOB_One_May2026.pdf" },
    parsed: {
      parserKey: "uob_credit_card_pdf",
      sourceLabel: "UOB card statement",
      rows: [
        { date: "2026-05-03", description: "GRAB RIDES", amount: "-12.30", account: ONE.name },
        { date: "2026-05-07", description: "COLD STORAGE", amount: "-48.10", account: ONE.name }
      ],
      checkpoints: [{ accountName: ONE.name, checkpointMonth: "2026-05", statementBalanceMinor: -6040 }],
      warnings: []
    },
    ...overrides
  };
}

function previewRow(overrides) {
  return {
    rowId: overrides.rowId,
    rowIndex: 1,
    date: "2026-05-03",
    description: "GRAB RIDES",
    amountMinor: 1230,
    entryType: "expense",
    accountId: ONE.id,
    accountName: ONE.name,
    ownershipType: "direct",
    ownerName: "Tim",
    splitBasisPoints: 10000,
    categoryName: "Transport",
    commitStatus: "included",
    rawRow: {},
    ...overrides
  };
}

// The server's answer for that statement: one new row, one Apple Pay tap
// the statement confirms, and the card matching its printed balance.
function cleanStatementPreview(overrides = {}) {
  return {
    sourceLabel: "UOB card statement",
    parserKey: "uob_credit_card_pdf",
    importedRows: 2,
    previewRows: [
      previewRow({ rowId: "preview-1" }),
      previewRow({ rowId: "preview-2", rowIndex: 2, description: "COLD STORAGE", amountMinor: 4810, reconciliationTargetTransactionId: "txn-tap", isStatementMatchResolved: true })
    ],
    unknownAccounts: [],
    unknownCategories: [],
    reconciliationCandidateCount: 0,
    overlappingImportCount: 0,
    overlapImports: [],
    accountNames: [ONE.name],
    reconciliationCandidates: [],
    statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -6040, deltaMinor: 0, status: "matched" }],
    exceptionSummary: [],
    statementDiagnosis: { cards: [], findings: [], appliedFixes: [], rejectedFixes: [] },
    ...overrides
  };
}

function assess(item, preview, { memory = null, accounts = ACCOUNTS } = {}) {
  const prepared = prepareReadyFile({ item, accounts, memory });
  return assessReadyFile({ item, prepared, preview, accounts });
}

test("a statement whose card is named, whose balance matches and whose rows need nothing is ready", () => {
  const result = assess(statementItem(), cleanStatementPreview());
  assert.deepEqual(result, { isReady: true, reasons: [] });
});

test("a ready statement's commit is the request its review's commit button would send", () => {
  const item = statementItem();
  const prepared = prepareReadyFile({ item, accounts: ACCOUNTS, memory: null });
  const commit = buildReadyFileCommit({ item, prepared, preview: cleanStatementPreview(), accounts: ACCOUNTS });
  assert.equal(commit.request.sourceType, "pdf");
  assert.equal(commit.request.parserKey, "uob_credit_card_pdf");
  assert.equal(commit.request.sourceLabel, "UOB card statement");
  assert.equal(commit.request.waitingFileId, "wf-1");
  assert.deepEqual(commit.request.rows.map((row) => row.rowId), ["preview-1", "preview-2"]);
  assert.deepEqual(commit.request.statementCheckpoints, item.parsed.checkpoints);
  assert.equal(commit.request.statementControlRows.length, 2);
  assert.deepEqual(commit.request.statementFixes, []);
  assert.deepEqual(commit.request.noLongerListedEntries, []);
  assert.deepEqual(commit.request.wrongCardDuplicates, []);
  assert.deepEqual(commit.request.accountMemory, [{ key: "uob_credit_card_pdf|name:uob one card", accountId: ONE.id }]);
  assert.equal(commit.request.diagnosticContext.source, "import_commit");
});

test("negative: a file with one row needing a person's choice is not ready", () => {
  const preview = cleanStatementPreview({
    previewRows: [
      previewRow({ rowId: "preview-1" }),
      previewRow({ rowId: "preview-2", rowIndex: 2, commitStatus: "needs_review", commitStatusReason: "Possible duplicate" })
    ]
  });
  const result = assess(statementItem(), preview);
  assert.equal(result.isReady, false);
  assert.ok(result.reasons.includes("blocker:rows-to-check"));
  assert.ok(result.reasons.includes("rows_to_check"));
});

test("negative: a possible duplicate the review would point out is not ready, even with no row to check", () => {
  const preview = cleanStatementPreview({
    previewRows: [previewRow({ rowId: "preview-1", reconciliationMatches: [{ existingTransactionId: "txn-x" }] })]
  });
  const result = assess(statementItem(), preview);
  assert.equal(result.isReady, false);
  assert.deepEqual(result.reasons, ["possible_duplicates"]);
});

test("negative: a statement whose balance does not chain to the one before it is not ready", () => {
  const preview = cleanStatementPreview({
    statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -6040, deltaMinor: 2000, status: "missing_prior_statement" }]
  });
  const result = assess(statementItem(), preview);
  assert.equal(result.isReady, false);
  assert.ok(result.reasons.includes("statement_does_not_match"));
  assert.ok(result.reasons.includes("asks:statement_mismatch"));
});

test("negative: a statement off by an amount, or with a suggested fix, is not ready", () => {
  const off = assess(statementItem(), cleanStatementPreview({
    statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -6040, deltaMinor: 1240, status: "mismatch" }]
  }));
  assert.equal(off.isReady, false);
  assert.ok(off.reasons.includes("statement_does_not_match"));
  const suggested = assess(statementItem(), cleanStatementPreview({
    statementDiagnosis: { cards: [], findings: [{ id: "f1", kind: "next_statement" }], appliedFixes: [], rejectedFixes: [] }
  }));
  assert.deepEqual(suggested.reasons, ["statement_suggestions"]);
});

test("negative: a statement saved before is not ready (its review asks before saving it again)", () => {
  const previous = { importId: "imp-1", sourceLabel: "UOB card statement", importedAt: "2026-06-01T00:00:00Z" };
  const result = assess(statementItem(), cleanStatementPreview({
    previewRows: [previewRow({ rowId: "preview-1", commitStatus: "skipped", isStatementMatchResolved: true })],
    statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -6040, deltaMinor: 0, status: "matched", previousStatementImport: previous }]
  }));
  assert.equal(result.isReady, false);
  assert.ok(result.reasons.includes("asks:save_again"));
  assert.ok(result.reasons.includes("commit:saved_again"));
});

test("negative: an activity export already imported (every row a copy, overlapping that import) is not ready", () => {
  const item = {
    id: "file-2",
    fileName: "ACCT_349_19_10_2026.csv",
    sourceType: "csv",
    parsed: {
      parserKey: "uob_credit_card_activity_csv",
      sourceLabel: "UOB card activity",
      rows: [{ date: "2026-10-01", description: "GRAB", amount: "-12.30", account: ONE.name }],
      checkpoints: []
    }
  };
  const preview = cleanStatementPreview({
    previewRows: [previewRow({ rowId: "preview-1", commitStatus: "skipped", reconciliationMatch: { existingTransactionId: "txn-1" } })],
    statementReconciliations: [],
    overlapImports: [{ id: "imp-earlier", sourceLabel: "UOB card activity" }]
  });
  // The account comes from what the person chose for this kind of file.
  const memory = { remembered: [{ key: "uob_credit_card_activity_csv|name:uob one card", accountId: ONE.id }] };
  const result = assess({ ...item, parsed: { ...item.parsed, rows: item.parsed.rows.map((row) => ({ ...row, note: "Card ending 1234" })) } }, preview, { memory });
  assert.equal(result.isReady, false);
  assert.ok(result.reasons.includes("earlier_import_overlaps"));
  assert.ok(result.reasons.includes("blocker:nothing-to-import"));
});

test("negative: wrong-card entries, a charge made again, entries no longer listed or estimates to reopen are not ready", () => {
  for (const [field, value, reason] of [
    ["wrongCardDuplicates", [{ transactionId: "txn-tap", confidence: "high" }], "wrong_card"],
    ["chargedAgainEntries", [{ transactionId: "txn-tap" }], "charged_again"],
    ["noLongerListedEntries", [{ transactionId: "txn-old" }], "no_longer_listed"],
    ["unlistedEstimates", [{ transactionId: "txn-est" }], "estimates_to_reopen"],
    ["unknownCategories", ["Pets"], "unknown_categories"],
    ["unknownAccounts", ["Mystery Card"], "unknown_accounts"],
    ["statementAccountMatches", [{ detectedAccountName: "X", accountId: ONE.id, accountName: ONE.name, matchedBy: "card_last4" }], "card_number_match"]
  ]) {
    const result = assess(statementItem(), cleanStatementPreview({ [field]: value }));
    assert.equal(result.isReady, false, field);
    assert.ok(result.reasons.includes(reason), `${field}: ${result.reasons}`);
  }
});

test("negative: a transfer to review, a row left out, a row inside a confirmed statement or a joint account's row is not ready", () => {
  const cases = [
    [previewRow({ rowId: "preview-1", transferMatch: { basis: "investment", accountId: LADYS.id, accountName: LADYS.name, date: "2026-05-03" } }), "transfer_to_review"],
    [previewRow({ rowId: "preview-1", commitStatus: "skipped", commitStatusExplicit: true }), "rows_left_out"],
    [previewRow({ rowId: "preview-1", certifiedStatement: { checkpointMonth: "2026-04", covered: false } }), "inside_confirmed_statement"],
    [previewRow({ rowId: "preview-1", accountId: JOINT.id, accountName: JOINT.name }), "shared_account"]
  ];
  for (const [row, reason] of cases) {
    const result = assess(statementItem(), cleanStatementPreview({ previewRows: [row] }));
    assert.equal(result.isReady, false, reason);
    assert.ok(result.reasons.includes(reason), `${reason}: ${result.reasons}`);
  }
  // A clear card-payment pair is linked by the commit as the review shows it
  // ticked: it does not stop a file.
  const clearPair = assess(statementItem(), cleanStatementPreview({
    previewRows: [previewRow({ rowId: "preview-1", entryType: "transfer", transferDirection: "in", transferMatch: { basis: "clear_pair", accountId: LADYS.id, accountName: LADYS.name, date: "2026-05-02" } })]
  }));
  assert.deepEqual(clearPair, { isReady: true, reasons: [] });
});

test("negative: a row saved to an account the file did not name for sure is not ready", () => {
  const result = assess(statementItem(), cleanStatementPreview({
    previewRows: [previewRow({ rowId: "preview-1", accountId: LADYS.id, accountName: LADYS.name })]
  }));
  assert.deepEqual(result.reasons, ["account_not_certain"]);
});

test("negative: a locked statement, a plain CSV, a copy, a file put off, an unreadable file or a file read by AI or from an image is never ready", () => {
  const resolutions = prepareReadyFile({ item: statementItem(), accounts: ACCOUNTS, memory: null }).resolutions;
  assert.deepEqual(findReasonsBeforePreview({ item: statementItem({ locked: true }), resolutions }), ["locked"]);
  assert.deepEqual(findReasonsBeforePreview({ item: statementItem({ parsed: null, csvText: "a,b" }), resolutions: [] }), ["no_bank_format"]);
  assert.deepEqual(findReasonsBeforePreview({ item: statementItem({ duplicate: true }), resolutions }), ["copy_in_queue"]);
  assert.deepEqual(findReasonsBeforePreview({ item: statementItem({ skipOrder: 1 }), resolutions }), ["skipped_for_now"]);
  assert.deepEqual(findReasonsBeforePreview({ item: statementItem({ unreadable: true, parsed: null }), resolutions: [] }), ["unreadable", "no_bank_format"]);
  assert.deepEqual(findReasonsBeforePreview({ item: statementItem({ readByAi: true }), resolutions }), ["read_by_ai"]);
  const image = statementItem();
  image.parsed = { ...image.parsed, ocrReview: { inferredAmounts: [] } };
  assert.deepEqual(findReasonsBeforePreview({ item: image, resolutions }), ["read_from_image"]);
  const notAddingUp = statementItem();
  notAddingUp.parsed = { ...notAddingUp.parsed, reconciliation: { printedTotalMinor: 100 }, warnings: ["Totals differ"] };
  assert.deepEqual(findReasonsBeforePreview({ item: notAddingUp, resolutions }), ["reader_warnings", "rows_do_not_add_up"]);
});

test("negative: an account guessed from the file's name, matched only by card number or still to choose is not certain", () => {
  const guessed = statementItem();
  guessed.parsed = { ...guessed.parsed, accountSource: "file_name" };
  assert.ok(findReasonsBeforePreview({ item: guessed, resolutions: prepareReadyFile({ item: guessed, accounts: ACCOUNTS, memory: null }).resolutions }).includes("account_not_certain"));

  const byCard = statementItem();
  byCard.parsed = { ...byCard.parsed, checkpoints: [{ accountName: "UOB VISA SIGNATURE", accountLast4: "4417", checkpointMonth: "2026-05" }] };
  const byCardResolutions = prepareReadyFile({ item: byCard, accounts: ACCOUNTS, memory: { cardLast4: [{ last4: "4417", accountId: ONE.id }] } }).resolutions;
  assert.equal(byCardResolutions[0].source, "card_last4");
  assert.deepEqual(findReasonsBeforePreview({ item: byCard, resolutions: byCardResolutions }), ["account_not_certain"]);

  const unknown = prepareReadyFile({ item: byCard, accounts: ACCOUNTS, memory: null }).resolutions;
  assert.equal(unknown[0].status, "needs_choice");
  assert.deepEqual(findReasonsBeforePreview({ item: byCard, resolutions: unknown }), ["account_not_certain"]);

  // The account the person chose for this kind of file last time is certain.
  const remembered = prepareReadyFile({ item: byCard, accounts: ACCOUNTS, memory: { remembered: [{ key: "uob_credit_card_pdf|last4:4417", accountId: ONE.id }] } });
  assert.deepEqual(findReasonsBeforePreview({ item: byCard, resolutions: remembered.resolutions }), []);
  assert.equal(remembered.statementCheckpoints[0].accountId, ONE.id);
});

test("whatever the review would block or ask about, the file is not ready", () => {
  const variants = [
    cleanStatementPreview({
      previewRows: [previewRow({ rowId: "p", commitStatus: "skipped", isStatementMatchResolved: true })],
      statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -6040, deltaMinor: 0, status: "matched", previousStatementImport: { importId: "imp-1", sourceLabel: "UOB", importedAt: "2026-06-01T00:00:00Z" } }]
    }),
    cleanStatementPreview({ statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: -6040, deltaMinor: 900, status: "missing_prior_statement" }] }),
    cleanStatementPreview({ previewRows: [previewRow({ rowId: "p", accountId: undefined, accountName: "Mystery" })] }),
    cleanStatementPreview({ previewRows: [previewRow({ rowId: "p", commitStatus: "needs_review" })] }),
    cleanStatementPreview({ statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: 0, status: "mismatch", deltaMinor: 5 }] }),
    cleanStatementPreview({ previewRows: [], statementReconciliations: [{ accountName: ONE.name, accountId: ONE.id, checkpointMonth: "2026-05", statementBalanceMinor: 0, status: "mismatch", deltaMinor: 5 }] })
  ];
  const item = statementItem();
  const prepared = prepareReadyFile({ item, accounts: ACCOUNTS, memory: null });
  for (const preview of variants) {
    const model = buildImportPreviewModel({
      accounts: ACCOUNTS,
      preview,
      previewRows: preview.previewRows,
      statementCheckpoints: prepared.statementCheckpoints,
      statementImportMeta: prepared.statementImportMeta,
      dismissedOverlapIds: [],
      unknownCategoryMode: "other"
    });
    const review = buildImportBlockers({
      previewModel: model,
      hasPreview: true,
      sourceType: "pdf",
      statementCheckpointCount: prepared.statementCheckpoints.length,
      unknownCategoryCount: preview.unknownCategories.length,
      isPreviewDirty: false,
      isSubmitting: false,
      isParsingStatement: false,
      areTotalsVisible: false,
      formatMoney: String
    });
    // Each variant is one the review itself stops or asks about...
    assert.ok(review.blockers.length > 0 || Boolean(review.commitQuestion), `no blocker for ${JSON.stringify(preview.previewRows.map((row) => row.rowId))}`);
    // ...and the file is never ready.
    const { isReady, reasons } = assessReadyFile({ item, prepared, preview, accounts: ACCOUNTS });
    assert.equal(isReady, false);
    assert.ok(reasons.some((reason) => reason.startsWith("blocker:") || reason.startsWith("asks:")), reasons.join(","));
  }
});

test("a file is checked with the review's preview request; a locked one or a failed preview is not ready and a locked one is never sent", async () => {
  const sent = [];
  const previewImport = async (input) => {
    sent.push(input);
    return { preview: cleanStatementPreview() };
  };
  const ready = await checkReadyFile({ item: statementItem(), accounts: ACCOUNTS, memory: null, ownerName: "Tim", previewImport });
  assert.equal(ready.assessment.isReady, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sourceType, "pdf");
  assert.equal(sent[0].defaultAccountName, ONE.name);
  assert.deepEqual(sent[0].statementFixes, []);
  assert.equal(sent[0].rows.length, 2);
  assert.equal(ready.commit.request.waitingFileId, "wf-1");

  const locked = await checkReadyFile({ item: statementItem({ locked: true }), accounts: ACCOUNTS, memory: null, ownerName: "Tim", previewImport });
  assert.deepEqual(locked.assessment, { isReady: false, reasons: ["locked"] });
  assert.equal(locked.commit, null);
  assert.equal(sent.length, 1);

  const failed = await checkReadyFile({
    item: statementItem(),
    accounts: ACCOUNTS,
    memory: null,
    ownerName: "Tim",
    previewImport: async () => {
      throw new Error("Import preview failed.");
    }
  });
  assert.deepEqual(failed.assessment.reasons, ["no_preview"]);
  assert.equal(failed.commit, null);
});

test("the queue splits into the ready files, in review order, and the rest; files still being checked are counted", () => {
  const queue = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d", duplicate: true }];
  const assessments = new Map([["a", { isReady: true }], ["b", { isReady: false }]]);
  const split = splitReadyFiles(queue, assessments);
  assert.deepEqual(split.ready.map((item) => item.id), ["a"]);
  assert.deepEqual(split.others.map((item) => item.id), ["b", "c", "d"]);
  assert.equal(split.checkingCount, 1);
});

function readyCheck(item) {
  return { item, assessment: { isReady: true, reasons: [] }, commit: { request: { sourceLabel: item.id } } };
}

test("Save all saves each file in order through its own commit, then its fill-in", async () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const calls = [];
  const outcome = await saveReadyFiles({
    items,
    recheck: async (item) => {
      calls.push(`check ${item.id}`);
      return readyCheck(item);
    },
    commit: async (request) => {
      calls.push(`commit ${request.sourceLabel}`);
      return { importId: `imp-${request.sourceLabel}` };
    },
    afterCommit: async (checked, result) => {
      calls.push(`fill ${result.importId}`);
      return { groupId: `g-${checked.item.id}` };
    }
  });
  assert.deepEqual(calls, ["check a", "commit a", "fill imp-a", "check b", "commit b", "fill imp-b", "check c", "commit c", "fill imp-c"]);
  assert.deepEqual(outcome.saved.map((entry) => entry.commitResult.importId), ["imp-a", "imp-b", "imp-c"]);
  assert.deepEqual(outcome.saved.map((entry) => entry.afterCommit.groupId), ["g-a", "g-b", "g-c"]);
  assert.equal(outcome.stopped, null);
  assert.deepEqual(outcome.untouched, []);
});

test("negative: one failing commit mid-batch keeps the earlier ones saved and reported and leaves the rest untouched", async () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const committed = [];
  const checked = [];
  const outcome = await saveReadyFiles({
    items,
    recheck: async (item) => {
      checked.push(item.id);
      return readyCheck(item);
    },
    commit: async (request) => {
      if (request.sourceLabel === "b") {
        throw new Error("The commit broke in this test.");
      }
      committed.push(request.sourceLabel);
      return { importId: `imp-${request.sourceLabel}` };
    }
  });
  assert.deepEqual(committed, ["a"]);
  assert.deepEqual(checked, ["a", "b"]);
  assert.deepEqual(outcome.saved.map((entry) => entry.item.id), ["a"]);
  assert.equal(outcome.stopped.item, items[1]);
  assert.equal(outcome.stopped.reason, "failed");
  assert.equal(outcome.stopped.message, "The commit broke in this test.");
  assert.ok(outcome.stopped.error instanceof Error);
  assert.deepEqual(outcome.untouched.map((item) => item.id), ["b", "c"]);
});

test("negative: a file no longer ready when its turn comes is not saved, and nothing after it is", async () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const committed = [];
  const outcome = await saveReadyFiles({
    items,
    recheck: async (item) => (item.id === "b" ? { item, assessment: { isReady: false, reasons: ["statement_does_not_match"] }, commit: null } : readyCheck(item)),
    commit: async (request) => {
      committed.push(request.sourceLabel);
      return { importId: `imp-${request.sourceLabel}` };
    }
  });
  assert.deepEqual(committed, ["a"]);
  assert.deepEqual(outcome.stopped, { item: items[1], reason: "changed" });
  assert.deepEqual(outcome.untouched.map((item) => item.id), ["b", "c"]);
});

test("a failed fill-in after a save does not stop Save all", async () => {
  const outcome = await saveReadyFiles({
    items: [{ id: "a" }, { id: "b" }],
    recheck: async (item) => readyCheck(item),
    commit: async (request) => ({ importId: `imp-${request.sourceLabel}` }),
    afterCommit: async () => {
      throw new Error("fill-in failed");
    }
  });
  assert.deepEqual(outcome.saved.map((entry) => entry.item.id), ["a", "b"]);
  assert.equal(outcome.stopped, null);
});

test("negative: a statement with an investment section beside a matching bank section is not ready", () => {
  const result = assess(statementItem(), cleanStatementPreview({
    investmentValues: [{ accountId: "acct-ifast", accountName: "iFAST", checkpointMonth: "2026-05", valueMinor: 1_000_000 }]
  }));
  assert.equal(result.isReady, false);
  assert.ok(result.reasons.includes("investment_value"), result.reasons.join(","));
  const withSection = statementItem();
  withSection.parsed = { ...withSection.parsed, checkpoints: [...withSection.parsed.checkpoints, { accountName: "iFAST", checkpointMonth: "2026-05", investmentValue: { valueMinor: 100 } }] };
  assert.ok(assess(withSection, cleanStatementPreview()).reasons.includes("investment_value"));
});

test("a failed commit says it was not saved only when the app itself refused it", () => {
  // The server's own words: its all-or-nothing batch failed.
  assert.equal(isCommitOutcomeUnknown(new Error("That account is archived.")), false);
  // No answer, or a platform page instead of the app's answer: unknown.
  assert.equal(isCommitOutcomeUnknown(new TypeError("Failed to fetch")), true);
  assert.equal(isCommitOutcomeUnknown(Object.assign(new Error("Timed out"), { name: "TimeoutError" })), true);
  assert.equal(isCommitOutcomeUnknown(Object.assign(new Error("HTTP 503"), { name: "ImportRequestError" })), true);
  assert.equal(isCommitOutcomeUnknown("boom"), true);
});

test("a check that never answers gives way to its fallback, so one stuck file cannot hold up the rest", async () => {
  const stuck = new Promise(() => {});
  assert.deepEqual(await withTimeout(stuck, 20, { assessment: { isReady: false, reasons: ["no_answer"] } }), { assessment: { isReady: false, reasons: ["no_answer"] } });
  assert.equal(await withTimeout(Promise.resolve("answer"), 1000, "late"), "answer");
});

test("negative: a file Save all is saving is never the next file to open", () => {
  const queue = [
    { id: "statement", sourceType: "pdf", fileName: "a.pdf", parsed: { checkpoints: [{ checkpointMonth: "2026-04" }], rows: [] } },
    { id: "ready-1", sourceType: "pdf", fileName: "b.pdf", parsed: { checkpoints: [{ checkpointMonth: "2026-05" }], rows: [] } },
    { id: "ready-2", sourceType: "csv", fileName: "c.csv", parsed: { rows: [] } }
  ];
  assert.equal(findNextIntakeItem(queue, "statement")?.id, "ready-1");
  assert.equal(findNextIntakeItem(queue, "statement", new Set(["ready-1", "ready-2"])), undefined);
  assert.equal(findNextIntakeItem(queue, null, new Set(["ready-1"]))?.id, "statement");
});
