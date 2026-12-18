// Files that look right (DOMAIN.md "Ready File"; docs/flows/imports-flow.md,
// "Files that look right"). When several files wait in Imports, each one is
// previewed in the background exactly as its review would preview it, and
// this model decides from that preview whether the file can be saved with
// the others under one "Save all" tap. It reads the review's own rules
// (buildImportPreviewModel, buildImportBlockers) so it can never call a
// file ready that its review would stop, warn on or ask about; on top of
// them it refuses anything the review would show for the person to look at
// or decide. When in doubt a file is not ready: it goes through its review
// one by one, as before. Pure: no request, no state.
import { applyRememberedAccounts, resolveImportAccounts } from "./import-account-memory-model";
import { buildImportBlockers } from "./import-blockers-model";
import { buildImportCommitRequest } from "./import-commit-request";
import { findRepeatedPreviewRows } from "./import-repeated-rows-model";
import { buildImportPreviewModel, isLedgerMatchedPreviewRow } from "./import-preview-model";

// What a ready file's commit may save: new rows, the bank's word on entries
// already in the books, or a statement balance whose rows are all in the
// books already. Never a statement saved before again (it asks), and never
// an investment statement's value (it has its own checks).
const READY_COMMIT_KINDS = new Set(["rows", "certify_rows", "covered_checkpoint", "empty_checkpoint"]);

// The review's defaults for a file just opened: nothing dismissed, kept,
// confirmed or chosen yet.
const FRESH_REVIEW = {
  dismissedOverlapIds: [],
  unknownCategoryMode: "other",
  keepsNoLongerListedEntries: false,
  confirmedWrongCardIds: []
};

/**
 * Why a queued file cannot be ready before anything is asked of the server.
 * The order is the order the reasons are listed in.
 *
 * @param {{ item: object, resolutions: object[] }} input
 * @returns {string[]} reason codes; empty when the file may be previewed
 */
export function findReasonsBeforePreview({ item, resolutions }) {
  const reasons = [];
  if (item.unreadable) reasons.push("unreadable");
  if (item.duplicate) reasons.push("copy_in_queue");
  // A locked statement needed the person for its password: they look at it.
  if (item.locked) reasons.push("locked");
  // "Skip for now": the person put it off after looking at it.
  if (item.skipOrder) reasons.push("skipped_for_now");
  const parsed = item.parsed;
  if (!parsed) {
    // A plain CSV needs its columns mapped.
    reasons.push("no_bank_format");
    return reasons;
  }
  if (item.readByAi) reasons.push("read_by_ai");
  if (parsed.ocrReview) reasons.push("read_from_image");
  if (parsed.warnings?.length) reasons.push("reader_warnings");
  if (parsed.reconciliation) reasons.push("rows_do_not_add_up");
  if (!parsed.rows?.length && !parsed.checkpoints?.length) reasons.push("nothing_read");
  if (!isAccountCertain({ parsed, resolutions })) reasons.push("account_not_certain");
  return reasons;
}

// Every account the file names is known for sure: by its exact name, as
// the file itself says it, or the account the person chose for this kind of
// file last time. A guess from the file's name, a card-number match the
// person never confirmed, or an account still to choose is not certain.
function isAccountCertain({ parsed, resolutions }) {
  if (parsed.accountSource || !resolutions.length) {
    return false;
  }
  return resolutions.every((resolution) => (
    !resolution.isGuess
    && resolution.accountId
    && (resolution.source === "name" || resolution.source === "memory")
  ));
}

/**
 * The file as its review opens it: its accounts resolved and filled in the
 * same way (applyRememberedAccounts), and what the preview request sends.
 *
 * @param {{ item: object, accounts: object[], memory: object | null }} input
 */
export function prepareReadyFile({ item, accounts, memory }) {
  const resolutions = resolveImportAccounts({ parsed: item.parsed, accounts, memory });
  const parsed = item.parsed ? applyRememberedAccounts(item.parsed, resolutions, accounts) : null;
  const sourceType = item.sourceType;
  const statementCheckpoints = sourceType === "pdf" ? parsed?.checkpoints ?? [] : [];
  return {
    resolutions,
    parsed,
    statementCheckpoints,
    statementImportMeta: {
      sourceType,
      parserKey: parsed?.parserKey ?? "generic_csv",
      ...(parsed?.accountSource ? { accountSource: parsed.accountSource } : {})
    },
    sourceLabel: parsed?.sourceLabel ?? item.fileName,
    // As handleLoadIntakeItem picks it.
    defaultAccountName: parsed?.checkpoints?.[0]?.accountName ?? parsed?.rows?.[0]?.accountName ?? ""
  };
}

/**
 * Whether a previewed file is ready to save without opening it, and every
 * reason it is not. `preview` is the server's answer to the same preview
 * request the review sends (null when it failed).
 *
 * @param {{ item: object, prepared: ReturnType<typeof prepareReadyFile>, preview: object | null, accounts: object[] }} input
 * @returns {{ isReady: boolean, reasons: string[] }}
 */
export function assessReadyFile({ item, prepared, preview, accounts }) {
  const reasons = findReasonsBeforePreview({ item, resolutions: prepared.resolutions });
  if (!preview) {
    reasons.push("no_preview");
    return { isReady: false, reasons };
  }
  const previewRows = preview.previewRows ?? [];
  const { statementCheckpoints, statementImportMeta } = prepared;
  const model = buildReviewModel({ preview, prepared, accounts });
  const blockers = buildImportBlockers({
    previewModel: model,
    hasPreview: true,
    sourceType: statementImportMeta.sourceType,
    statementCheckpointCount: statementCheckpoints.length,
    unknownCategoryCount: preview.unknownCategories?.length ?? 0,
    isPreviewDirty: false,
    isSubmitting: false,
    isParsingStatement: false,
    hasOcrRecovery: Boolean(prepared.parsed?.reconciliation),
    areTotalsVisible: false,
    formatMoney: String
  });
  const add = (condition, code) => {
    if (condition && !reasons.includes(code)) reasons.push(code);
  };

  // What the review itself stops on or asks about.
  for (const blocker of blockers.blockers) {
    add(true, `blocker:${blocker.kind}`);
  }
  add(Boolean(blockers.commitQuestion), `asks:${blockers.commitQuestion?.kind}`);
  add(!READY_COMMIT_KINDS.has(model.commitKind), `commit:${model.commitKind}`);
  add(model.isInvestmentStatement, "investment_statement");
  // A statement with an investment section saves what that account was
  // worth, which the person reads in its review: never unseen, even beside
  // a bank section that matches.
  add(Boolean(preview.investmentValues?.length) || statementCheckpoints.some((checkpoint) => checkpoint.investmentValue), "investment_value");

  // A statement: every card matched its printed balance, chained to the
  // statement before it, with nothing the check would suggest changing.
  const isStatement = statementImportMeta.sourceType === "pdf";
  if (isStatement) {
    add(!model.statementReconciliations.length, "statement_not_checked");
    add(model.statementReconciliations.some((card) => card.status !== "matched"), "statement_does_not_match");
  }
  add(Boolean(preview.statementDiagnosis?.findings?.length), "statement_suggestions");
  add(Boolean(preview.statementAccountMatches?.length), "card_number_match");

  // Anything the review shows for the person to look at or decide.
  add(Boolean(preview.unknownAccounts?.length), "unknown_accounts");
  add(Boolean(preview.unknownCategories?.length), "unknown_categories");
  add(model.needsReviewPreviewRowCount > 0, "rows_to_check");
  add(model.previewReconciliationRowCount > 0, "possible_duplicates");
  add(model.certifiedConflictRows.length > 0, "certified_conflicts");
  add(previewRows.some((row) => row.certifiedStatement && !row.certifiedStatement.covered), "inside_confirmed_statement");
  add(previewRows.some((row) => row.commitStatus === "skipped" && !isLedgerMatchedPreviewRow(row)), "rows_left_out");
  add(previewRows.some((row) => row.transferMatch && row.transferMatch.basis !== "clear_pair"), "transfer_to_review");
  add(Boolean(preview.noLongerListedEntries?.length), "no_longer_listed");
  add(Boolean(preview.unlistedEstimates?.length), "estimates_to_reopen");
  add(Boolean(preview.wrongCardDuplicates?.length), "wrong_card");
  add(Boolean(preview.chargedAgainEntries?.length), "charged_again");
  // An earlier import covering the same days: on an activity export that is
  // a possible copy. A statement whose every card matches its printed
  // balance has proved its rows, so the overlap is only context there.
  add(model.visibleOverlapImports.length > 0 && !(isStatement && isEveryCardMatched(model)), "earlier_import_overlaps");
  add(!isStatement && findRepeatedPreviewRows(previewRows).length > 0, "repeated_rows");

  // Every row it saves lands on an account the file named for sure, with
  // that account's own owner: a joint account's owner would be the page's
  // default, which the person has not seen.
  const certainAccountIds = new Set(prepared.resolutions.map((resolution) => resolution.accountId));
  const rowsToSave = previewRows.filter((row) => row.commitStatus !== "skipped" && row.commitStatus !== "needs_review");
  add(rowsToSave.some((row) => !row.accountId || !certainAccountIds.has(row.accountId)), "account_not_certain");
  add(model.statementReconciliations.some((card) => card.accountId && !certainAccountIds.has(card.accountId)), "account_not_certain");
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  add(rowsToSave.some((row) => isJointAccount(accountById.get(row.accountId)) || !row.ownerName), "shared_account");

  return { isReady: reasons.length === 0, reasons };
}

/**
 * The commit a ready file sends: the same request the review's commit
 * button would build from the same preview (buildImportCommitRequest).
 *
 * @param {{ item: object, prepared: ReturnType<typeof prepareReadyFile>, preview: object, accounts: object[] }} input
 */
export function buildReadyFileCommit({ item, prepared, preview, accounts }) {
  return buildImportCommitRequest({
    preview,
    previewRows: preview.previewRows ?? [],
    previewModel: buildReviewModel({ preview, prepared, accounts }),
    statementCheckpoints: prepared.statementCheckpoints,
    statementImportMeta: prepared.statementImportMeta,
    sourceLabel: prepared.sourceLabel,
    accountResolutions: prepared.resolutions,
    accounts,
    waitingFileId: item.waitingFile?.id
  });
}

/**
 * The queue split for the page: the files ready to save together (in
 * review order, as they will be saved), and the files that wait for their
 * review one by one (any still being checked among them).
 *
 * @param {object[]} orderedQueue the queue in review order (orderIntakeQueue)
 * @param {Map<string, { isReady: boolean }>} assessments by queue item id
 */
export function splitReadyFiles(orderedQueue, assessments) {
  const ready = [];
  const others = [];
  let checkingCount = 0;
  for (const item of orderedQueue) {
    const assessment = assessments.get(item.id);
    if (assessment?.isReady) {
      ready.push(item);
    } else {
      others.push(item);
      if (!assessment && !item.duplicate && !item.unreadable) checkingCount += 1;
    }
  }
  return { ready, others, checkingCount };
}

function buildReviewModel({ preview, prepared, accounts }) {
  return buildImportPreviewModel({
    accounts,
    preview,
    previewRows: preview.previewRows ?? [],
    statementCheckpoints: prepared.statementCheckpoints,
    statementImportMeta: prepared.statementImportMeta,
    ...FRESH_REVIEW
  });
}

function isEveryCardMatched(model) {
  return model.statementReconciliations.length > 0
    && model.statementReconciliations.every((card) => card.status === "matched");
}

function isJointAccount(account) {
  return !account || Boolean(account.isJoint) || !account.ownerLabel || account.ownerLabel === "Shared";
}

/**
 * Whether a failed commit may still have been saved: the request never got
 * an answer (a network error or a timeout), or the answer was not the app's
 * own refusal (a platform error page). A refusal the server words itself is
 * its all-or-nothing batch failing, so nothing was saved.
 *
 * @param {unknown} error
 */
export function isCommitOutcomeUnknown(error) {
  if (!(error instanceof Error)) {
    return true;
  }
  return error.name === "TypeError" || error.name === "AbortError" || error.name === "TimeoutError" || error.name === "ImportRequestError";
}
