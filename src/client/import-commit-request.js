// The one place an import commit's request is built, from a file's review
// state: the commit button (imports-panel.jsx handleCommit) and "Save all"
// for files that look right (import-ready-files.js) both send exactly this,
// so a file saved without opening it is saved as its review would save it.
import { buildAccountMemoryWrites } from "./import-account-memory-model";
import { selectChargedAgainReplacements } from "./import-charged-again-model";

const DEFAULT_SOURCE_LABEL = "Imported CSV";

/**
 * @param {object} input
 * @param {object} input.preview the server's preview
 * @param {object[]} input.previewRows the rows as reviewed
 * @param {object} input.previewModel buildImportPreviewModel's facts
 * @param {object[]} input.statementCheckpoints
 * @param {{ sourceType: string, parserKey: string }} input.statementImportMeta
 * @param {string} input.sourceLabel the label the review shows (the preview's own wins)
 * @param {string} [input.importNote]
 * @param {Record<string, string>} [input.chargedAgainChoices]
 * @param {object[]} [input.accountResolutions] resolveImportAccounts' answer for the file
 * @param {object[]} [input.accounts]
 * @param {string} [input.waitingFileId] the waiting file the commit deletes
 * @param {string} [input.previousAction] the diagnostics' last action
 * @returns {{ request: object | null, rowsToCommit: object[], accountMemoryWrites: object[], chargedAgainReplacements: object[], noLongerListedEntries: object[], wrongCardDuplicates: object[], committedSourceLabel: string }}
 *   request is null when the commit has nothing to save
 */
export function buildImportCommitRequest({
  preview,
  previewRows,
  previewModel,
  statementCheckpoints,
  statementImportMeta,
  sourceLabel,
  importNote = "",
  chargedAgainChoices = {},
  accountResolutions = [],
  accounts = [],
  waitingFileId = undefined,
  previousAction = ""
}) {
  // `needs_review` and `skipped` rows stay out of the commit payload. They
  // still matter during preview because they affect statement reconciliation.
  const rowsToCommit = previewRows.filter((row) => row.commitStatus !== "skipped" && row.commitStatus !== "needs_review");
  const noLongerListedEntries = previewModel.noLongerListedEntriesToRemove;
  const reopenedEstimates = previewModel.reopenedEstimates;
  const wrongCardDuplicates = previewModel.wrongCardDuplicatesToRemove;
  const chargedAgainReplacements = selectChargedAgainReplacements(preview, chargedAgainChoices);
  const committedSourceLabel = preview?.sourceLabel ?? sourceLabel;
  const accountMemoryWrites = buildAccountMemoryWrites({
    resolutions: accountResolutions,
    statementCheckpoints,
    previewRows,
    accounts
  });
  const base = { rowsToCommit, accountMemoryWrites, chargedAgainReplacements, noLongerListedEntries, wrongCardDuplicates, committedSourceLabel };
  if (!rowsToCommit.length && !statementCheckpoints.length && !noLongerListedEntries.length && !reopenedEstimates.length && !wrongCardDuplicates.length) {
    return { ...base, request: null };
  }
  const isStatement = statementImportMeta.sourceType === "pdf";
  const statementReconciliations = previewModel.statementReconciliations;
  return {
    ...base,
    request: {
      accountMemory: accountMemoryWrites,
      sourceLabel: committedSourceLabel,
      sourceType: statementImportMeta.sourceType,
      parserKey: statementImportMeta.parserKey,
      note: importNote,
      statementCheckpoints,
      statementControlRows: isStatement ? previewRows : undefined,
      statementReconciliations: isStatement ? statementReconciliations : undefined,
      statementFixes: isStatement ? preview?.statementDiagnosis?.appliedFixes ?? [] : [],
      noLongerListedEntries,
      reopenedEstimates,
      wrongCardDuplicates,
      chargedAgainReplacements,
      reviewedRows: previewRows,
      rows: rowsToCommit,
      waitingFileId,
      diagnosticContext: {
        source: "import_commit",
        action: `Commit import: ${committedSourceLabel || DEFAULT_SOURCE_LABEL} (${rowsToCommit.length} rows, ${statementImportMeta.sourceType})`,
        previousAction,
        requestContext: {
          sourceLabel: committedSourceLabel,
          sourceType: statementImportMeta.sourceType,
          parserKey: statementImportMeta.parserKey,
          rowCount: rowsToCommit.length,
          checkpointCount: statementCheckpoints.length,
          statementControlRowCount: isStatement ? previewRows.length : 0,
          statementReconciliationCount: isStatement ? statementReconciliations.length : 0
        }
      }
    }
  };
}
