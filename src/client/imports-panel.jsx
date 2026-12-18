// First, so these rules load before the stylesheets the modules below import.
import "./imports-route.css";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useHashTarget } from "./use-hash-target";

import { messages } from "./copy/en-SG";
import { importMessages } from "./copy/en-SG-imports";
import { EmptyState } from "./ui-states";
import { commitImportBatch, fetchImportAccountMemory, previewImportBatch, rollbackImportBatch } from "./import-api";
import { applyRememberedAccounts, resolveImportAccounts } from "./import-account-memory-model";
import { FOLDER_FILE_LIMIT, readDroppedEntries, readPickedFolder, sortImportFiles, takeDropEntries } from "./import-folder-files";
import { buildVisitFileRecord, buildVisitSummary, shouldShowVisitCard } from "./import-visit-model";
import { ImportVisitCard } from "./import-visit-card";
import { fetchWaitingFile, removeWaitingFile } from "./waiting-files-api";
import { selectWaitingFilesToPull } from "./waiting-files-model";
import { ImportRecentHistorySection } from "./import-history";
import { ImportInboxSection, ImportIntakeQueueSection } from "./import-inbox";
import { findRepeatedPreviewRows } from "./import-repeated-rows-model";
import { createOcrProgressTracker } from "./import-ocr-progress";
import { useNewLookImportsStyles } from "./new-look-switch";
import { listAfterImportItems, summarizeAfterImportCheck } from "./import-after-check-model";
import { requestCheckup } from "./check-api";
import { requestImportFillIns, undoImportFillIns } from "./ask-habits-api";
import { buildAskLocation } from "./app-routing";
import { listOf } from "./copy/wording";
import { buildIntakeQueueItem, orderIntakeQueue, summarizeIntakeQueue } from "./import-intake-model";
import { buildEarlierImportLines, buildRecentImportModel, filterRecentImportsByAccount, getRecentImportAccountOptions } from "./import-history-model";
import { classifyImportFile } from "./import-file-classifier";
import { buildImportAccountCreationRefreshPlan } from "./import-refresh-plan";
import { buildImportWorkflowModel } from "./import-workflow-model";
import { buildImportBlockers } from "./import-blockers-model";
import { buildImportCommitRequest } from "./import-commit-request";
import { READY_CHECK_TIMEOUT_MS, checkReadyFile, saveReadyFiles, useReadyFileChecks, withTimeout } from "./import-ready-files";
import { readPdfStatementForIntake, tagIntakeItem } from "./import-pdf-intake";
import { isCommitOutcomeUnknown, splitReadyFiles } from "./import-ready-files-model";
import { ImportReadyFilesSection } from "./import-ready-files-section";
import { unmaskedMoney } from "./formatters";
import { useMoneyPrivacy } from "./money-privacy";
import { initialSplitCleanupState, splitCleanupReducer } from "./import-split-cleanup-model";
import {
  getStatementPreviewAutoRefreshKey,
  shouldAutoRefreshStatementPreview,
  shouldPreserveStatementPreviewOnRefreshError
} from "./import-preview-auto-refresh";
import { ImportMappingStage } from "./import-mapping-stage";
import { buildImportPreviewModel, countRowsToImport, getImportRowsOwnerName } from "./import-preview-model";
import { ImportFileCard } from "./import-file-card";
import { buildStatementTitle, ImportPreviewReview } from "./import-preview-review";
import { ImportPreviewRowsTable } from "./import-preview-rows-table";
import { ImportCommitBar } from "./import-commit-bar";
import { useNewLook } from "./new-look-switch";
import { holdPageFlag, PAGE_FLAG } from "./page-flags";
import { ImportDoneCard, ImportStepper } from "./import-stages";
import { ImportBatchBar, ImportProgressSheet, useImportStickyBar } from "./import-batch-bar";
import {
  buildImportBatchFiles,
  describeCommitLabel,
  describeImportFileLabel,
  describeIntakeItemLabel,
  findNextIntakeItem,
  skipIntakeItem
} from "./import-batch-model";
import { useImportBlockerKeys } from "./import-blocker-keys";
import { jumpToImportTarget, revealAndFocus } from "./import-jump";
import { buildImportDoneSummary, countRemovedByStatement } from "./import-done-model";
import { isInboxOpenByDefault } from "./import-inbox-model";
import { usePageFileDrop } from "./import-page-drop";
import { useFollowingFold } from "./use-following-fold";
import { useMediaQuery } from "./use-viewport";
import {
  getProvenStatementFixes,
  getStatementFixKey,
  readAutomaticStatementFixes,
  writeAutomaticStatementFixes
} from "./statement-fix-preference";
import { ImportSelectFileStage } from "./import-select-file-stage";
import { ImportStatementRecovery } from "./import-statement-recovery";
import { buildInferredAmountKeys, InferredAmountsContext } from "./import-inferred-amounts";
import { buildRecoveryImportRow, buildStatementRecovery } from "./import-statement-recovery-model";
import { moniesClient } from "./monies-client-service";
import { LockedStatementDialog } from "./locked-statement-dialog";
import {
  LockedStatementSkipped,
  createBatchPasswordKeeper,
  createPdfUnlocker
} from "./pdf-unlock";
import { AccountDialog } from "./account-dialog";
import { inferStatementAccountKind, inferStatementInstitution } from "./statement-account-hints";
import { formatAccountSelectLabel } from "./account-display";
import { saveAccount } from "./accounts-api";
import { inspectCsv } from "../lib/csv";
import {
  parseCitibankActivityCsv,
  parseHsbcActivityCsv,
  parseCurrentTransactionSpreadsheet,
  parseOcbcActivityCsv,
  canRecognizeCitibankActivityCsv,
  parseStatementText,
  statementRowsToCsv
} from "../lib/statement-import";
import { useRouteWorkReport } from "./use-route-work-status";
import { IMPORT_EXPLAIN_MAX_BYTES, fitStatementText, jsonBodyBytes } from "./input-limits";
import { limitsCopy } from "./copy/limits-copy";
import { chargedAgainReplacedIds, countEntriesRemovedOnCommit, selectChargedAgainReplacements } from "./import-charged-again-model";

const DEFAULT_SOURCE_LABEL = "Imported CSV";
const DEFAULT_STATEMENT_IMPORT_META = { sourceType: "csv", parserKey: "generic_csv" };
const DEFAULT_UNKNOWN_CATEGORY_MODE = "other";
const { format: formatService, imports: importService } = moniesClient;
// Below this width the import bar scrolls away and the commit bar's count
// opens the import progress sheet (import-review.css uses the same 767 px).
const IMPORT_PHONE_QUERY = "(max-width: 767px)";

// Without the shell's refresh notice (isolated renders), a failed refresh
// is dropped.
function runQuietly(task, _retry) {
  return Promise.resolve().then(task).catch(() => null);
}

function buildImportPreviewError(error, fallbackMessage = "Import preview failed.") {
  if (!(error instanceof Error)) {
    return { message: fallbackMessage };
  }

  const requestError = /** @type {Error & { diagnosticHref?: string, diagnosticId?: string }} */ (error);
  return {
    message: requestError.message || fallbackMessage,
    diagnosticHref: requestError.diagnosticHref,
    diagnosticId: requestError.diagnosticId
  };
}

function filterDeletedDiagnosticLedgerRowsFromPreview(preview, deletedLedgerIds) {
  if (!preview || !deletedLedgerIds?.size || !Array.isArray(preview.statementReconciliations)) {
    return preview;
  }

  return {
    ...preview,
    statementReconciliations: preview.statementReconciliations.map((reconciliation) => ({
      ...reconciliation,
      reconciliationBreakdown: filterDeletedDiagnosticRowsFromBreakdown(
        reconciliation.reconciliationBreakdown,
        deletedLedgerIds
      )
    }))
  };
}

function filterDeletedDiagnosticRowsFromBreakdown(breakdown, deletedLedgerIds) {
  if (!breakdown?.periodExistingLedgerRows?.length) {
    return breakdown;
  }

  const periodExistingLedgerRows = breakdown.periodExistingLedgerRows.filter((row) => !deletedLedgerIds.has(row.id));
  if (periodExistingLedgerRows.length === breakdown.periodExistingLedgerRows.length) {
    return breakdown;
  }

  return {
    ...breakdown,
    periodExistingLedgerRows,
    periodExistingLedgerRowCount: periodExistingLedgerRows.length,
    statementPeriodExistingRowsMinor: periodExistingLedgerRows.reduce(
      (totalMinor, row) => totalMinor + Number(row.signedAmountMinor ?? 0),
      0
    )
  };
}

// Read alongside docs/import-summary-code-glossary.md.
// This component is intentionally the import workflow "orchestrator":
// - stage 1 collects source rows and default import ownership/account choices
// - stage 2 maps CSV columns into the app's import schema
// - stage 3 reviews the server-built preview before commit
export function ImportsPanel({ importsPage, viewId, viewLabel, accounts, categories, people, onRefresh, runBackgroundRefresh = runQuietly }) {
  // The new look's styles for this page, in before its first frame.
  useNewLookImportsStyles();
  // Imports can mount while the route payload is still hydrating, so keep a
  // minimal local shape instead of assuming the page slice is already present.
  const safeImportsPage = importsPage ?? {
    recentImports: [],
    importInbox: null,
    pendingSplitMatchCount: 0,
    rollbackPolicy: ""
  };
  const navigate = useNavigate();
  const { areTotalsVisible } = useMoneyPrivacy();
  // Draft metadata chosen by the user before preview.
  const [sourceLabel, setSourceLabel] = useState(DEFAULT_SOURCE_LABEL);
  const [importNote, setImportNote] = useState("");
  const [csvText, setCsvText] = useState("");
  const [defaultAccountName, setDefaultAccountName] = useState(accounts[0]?.name ?? "");
  const [ownershipType, setOwnershipType] = useState("direct");
  const [ownerName, setOwnerName] = useState(people[0]?.name ?? "");
  const [unknownCategoryMode, setUnknownCategoryMode] = useState(DEFAULT_UNKNOWN_CATEGORY_MODE);
  const [columnMappings, setColumnMappings] = useState({});

  // Preview payload returned by the server after entry reconciliation, category
  // matching, and account resolution.
  const [preview, setPreview] = useState(null);
  const [previewRows, setPreviewRows] = useState([]);
  const [previewError, setPreviewError] = useState(/** @type {string | { message: string, diagnosticHref?: string, diagnosticId?: string }} */ (""));
  const [aiMismatchExplanations, setAiMismatchExplanations] = useState([]);
  const [isExplainingMismatch, setIsExplainingMismatch] = useState(false);
  const [aiDuplicateScores, setAiDuplicateScores] = useState([]);
  const [isRankingDuplicates, setIsRankingDuplicates] = useState(false);
  const [statementCheckpoints, setStatementCheckpoints] = useState([]);
  const [statementImportMeta, setStatementImportMeta] = useState(DEFAULT_STATEMENT_IMPORT_META);
  const [statementWarnings, setStatementWarnings] = useState([]);
  // Printed totals and evidence for a statement whose readable rows did not
  // add up (ParsedStatementImport.reconciliation); null otherwise.
  const [statementReconciliation, setStatementReconciliation] = useState(null);
  // Amounts OCR could not read, taken from the statement's total; the rows
  // that still carry them are marked for the user to check.
  const [inferredAmounts, setInferredAmounts] = useState([]);
  const inferredAmountKeys = useMemo(() => buildInferredAmountKeys(inferredAmounts), [inferredAmounts]);
  const [allowAiStatementFallback, setAllowAiStatementFallback] = useState(false);

  // UI-only workflow state: upload progress, modal dialogs, and navigation aids.
  const [uploadStatus, setUploadStatus] = useState(null);
  const [isParsingStatement, setIsParsingStatement] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [accountDialog, setAccountDialog] = useState(null);
  const [accountDialogError, setAccountDialogError] = useState("");
  const [pendingStatementAccountName, setPendingStatementAccountName] = useState("");
  // Recent imports starts closed: it is audit context, not the next step.
  // An investment statement's figure on Summary ("Open the statement",
  // figure-menu-model.js) opens it at that account's imports
  // (?import_account=<account name>#import-history).
  const [linkedImportAccount] = useState(readLinkedImportAccount);
  const [recentImportsOpen, setRecentImportsOpen] = useState(linkedImportAccount !== null);
  const [recentImportPage, setRecentImportPage] = useState(1);
  const [recentImportAccountFilter, setRecentImportAccountFilter] = useState(linkedImportAccount ?? "");
  useHashTarget(recentImportsOpen);
  const [recentImportStatus, setRecentImportStatus] = useState(null);
  const [isRecentImportsRefreshing, setIsRecentImportsRefreshing] = useState(false);
  const [optimisticRecentImport, setOptimisticRecentImport] = useState(null);
  const [postImportSplitMatchCount, setPostImportSplitMatchCount] = useState(null);
  const [postImportSplitMatchMonth, setPostImportSplitMatchMonth] = useState("");
  const [splitCleanup, dispatchSplitCleanup] = useReducer(splitCleanupReducer, initialSplitCleanupState);
  const splitCleanupCommitCountRef = useRef(0);
  const [dismissedOverlapIds, setDismissedOverlapIds] = useState([]);
  // The suggestions the user chose to keep as they are. The approved fixes
  // themselves live in statementFixesRef and the preview's appliedFixes.
  const [dismissedStatementFindingIds, setDismissedStatementFindingIds] = useState([]);
  const [keepsNoLongerListedEntries, setKeepsNoLongerListedEntries] = useState(false);
  // Apple Pay entries on the wrong card (preview.wrongCardDuplicates): the
  // ones the user confirmed removing and the ones they chose to keep.
  const [wrongCardChoices, setWrongCardChoices] = useState({ confirmed: [], kept: [] });
  // Entries charged again at a different amount (preview.chargedAgainEntries):
  // the person's pick per entry id; unpicked ones keep both. The ref is what
  // a statement's preview request sends, so its check follows the picks.
  const [chargedAgainChoices, setChargedAgainChoices] = useState({});
  const chargedAgainChoicesRef = useRef({});
  // A statement's rows are read-only in its card sections; this opens the
  // full row editor.
  const [isEditingStatementRows, setIsEditingStatementRows] = useState(false);
  // The queued file in review, what the last commit did (the Done step), and
  // whether Bring files is open while a parsed file is in review.
  const [activeIntakeItemId, setActiveIntakeItemId] = useState(null);
  const [lastCommitSummary, setLastCommitSummary] = useState(null);
  const [isBringFilesOpen, setIsBringFilesOpen] = useState(false);
  // "Fix it for me", and which fixes it already applied in this review (so an
  // Undo is not re-applied on the next refresh).
  const [isAutomaticStatementFixes, setIsAutomaticStatementFixes] = useState(readAutomaticStatementFixes);
  const [autoAppliedStatementFixCount, setAutoAppliedStatementFixCount] = useState(0);
  const autoAppliedStatementFixKeysRef = useRef(new Set());
  const [intakeQueue, setIntakeQueue] = useState([]);
  // This session's batch: the files committed so far (the done file
  // chips), how many changes the file in review has that switching files
  // would drop, and a blocker jump waiting for its section to open.
  const [committedBatchFiles, setCommittedBatchFiles] = useState([]);
  // Locked statements (pdf-unlock.js). The question on screen holds no
  // password, only what is asked; `resolve` hands the answer to the file's
  // read. Several files ask one after the other. The names of the files the
  // person skipped stay as chips for this batch. A password kept "for my
  // other locked files" lives in the keeper, in memory, until the batch ends
  // or the page is left.
  const [lockedPrompt, setLockedPrompt] = useState(null);
  const [skippedLockedFiles, setSkippedLockedFiles] = useState([]);
  const lockedPromptChainRef = useRef(Promise.resolve());
  const lockedFileCountRef = useRef(0);
  const batchPasswordRef = useRef(null);
  batchPasswordRef.current ??= createBatchPasswordKeeper();
  // Whether the user typed the source label (or took one from the inbox).
  const isSourceLabelChosenRef = useRef(false);
  const [reviewChangeCount, setReviewChangeCount] = useState(0);
  const [pendingJumpTarget, setPendingJumpTarget] = useState(null);
  const panelRef = useRef(null);
  const batchBarRef = useRef(null);
  // Moving through the batch: the file a commit opens next (opened once the
  // commit's reset has rendered), the phone's progress sheet and what to do
  // once it has closed, the order of the blocker last jumped to (J and K
  // carry on from it), and the file in review as it was read, so "Skip for
  // now" can queue a file that was not dropped with others.
  const [pendingNextItemId, setPendingNextItemId] = useState(null);
  const [isProgressSheetOpen, setIsProgressSheetOpen] = useState(false);
  const [afterProgressSheet, setAfterProgressSheet] = useState(null);
  const blockerCursorRef = useRef(null);
  const currentImportSourceRef = useRef(null);
  const isPhoneLayout = useMediaQuery(IMPORT_PHONE_QUERY);
  const [jumpToSkippedRowsRequestKey, setJumpToSkippedRowsRequestKey] = useState(0);
  const fileInputRef = useRef(null);
  const mappingSectionRef = useRef(null);
  const previewSectionRef = useRef(null);
  const hasAutoScrolledMappingRef = useRef(false);
  const hasAutoScrolledPreviewRef = useRef(false);
  const lastPreviewHydratedAtRef = useRef(0);
  const lastStatementPreviewAutoRefreshRef = useRef({ key: "", at: 0 });
  const lastStatementPreviewSnapshotRef = useRef("");
  const lastImportActionRef = useRef("");
  const lastAutoPreviewCitibankSignatureRef = useRef("");
  const deletedDiagnosticLedgerIdsRef = useRef(new Set());
  // Mapping several statement account labels can fire back-to-back preview
  // requests. Keep an immediate source of truth for the mapping handlers and
  // ignore any response superseded by a newer preview request.
  const previewRowsRef = useRef(previewRows);
  const statementCheckpointsRef = useRef(statementCheckpoints);
  // Statement fixes the user approved: sent with every preview so the check
  // shows their result; the commit sends the preview's appliedFixes.
  const statementFixesRef = useRef([]);
  const previewRequestSequenceRef = useRef(0);
  // What "Check my books" finds after a save (doubles, transfers with no
  // other side). Read once after the person's own save, never on page load.
  const [afterImportCheck, setAfterImportCheck] = useState(null);
  // The same report as it came, for the visit card's list (friction fix 2).
  const [afterImportReport, setAfterImportReport] = useState(null);
  // Friction fix 1: the folder the queued files came from, the files left
  // out (not bank files), whether the folder was cut short, the household's
  // remembered accounts (read once per visit, when the first file is read),
  // the file in review's account resolutions, and a jump to the account
  // choice once the file opened by Change or Choose account is previewed.
  const [intakeFolderName, setIntakeFolderName] = useState("");
  const [intakeLeftOut, setIntakeLeftOut] = useState([]);
  const [isIntakeFolderCut, setIsIntakeFolderCut] = useState(false);
  const [accountMemory, setAccountMemory] = useState(null);
  // "Save all" for the files that look right: null, saving (which file),
  // or stopped (what was saved and the file that was not).
  const [readySaveState, setReadySaveState] = useState(null);
  // The files of the Save all run going now (none between runs), and the
  // run's own guard against a second tap.
  const [savingReadyIds, setSavingReadyIds] = useState(() => new Set());
  const savingReadyIdsRef = useRef(new Set());
  const saveAllRunningRef = useRef(false);
  const accountMemoryRequestRef = useRef(null);
  const currentAccountResolutionsRef = useRef([]);
  const [isAccountJumpPending, setIsAccountJumpPending] = useState(false);
  const pendingSplitMatchCount = Number(postImportSplitMatchCount ?? safeImportsPage.pendingSplitMatchCount ?? 0);
  const showSplitCleanupNotice = pendingSplitMatchCount > 0 && !splitCleanup.dismissed;
  const intakeQueueSummary = useMemo(() => summarizeIntakeQueue(intakeQueue), [intakeQueue]);

  const csvInspection = useMemo(() => inspectCsv(csvText), [csvText]);
  const headerSignature = csvInspection.headers.join("|");
  const defaultAccount = useMemo(
    () => accounts.find((account) => account.name === defaultAccountName || account.accountName === defaultAccountName),
    [accounts, defaultAccountName]
  );
  const defaultAccountDirectOwnerName = useMemo(
    () => importService.getDirectOwnerForAccount(accounts, people, defaultAccountName, undefined),
    [accounts, defaultAccountName, people]
  );

  function findAccountByName(accountName) {
    return accounts.find((account) => (
      account.name === accountName
      || account.accountName === accountName
      || account.id === accountName
      || account.accountId === accountName
    ));
  }

  function buildActivityContext(context = {}) {
    const account = context.account ?? findAccountByName(context.accountName ?? defaultAccountName) ?? defaultAccount;
    return {
      accountName: context.accountName ?? account?.name ?? account?.accountName ?? defaultAccountName,
      accountKind: context.accountKind ?? account?.kind ?? account?.accountKind,
      institution: context.institution ?? account?.institution ?? account?.institutionName,
      // An activity file that names its card only by its last four digits
      // (HSBC) finds the household's card among these.
      accounts: accounts.map((item) => ({ name: item.name, kind: item.kind ?? item.accountKind, institution: item.institution ?? item.institutionName }))
    };
  }

  useEffect(() => {
    if (!defaultAccountName && accounts[0]?.name) {
      setDefaultAccountName(accounts[0].name);
    }
  }, [accounts, defaultAccountName]);

  useEffect(() => {
    if (!ownerName && people[0]?.name) {
      setOwnerName(people[0].name);
    }
  }, [ownerName, people]);

  useEffect(() => {
    if (ownershipType !== "direct" || !defaultAccountDirectOwnerName || ownerName === defaultAccountDirectOwnerName) {
      return;
    }

    setOwnerName(defaultAccountDirectOwnerName);
  }, [defaultAccountDirectOwnerName, ownerName, ownershipType]);

  useEffect(() => {
    if (!people.length) {
      return;
    }

    if (viewId === "household") {
      if (!ownerName) {
        setOwnerName(people[0].name);
      }
      return;
    }

    if (defaultAccountDirectOwnerName) {
      if (ownerName !== defaultAccountDirectOwnerName) {
        setOwnerName(defaultAccountDirectOwnerName);
      }
      return;
    }

    const matchedPerson = people.find((person) => person.id === viewId);
    if (matchedPerson && ownerName !== matchedPerson.name) {
      setOwnerName(matchedPerson.name);
    }
  }, [defaultAccountDirectOwnerName, ownerName, people, viewId]);

  useEffect(() => {
    if (!pendingSplitMatchCount) {
      dispatchSplitCleanup({ type: "noPendingMatches" });
      setPostImportSplitMatchCount(null);
    }
  }, [pendingSplitMatchCount]);

  useEffect(() => {
    setColumnMappings((current) => {
      const next = {};
      for (const header of csvInspection.headers) {
        next[header] = current[header] ?? importService.inferMapping(header);
      }
      return next;
    });
  }, [headerSignature, csvInspection.headers]);

  const importPreviewModel = useMemo(
    () => buildImportPreviewModel({
      accounts,
      preview,
      previewRows,
      statementCheckpoints,
      statementImportMeta,
      dismissedOverlapIds,
      unknownCategoryMode,
      keepsNoLongerListedEntries,
      confirmedWrongCardIds: wrongCardChoices.confirmed
    }),
    [accounts, dismissedOverlapIds, keepsNoLongerListedEntries, preview, previewRows, statementCheckpoints, statementImportMeta, unknownCategoryMode, wrongCardChoices.confirmed]
  );
  const currentPreviewSignature = useMemo(
    () => buildStatementPreviewSnapshot(previewRows, statementCheckpoints),
    [previewRows, statementCheckpoints]
  );
  const importWorkflowModel = useMemo(
    () => buildImportWorkflowModel({
      preview,
      previewRows,
      statementCheckpoints,
      csvRows: csvInspection.rows,
      columnMappings,
      sourceLabel,
      csvText,
      importNote,
      statementImportMeta,
      uploadStatus,
      previewError,
      sourceLabelDefault: DEFAULT_SOURCE_LABEL,
      isSubmitting,
      isParsingStatement,
      currentPreviewSignature,
      hydratedPreviewSignature: lastStatementPreviewSnapshotRef.current
    }),
    [
      currentPreviewSignature,
      csvText,
      importNote,
      isParsingStatement,
      isSubmitting,
      preview,
      previewError,
      previewRows,
      sourceLabel,
      statementCheckpoints,
      statementImportMeta,
      uploadStatus,
      csvInspection.rows,
      columnMappings
    ]
  );
  const importDraftExists = importWorkflowModel.hasDraft;
  // A plain CSV (no bank parser) needs its columns mapped, and the defaults
  // that fill what its columns do not say. A parsed file needs neither.
  const isMappingNeeded = importWorkflowModel.readyForMapping
    && statementImportMeta.parserKey === DEFAULT_STATEMENT_IMPORT_META.parserKey;
  const [isPasteDefaultsOpen, setIsPasteDefaultsOpen] = useFollowingFold(isMappingNeeded, { followClose: false });
  // A file dropped anywhere on the page goes where the drop zone sends it.
  const isPageDragActive = usePageFileDrop((taken) => void readDroppedEntries(taken).then(processPickedFiles));
  // Recomputed from the current rows, so it clears only when they add up.
  const statementRecovery = useMemo(
    () => buildStatementRecovery({ reconciliation: statementReconciliation, previewRows }),
    [statementReconciliation, previewRows]
  );
  const hasUnbalancedStatement = Boolean(statementRecovery && !statementRecovery.isBalanced);
  // Look-alike rows are only worth a note on an activity file or a pasted
  // sheet. A statement's rows are checked against its printed balance, so
  // two identical rows on a statement are two real payments.
  const repeatedRows = useMemo(
    () => findRepeatedPreviewRows(statementCheckpoints.length || statementImportMeta.sourceType === "pdf" ? [] : previewRows),
    [previewRows, statementCheckpoints.length, statementImportMeta.sourceType]
  );
  // An investment statement's value is saved apart from bank checkpoints, so
  // the commit bar counts it on its own.
  const investmentValueCount = statementCheckpoints.filter((checkpoint) => checkpoint.investmentValue).length;
  // What blocks a clean commit: the bar's chips, the commit bar's count
  // and the commit rules all read this one list.
  const importBlockers = useMemo(
    () => buildImportBlockers({
      previewModel: preview ? importPreviewModel : null,
      hasPreview: Boolean(preview),
      sourceType: statementImportMeta.sourceType,
      statementCheckpointCount: statementCheckpoints.length,
      unknownCategoryCount: preview?.unknownCategories?.length ?? 0,
      isPreviewDirty: importWorkflowModel.isPreviewDirty,
      isSubmitting,
      isParsingStatement,
      columnMapping: {
        readyForMapping: importWorkflowModel.readyForMapping,
        missingRequiredFields: importWorkflowModel.missingRequiredFields,
        duplicateMappings: importWorkflowModel.duplicateMappings
      },
      hasOcrRecovery: hasUnbalancedStatement,
      areTotalsVisible,
      formatMoney: unmaskedMoney
    }),
    [
      areTotalsVisible,
      hasUnbalancedStatement,
      importPreviewModel,
      importWorkflowModel.duplicateMappings,
      importWorkflowModel.isPreviewDirty,
      importWorkflowModel.missingRequiredFields,
      importWorkflowModel.readyForMapping,
      isParsingStatement,
      isSubmitting,
      preview,
      statementCheckpoints.length,
      statementImportMeta.sourceType
    ]
  );
  const { isCommitDisabled } = importBlockers;
  const commitQuestion = importBlockers.commitQuestion;
  const commitWarning = commitQuestion
    ? {
      message: commitQuestion.message,
      confirmLabel: commitQuestion.confirmLabel,
      onConfirm: commitQuestion.kind === "stale_check"
        ? () => handleRefreshStatementReconciliation()
        : () => handleCommit()
    }
    : undefined;
  // Any import draft, preview edit or write in flight is protected work.
  useRouteWorkReport({
    busy: importDraftExists
      || importWorkflowModel.isWorkflowLocked
      || isParsingStatement
      || isSubmitting
      || isRecentImportsRefreshing
      || isExplainingMismatch
      || isRankingDuplicates
      || Boolean(accountDialog)
      || intakeQueue.length > 0
  });

  useEffect(() => {
    if (!csvText || isSubmitting || isParsingStatement || importWorkflowModel.isWorkflowLocked) {
      return;
    }
    void maybeAutoPreviewCitibankActivityCsv(csvText);
  }, [
    csvText,
    defaultAccountName,
    importWorkflowModel.isWorkflowLocked,
    isParsingStatement,
    isSubmitting,
    ownerName,
    ownershipType
  ]);

  const {
    accountMappingAccountNames,
    detectedPreviewAccountNames,
    certifiedConflictRows,
    duplicateCheckpointAccounts,
    hasAlreadyCoveredCheckpointRefresh,
    hasDuplicateCheckpointAccounts,
    hasEmptyStatementCheckpointOnly,
    hasStatementReconciliationMismatch,
    isActivityAccountOverride,
    accountGuessSource,
    ledgerMatchedStatement,
    commitKind,
    commitLabel,
    knownAccountNames,
    previewReconciliationRowCount,
    reconciledExistingRowCount,
    skippedPreviewRowCount,
    needsReviewPreviewRowCount,
    showStatementAccountMapping,
    needsStatementAccountMapping,
    statementReconciliations,
    unknownPreviewAccountNames,
    visibleOverlapImports
  } = importPreviewModel;
  const statementPreviewAutoRefreshKey = useMemo(
    () => getStatementPreviewAutoRefreshKey({
      sourceType: statementImportMeta.sourceType,
      statementCheckpoints,
      previewRows
    }),
    [previewRows, statementCheckpoints, statementImportMeta.sourceType]
  );

  useEffect(() => {
    setRecentImportPage(1);
  }, [recentImportAccountFilter]);

  useEffect(() => {
    previewRowsRef.current = previewRows;
  }, [previewRows]);

  useEffect(() => {
    statementCheckpointsRef.current = statementCheckpoints;
  }, [statementCheckpoints]);

  useEffect(() => {
    if (!importWorkflowModel.readyForMapping) {
      hasAutoScrolledMappingRef.current = false;
      return;
    }
    if (hasAutoScrolledMappingRef.current) {
      return;
    }
    hasAutoScrolledMappingRef.current = true;
    mappingSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [importWorkflowModel.readyForMapping]);

  useEffect(() => {
    if (!preview) {
      hasAutoScrolledPreviewRef.current = false;
      return;
    }
    if (hasAutoScrolledPreviewRef.current) {
      return;
    }
    hasAutoScrolledPreviewRef.current = true;
    previewSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [preview]);

  function handleCsvTextChange(nextText) {
    setCsvText(nextText);
    setReviewChangeCount(0);
    setStatementCheckpoints([]);
    setStatementImportMeta(DEFAULT_STATEMENT_IMPORT_META);
    setStatementWarnings([]);
    setStatementReconciliation(null);
    setInferredAmounts([]);
    setAllowAiStatementFallback(false);
    setPreview(null);
    setPreviewRows([]);
    setPreviewError("");
    setUploadStatus(null);
    lastAutoPreviewCitibankSignatureRef.current = "";
    void maybeAutoPreviewCitibankActivityCsv(nextText, {
      ...buildActivityContext(),
      ownerName
    });
  }

  function handleDefaultAccountChange(nextAccountName) {
    setDefaultAccountName(nextAccountName);
    const nextOwnerName = importService.getDirectOwnerForAccount(accounts, people, nextAccountName, undefined);
    if (ownershipType === "direct" && nextOwnerName) {
      setOwnerName(nextOwnerName);
    }
    const nextAccount = findAccountByName(nextAccountName);
    void maybeAutoPreviewCitibankActivityCsv(csvText, {
      ...buildActivityContext({
        account: nextAccount,
        accountName: nextAccount?.name ?? nextAccount?.accountName ?? nextAccountName
      }),
      ownerName: ownershipType === "direct" && nextOwnerName ? nextOwnerName : ownerName
    });
  }

  function handleSourceLabelChange(nextSourceLabel) {
    isSourceLabelChosenRef.current = true;
    setSourceLabel(nextSourceLabel);
  }

  function handleOwnerNameChange(nextOwnerName) {
    setOwnerName(nextOwnerName);
    void maybeAutoPreviewCitibankActivityCsv(csvText, {
      ...buildActivityContext(),
      ownerName: nextOwnerName
    });
  }

  function handleSelectExpectedFile(file) {
    // A statement covering several cards defaults to its first card.
    const accountName = file.coveredAccounts?.[0]?.accountName ?? file.accountName;
    setDefaultAccountName(accountName);
    const nextOwnerName = importService.getDirectOwnerForAccount(accounts, people, accountName, undefined);
    if (ownershipType === "direct" && nextOwnerName) {
      setOwnerName(nextOwnerName);
    }
    setSourceLabel(file.label);
    isSourceLabelChosenRef.current = true;
    setImportNote(file.detail);
    // Show the defaults it just filled.
    setIsPasteDefaultsOpen(true);
    fileInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // Opening a file of the batch keeps the last commit's summary (and its
  // rollback) above the new review.
  async function handleLoadIntakeItem(item) {
    // A file Save all is saving opens once the run is over, if it is still waiting.
    if (savingReadyIdsRef.current.has(item.id)) {
      return;
    }
    setActiveIntakeItemId(item.id);
    setDefaultAccountName(item.parsed?.checkpoints?.[0]?.accountName ?? item.parsed?.rows?.[0]?.accountName ?? defaultAccountName);
    if (item.parsed) {
      await loadParsedImport({
        parsed: item.parsed,
        sourceType: item.sourceType,
        fileName: item.fileName
      }, { keepCommitSummary: true });
    } else {
      await loadParsedImport({
        parsed: null,
        sourceType: item.sourceType,
        csvText: item.csvText,
        fileName: item.fileName
      }, { keepCommitSummary: true });
    }
  }

  // "Change" on a remembered file and "Choose account" on a file that needs
  // one: the file opens and its account choice takes focus.
  async function handleChangeIntakeAccount(item) {
    setIsAccountJumpPending(true);
    await handleLoadIntakeItem(item);
  }

  async function handleRemoveIntakeItem(itemId) {
    // A file sent to Monies Map is deleted from the store first; it stays
    // in the queue when that fails.
    const waitingFile = intakeQueue.find((item) => item.id === itemId)?.waitingFile;
    if (waitingFile) {
      const removed = await removeWaitingFile(waitingFile.id);
      if (!removed.ok) {
        setUploadStatus({ tone: "error", message: importMessages.waitingFileRemoveFailed(waitingFile.fileName) });
        return;
      }
    }
    setIntakeQueue((current) => current.filter((item) => item.id !== itemId));
    if (itemId === activeIntakeItemId) {
      setActiveIntakeItemId(null);
    }
  }

  // Files sent to Monies Map join the intake queue when Imports opens (and
  // when a refresh lists new ones), each read in this browser like a
  // dropped file. Each is pulled once per visit, one file at a time.
  const pulledWaitingFileIdsRef = useRef(new Set());
  const waitingFilesKey = (safeImportsPage.waitingFiles ?? []).map((file) => file.id).join(",");
  useEffect(() => {
    const toPull = selectWaitingFilesToPull(safeImportsPage.waitingFiles, pulledWaitingFileIdsRef.current);
    if (!toPull.length) {
      return;
    }
    for (const waitingFile of toPull) {
      pulledWaitingFileIdsRef.current.add(waitingFile.id);
    }
    void (async () => {
      const waitingByFile = new Map();
      const files = [];
      for (const waitingFile of toPull) {
        try {
          const file = await fetchWaitingFile(waitingFile);
          waitingByFile.set(file, waitingFile);
          files.push(file);
        } catch {
          // Still waiting on the server: the next visit tries again.
          pulledWaitingFileIdsRef.current.delete(waitingFile.id);
          setUploadStatus({ tone: "error", message: importMessages.waitingFileOpenFailed(waitingFile.fileName) });
        }
      }
      if (files.length) {
        await processImportFiles(files, { waitingByFile });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the list of waiting files changes; processImportFiles is this render's
  }, [waitingFilesKey]);

  function handleClearIntakeQueue() {
    setIntakeQueue([]);
    setActiveIntakeItemId(null);
    setIntakeFolderName("");
    setIntakeLeftOut([]);
    setIsIntakeFolderCut(false);
  }

  function resetImportForm({ preserveRecentImportStatus = false } = {}) {
    setReviewChangeCount(0);
    setIsProgressSheetOpen(false);
    blockerCursorRef.current = null;
    currentImportSourceRef.current = null;
    isSourceLabelChosenRef.current = false;
    setSourceLabel(DEFAULT_SOURCE_LABEL);
    setImportNote("");
    setCsvText("");
    setDefaultAccountName(accounts[0]?.name ?? "");
    setOwnershipType("direct");
    setOwnerName(people[0]?.name ?? "");
    setUnknownCategoryMode(DEFAULT_UNKNOWN_CATEGORY_MODE);
    setColumnMappings({});
    setPreview(null);
    setPreviewRows([]);
    setPreviewError("");
    setStatementCheckpoints([]);
    setStatementImportMeta(DEFAULT_STATEMENT_IMPORT_META);
    setStatementWarnings([]);
    setStatementReconciliation(null);
    setInferredAmounts([]);
    setUploadStatus(null);
    setIsParsingStatement(false);
    setIsDragActive(false);
    setDismissedOverlapIds([]);
    clearStatementFixes();
    // The rest of a multi-file drop stays queued; only the file in review is
    // let go.
    setActiveIntakeItemId(null);
    setLastCommitSummary(null);
    currentAccountResolutionsRef.current = [];
    setIsBringFilesOpen(false);
    setIsPasteDefaultsOpen(false);
    setJumpToSkippedRowsRequestKey(0);
    deletedDiagnosticLedgerIdsRef.current = new Set();
    if (!preserveRecentImportStatus) {
      setRecentImportStatus(null);
    }
    hasAutoScrolledMappingRef.current = false;
    hasAutoScrolledPreviewRef.current = false;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  async function handleUploadImportFile(event) {
    const files = Array.from(event.target.files ?? []);
    if (!files.length) {
      return;
    }

    await processPickedFiles(sortImportFiles(files));
    event.target.value = "";
  }

  async function handleUploadImportFolder(event) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length) {
      await processPickedFiles(readPickedFolder(files));
    }
  }

  // The household's remembered accounts, read once per visit (DOMAIN.md
  // "Remembered Account"). A failed read remembers nothing.
  function loadAccountMemory() {
    accountMemoryRequestRef.current ??= fetchImportAccountMemory().then((memory) => {
      setAccountMemory(memory);
      return memory;
    });
    return accountMemoryRequestRef.current;
  }

  // Friction fix 1: picked, dropped or folder files, sorted into bank files
  // and the rest. A folder, or files with some left out, always queue, so the
  // queue can name the folder and the files left out.
  async function processPickedFiles({ files, leftOut, folderName, truncated }) {
    const isNewBatch = !isBatchInProgress;
    setIntakeLeftOut((current) => (isNewBatch ? leftOut : [...current, ...leftOut]));
    setIntakeFolderName((current) => folderName || (isNewBatch ? "" : current));
    setIsIntakeFolderCut((current) => truncated || (!isNewBatch && current));
    if (!files.length) {
      if (leftOut.length) {
        setUploadStatus({ tone: "error", message: importMessages.queueLeftOut(leftOut) });
      }
      return;
    }
    await processImportFiles(files, { alwaysQueue: Boolean(folderName || leftOut.length) });
  }

  async function previewParsedImport({
    parsed,
    sourceType,
    nextStatementCheckpoints,
    successMessage,
    keepCommitSummary = false
  }) {
    setSourceLabel(parsed.sourceLabel);
    clearStatementFixes();
    if (!keepCommitSummary) {
      setLastCommitSummary(null);
    }
    setIsBringFilesOpen(false);
    setStatementCheckpoints(nextStatementCheckpoints);
    statementCheckpointsRef.current = nextStatementCheckpoints;
    setStatementImportMeta({
      sourceType,
      parserKey: parsed.parserKey,
      ...(parsed.accountSource ? { accountSource: parsed.accountSource } : {})
    });
    setStatementWarnings(parsed.warnings ?? []);
    setStatementReconciliation(parsed.reconciliation ?? null);
    setInferredAmounts(parsed.ocrReview?.inferredAmounts ?? []);
    setCsvText(statementRowsToCsv(parsed.rows));

    setUploadStatus({ tone: "active", message: importMessages.uploadPreviewing(parsed.rows.length) });
    await previewImportRows({
      rows: parsed.rows,
      nextSourceLabel: parsed.sourceLabel,
      nextSourceType: sourceType,
      nextStatementCheckpoints
    });
    setUploadStatus({ tone: "success", message: successMessage });
  }

  // Adds a statement row the user confirmed against the PDF. The recovery
  // check then re-reads the refreshed rows; nothing is unblocked here.
  function handleAddRecoveryRow(candidate, amountMinor) {
    const row = buildRecoveryImportRow(candidate, amountMinor);
    return refreshPreviewFromRows({
      rows: [...previewRowsRef.current.map(importService.buildRawRowFromPreviewRow), row],
      activeMessage: importMessages.statementRecoveryAdding,
      successMessage: importMessages.statementRecoveryAdded
    });
  }

  function markPreviewRefreshStarted(message) {
    if (message) {
      setUploadStatus({ tone: "active", message });
    }
    setIsSubmitting(true);
  }

  function refreshPreviewFromRows({
    rows,
    nextStatementCheckpoints = statementCheckpoints,
    nextStatementFixes = statementFixesRef.current,
    nextSourceType = statementImportMeta.sourceType,
    activeMessage,
    successMessage,
    silent = false,
    isAutoRefresh = false
  }) {
    markPreviewRefreshStarted(silent ? undefined : activeMessage);

    return previewImportRows({
      rows,
      nextSourceType,
      nextStatementCheckpoints,
      nextStatementFixes,
      preservePreviewOnError: shouldPreserveStatementPreviewOnRefreshError({
        isAutoRefresh,
        hasPreview: Boolean(preview)
      })
    })
      .then(() => {
        if (!silent && successMessage) {
          setUploadStatus({ tone: "success", message: successMessage });
        }
      })
      .catch((error) => {
        const previewErrorDetail = buildImportPreviewError(error);
        setPreviewError(previewErrorDetail);
        setUploadStatus({
          tone: "error",
          message: silent
            ? `Could not refresh the statement check. Keeping the current preview. ${previewErrorDetail.message}`
            : previewErrorDetail.message
        });
      })
      .finally(() => setIsSubmitting(false));
  }

  // Several files join the intake queue; one dropped on its own opens
  // straight away. Files sent to Monies Map always join the queue
  // (`waitingByFile` names each one's waiting file).
  async function processImportFiles(files, { waitingByFile = undefined, alwaysQueue = false } = {}) {
    startBatchIfIdle();
    void loadAccountMemory();
    if (files.length === 1 && !waitingByFile && !alwaysQueue) {
      await processImportFile(files[0]);
      return;
    }

    setPreviewError("");
    setUploadStatus({
      tone: "active",
      message: waitingByFile ? importMessages.waitingFilesOpening(files.length) : importMessages.intakeParsing(files.length)
    });
    setIsParsingStatement(true);
    const nextItems = [];
    const skippedFiles = [];
    const existingFingerprints = new Set(intakeQueue.map((item) => item.fingerprint));
    try {
      for (const file of files) {
        let parsedImport;
        try {
          parsedImport = await parseImportFileForIntake(file);
        } catch (error) {
          // A locked file the person skipped: the others carry on.
          if (error instanceof LockedStatementSkipped) {
            skippedFiles.push(file);
            continue;
          }
          // A sent file this browser cannot read still gets its row, so it
          // can be removed; the others carry on.
          const unreadableWaitingFile = waitingByFile?.get(file);
          if (unreadableWaitingFile) {
            nextItems.push({
              ...buildIntakeQueueItem({ id: `waiting:${unreadableWaitingFile.id}`, fileName: file.name, parsed: null, sourceType: "csv", csvText: "", inbox: null }),
              waitingFile: unreadableWaitingFile,
              unreadable: true
            });
            continue;
          }
          throw error;
        }
        const waitingFile = waitingByFile?.get(file);
        const item = buildIntakeQueueItem({
          id: waitingFile ? `waiting:${waitingFile.id}` : `${Date.now()}-${nextItems.length}-${file.name}`,
          fileName: file.name,
          parsed: parsedImport.parsed,
          sourceType: parsedImport.sourceType,
          csvText: parsedImport.csvText,
          inbox: safeImportsPage.importInbox,
          existingFingerprints
        });
        if (waitingFile) {
          item.waitingFile = waitingFile;
        }
        tagIntakeItem(item, parsedImport);
        existingFingerprints.add(item.fingerprint);
        nextItems.push(item);
      }
      setIntakeQueue((current) => [...current, ...nextItems]);
      if (skippedFiles.length) {
        rememberSkippedLockedFiles(skippedFiles);
      }
      if (!nextItems.length && skippedFiles.length) {
        setUploadStatus({ tone: "error", message: importMessages.intakeLockedSkipped(skippedFiles.length) });
      } else {
        // Queued, not done: they wait for review.
        const skippedNote = skippedFiles.length ? ` ${importMessages.intakeLockedSkipped(skippedFiles.length)}` : "";
        setUploadStatus({ tone: "waiting", message: `${importMessages.intakeReady(nextItems.length)}${skippedNote}` });
      }
    } catch (error) {
      const previewErrorDetail = buildImportPreviewError(error, importMessages.intakeFailed);
      setPreviewError(previewErrorDetail);
      setUploadStatus({ tone: "error", message: previewErrorDetail.message });
    } finally {
      setIsParsingStatement(false);
    }
  }

  async function processImportFile(file) {
    startBatchIfIdle();
    // The dropped file is now the one in review; a queued file that was open
    // waits in the queue again.
    setActiveIntakeItemId(null);
    setPreviewError("");
    setUploadStatus({ tone: "active", message: importMessages.uploadReading(file.name) });
    setPreview(null);
    setPreviewRows([]);
    setStatementReconciliation(null);
    setInferredAmounts([]);
    setIsParsingStatement(true);
    try {
      const parsedImport = await parseImportFileForIntake(file);
      // A parsed statement does not carry its file's name; the Done card
      // and the commit notice name it.
      await loadParsedImport({ ...parsedImport, fileName: parsedImport.fileName ?? file.name });
    } catch (error) {
      setPreview(null);
      setPreviewRows([]);
      if (error instanceof LockedStatementSkipped) {
        rememberSkippedLockedFiles([file]);
        setUploadStatus({ tone: "error", message: importMessages.uploadLockedSkipped(file.name) });
        return;
      }
      const previewErrorDetail = buildImportPreviewError(error, "Statement import failed.");
      setPreviewError(previewErrorDetail);
      setUploadStatus({ tone: "error", message: previewErrorDetail.message });
    } finally {
      setIsParsingStatement(false);
    }
  }

  async function parseImportFileForIntake(file) {
    const activityContext = buildActivityContext();
    const fileKind = classifyImportFile({
      fileName: file.name,
      fileType: file.type,
      text: "",
      activityContext
    });

    if (fileKind === "ocr-statement") {
      setUploadStatus({ tone: "active", message: importMessages.uploadParsing(file.name) });
      const parsed = parseStatementText(await file.text(), file.name);
      return { parsed: { ...parsed, checkpoints: withDetectedStatementAccounts(parsed.checkpoints) }, sourceType: "pdf" };
    }

    if (fileKind === "pdf") {
      // A locked or AI-read file is tagged (import-pdf-intake.js) and never
      // looks right.
      const trackOcrProgress = createOcrProgressTracker();
      return readPdfStatementForIntake({
        file,
        unlocker: createLockedStatementUnlocker(file),
        readers: {
          extractText: (pdf) => importService.extractPdfText(pdf),
          parse: (text) => parseStatementText(text, file.name),
          isTextEmpty: (text) => Boolean(importService.isExtractedPdfTextEmpty?.(text)),
          extractOcrText: (pdf, onProgress) => importService.extractPdfOcrText(pdf, onProgress),
          parseImageStatement: (input) => importService.parseImageStatement(input),
          aiFallback: (text, error) => tryAiStatementTextFallback(text, file.name, error),
          finish: (parsed) => ({ ...parsed, checkpoints: withDetectedStatementAccounts(parsed.checkpoints) }),
          onStatus: (step, event) => {
            if (step === "ocrProgress") {
              const reading = trackOcrProgress(event);
              setUploadStatus({
                tone: "active",
                message: importMessages.uploadOcrProgress({ fileName: file.name, ...reading }),
                progress: reading.fraction
              });
              return;
            }
            const message = { extracting: importMessages.uploadExtracting, parsing: importMessages.uploadParsing, ocr: importMessages.uploadOcr }[step];
            setUploadStatus({ tone: "active", message: message(file.name) });
          }
        }
      });
    }

    if (fileKind === "xls") {
      setUploadStatus({ tone: "active", message: importMessages.uploadParsing(file.name) });
      return {
        parsed: parseCurrentTransactionSpreadsheet(await file.arrayBuffer(), file.name),
        sourceType: "csv"
      };
    }

    const nextText = await file.text();
    const csvKind = classifyImportFile({
      fileName: file.name,
      fileType: file.type,
      text: nextText,
      activityContext
    });

    if (csvKind === "citibank-activity-csv") {
      setUploadStatus({ tone: "active", message: importMessages.uploadParsing(file.name) });
      return {
        parsed: parseCitibankActivityCsv(nextText, file.name, activityContext),
        sourceType: "csv"
      };
    }

    if (csvKind === "ocbc-activity-csv") {
      setUploadStatus({ tone: "active", message: importMessages.uploadParsing(file.name) });
      return {
        parsed: parseOcbcActivityCsv(nextText, file.name, activityContext),
        sourceType: "csv"
      };
    }

    if (csvKind === "hsbc-activity-csv") {
      setUploadStatus({ tone: "active", message: importMessages.uploadParsing(file.name) });
      return {
        parsed: parseHsbcActivityCsv(nextText, file.name, activityContext),
        sourceType: "csv"
      };
    }

    return {
      parsed: null,
      sourceType: "csv",
      csvText: nextText,
      fileName: file.name
    };
  }

  // The unlocker of one locked file's read: its question goes through the
  // dialog below, one file at a time, and it can use the password kept for
  // this batch.
  function createLockedStatementUnlocker(file) {
    lockedFileCountRef.current += 1;
    const fileId = lockedFileCountRef.current;
    const keeper = batchPasswordRef.current;
    return createPdfUnlocker({
      fileName: file.name,
      askPassword: (request) => askLockedStatementPassword(fileId, request),
      getBatchPassword: keeper.get,
      setBatchPassword: keeper.set,
      dismiss: () => setLockedPrompt((current) => (current?.fileId === fileId ? null : current))
    });
  }

  // Questions queue: a second file asks only after the first was answered,
  // so dialogs never stack (a drop while one is open waits its turn).
  function askLockedStatementPassword(fileId, request) {
    const show = () => new Promise((resolve) => {
      setLockedPrompt({ fileId, request, isChecking: false, resolve });
    });
    const answered = lockedPromptChainRef.current.then(show);
    lockedPromptChainRef.current = answered.then(() => undefined, () => undefined);
    return answered;
  }

  function answerLockedPrompt(answer) {
    const prompt = lockedPrompt;
    if (!prompt || prompt.isChecking) {
      return;
    }
    // Skipping closes it now; a password shows "Opening statement" until the
    // file opens (the dialog then closes) or the password is refused (the
    // same dialog asks again).
    setLockedPrompt(answer ? { ...prompt, isChecking: true } : null);
    prompt.resolve(answer);
  }

  function rememberSkippedLockedFiles(files) {
    setSkippedLockedFiles((current) => [
      ...current,
      ...files.map((skipped, index) => ({ id: `skipped-${Date.now()}-${current.length + index}`, name: skipped.name }))
    ]);
  }

  async function tryAiStatementTextFallback(text, fileName, parseError) {
    if (!allowAiStatementFallback) {
      throw parseError;
    }
    setUploadStatus({ tone: "active", message: "Preparing optional review rows from extracted statement text..." });
    // The reader looks only at the start of the text, so a statement past
    // the route's cap is cut to fit rather than refused.
    const fitted = fitStatementText(fileName, text);
    const response = await fetch("/api/ai-assist/statement-text-fallback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName, text: fitted.text })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.available || !Array.isArray(data.rows)) {
      throw new Error(data.reason ?? parseError?.message ?? "The optional statement fallback could not extract review rows.");
    }
    return {
      parserKey: data.parserKey,
      sourceLabel: data.sourceLabel,
      rows: data.rows,
      checkpoints: data.checkpoints ?? [],
      warnings: data.warnings ?? []
    };
  }

  async function loadParsedImport(parsedImport, { keepCommitSummary = false } = {}) {
    setDismissedOverlapIds([]);
    setReviewChangeCount(0);
    currentImportSourceRef.current = parsedImport;
    blockerCursorRef.current = null;
    if (!parsedImport.parsed) {
      // A plain CSV carries no label of its own: name it by its file, so its
      // summary does not read "Imported CSV saved". A label the user set
      // stays.
      if (!isSourceLabelChosenRef.current) {
        setSourceLabel(parsedImport.fileName || DEFAULT_SOURCE_LABEL);
      }
      setCsvText(parsedImport.csvText ?? "");
      setStatementCheckpoints([]);
      setStatementImportMeta(DEFAULT_STATEMENT_IMPORT_META);
      setStatementWarnings([]);
      setUploadStatus({ tone: "success", message: importMessages.uploadCsvReady(parsedImport.fileName ?? "CSV") });
      return;
    }

    // A file of a kind saved before goes to the account it went to then.
    const memory = await loadAccountMemory();
    const resolutions = resolveImportAccounts({ parsed: parsedImport.parsed, accounts, memory });
    currentAccountResolutionsRef.current = resolutions;
    const parsed = applyRememberedAccounts(parsedImport.parsed, resolutions, accounts);
    await previewParsedImport({
      parsed,
      sourceType: parsedImport.sourceType,
      nextStatementCheckpoints: parsedImport.sourceType === "pdf" ? parsed.checkpoints : [],
      successMessage: parsedImport.sourceType === "pdf" && parsedImport.parsed.checkpoints.length > 1
        ? importMessages.uploadStatementReady(parsedImport.parsed.rows.length, parsedImport.parsed.checkpoints.length)
        : importMessages.uploadReady(parsedImport.parsed.rows.length),
      keepCommitSummary
    });
  }

  async function previewImportRows({
    rows,
    nextSourceLabel = sourceLabel,
    nextSourceType = statementImportMeta.sourceType,
    nextStatementCheckpoints = statementCheckpoints,
    nextStatementFixes = statementFixesRef.current,
    preservePreviewOnError = false
  }) {
    // All source formats eventually converge here so the server only has one
    // preview path to reason about.
    const requestSequence = previewRequestSequenceRef.current + 1;
    previewRequestSequenceRef.current = requestSequence;
    setPreviewError("");
    const currentAction = `Preview import: ${nextSourceLabel || DEFAULT_SOURCE_LABEL} (${rows.length} rows, ${nextSourceType})`;
    const previousAction = lastImportActionRef.current;
    try {
      const data = await previewImportBatch({
        sourceLabel: nextSourceLabel,
        sourceType: nextSourceType,
        rows,
        defaultAccountName,
        ownerName,
        statementCheckpoints: nextStatementCheckpoints,
        statementFixes: nextStatementFixes,
        chargedAgainReplacedIds: chargedAgainReplacedIds(chargedAgainChoicesRef.current),
        diagnosticContext: {
          source: "import_preview",
          action: currentAction,
          previousAction,
          requestContext: {
            sourceLabel: nextSourceLabel,
            sourceType: nextSourceType,
            rowCount: rows.length,
            checkpointCount: nextStatementCheckpoints.length,
            defaultAccountName,
            ownershipType,
            ownerName
          }
        }
      });
      if (requestSequence !== previewRequestSequenceRef.current) {
        return;
      }
      setDismissedOverlapIds((current) => current.filter((id) => data.preview?.overlapImports?.some((item) => item.id === id)));
      // Keep only the fixes the server applied; one it refused is reported in
      // the statement check and dropped.
      const appliedStatementFixes = data.preview?.statementDiagnosis?.appliedFixes ?? [];
      statementFixesRef.current = appliedStatementFixes;
      // A statement card matched by its card's last four digits takes that
      // account, as if the user had mapped it.
      const matchedCheckpoints = applyStatementAccountMatches(nextStatementCheckpoints, data.preview?.statementAccountMatches);
      if (matchedCheckpoints !== nextStatementCheckpoints) {
        nextStatementCheckpoints = matchedCheckpoints;
        statementCheckpointsRef.current = matchedCheckpoints;
        setStatementCheckpoints(matchedCheckpoints);
      }
      const filteredPreview = filterDeletedDiagnosticLedgerRowsFromPreview(data.preview, deletedDiagnosticLedgerIdsRef.current);
      setPreview(filteredPreview);
      setPreviewRows(filteredPreview?.previewRows ?? []);
      previewRowsRef.current = filteredPreview?.previewRows ?? [];
      lastPreviewHydratedAtRef.current = Date.now();
      lastStatementPreviewSnapshotRef.current = buildStatementPreviewSnapshot(
        filteredPreview?.previewRows ?? [],
        nextStatementCheckpoints
      );
      if (nextSourceType === "pdf") {
        const appliedContext = { nextSourceType, nextStatementCheckpoints };
        queueMicrotask(() => applyProvenStatementFixes(filteredPreview, readAutomaticStatementFixes(), appliedContext));
      }
    } catch (error) {
      if (requestSequence !== previewRequestSequenceRef.current) {
        return;
      }
      if (!preservePreviewOnError) {
        setPreview(null);
        setPreviewRows([]);
        previewRowsRef.current = [];
      }
      throw error;
    } finally {
      lastImportActionRef.current = currentAction;
    }
  }

  useEffect(() => {
    function handleStatementPreviewAutoRefresh() {
      const now = Date.now();
      if (!shouldAutoRefreshStatementPreview({
        hasPreview: importWorkflowModel.hasReviewablePreview,
        autoRefreshKey: statementPreviewAutoRefreshKey,
        isWorkflowLocked: importWorkflowModel.isWorkflowLocked,
        isSubmitting,
        isParsingStatement,
        isDocumentVisible: typeof document === "undefined" || document.visibilityState === "visible",
        now,
        lastPreviewHydratedAt: lastPreviewHydratedAtRef.current,
        lastAutoRefreshAt: lastStatementPreviewAutoRefreshRef.current.at,
        lastAutoRefreshKey: lastStatementPreviewAutoRefreshRef.current.key
      })) {
        return;
      }

      // Statement previews can stay open while the local backend or account
      // metadata changes underneath them. Re-run the current draft when the tab
      // comes back into view so stale mismatch badges do not linger.
      lastStatementPreviewAutoRefreshRef.current = {
        key: statementPreviewAutoRefreshKey,
        at: now
      };
      void refreshPreviewFromRows({
        rows: previewRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed,
        silent: true,
        isAutoRefresh: true
      });
    }

    window.addEventListener("focus", handleStatementPreviewAutoRefresh);
    document.addEventListener("visibilitychange", handleStatementPreviewAutoRefresh);
    return () => {
      window.removeEventListener("focus", handleStatementPreviewAutoRefresh);
      document.removeEventListener("visibilitychange", handleStatementPreviewAutoRefresh);
    };
  }, [
    importWorkflowModel.hasReviewablePreview,
    importWorkflowModel.isWorkflowLocked,
    isParsingStatement,
    isSubmitting,
    previewRows,
    statementPreviewAutoRefreshKey
  ]);

  async function handlePreview() {
    if (!importWorkflowModel.readyForPreview) {
      return;
    }
    setReviewChangeCount(0);

    const activityContext = buildActivityContext();
    const fileName = currentImportSourceRef.current?.fileName;
    if (canRecognizeCitibankActivityCsv(csvText, fileName, activityContext)) {
      const parsed = parseCitibankActivityCsv(csvText, fileName, activityContext);
      setIsSubmitting(true);
      try {
        await previewParsedImport({
          parsed,
          sourceType: "csv",
          nextStatementCheckpoints: [],
          successMessage: importMessages.uploadReady(parsed.rows.length)
        });
      } catch (error) {
        setPreviewError(buildImportPreviewError(error));
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    setIsSubmitting(true);
    try {
      await previewImportRows({ rows: importWorkflowModel.mappedRows });
    } catch (error) {
      setPreviewError(buildImportPreviewError(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function maybeAutoPreviewCitibankActivityCsv(nextText, context) {
    const activityContext = buildActivityContext(context);
    // Keep the original filename in the auto-preview path. Citi's activity
    // exports use `rewards`/`miles` in the filename as the authoritative card
    // hint; reparsing normalized rows without it would fall back to the last
    // selected default account and could move a Rewards file to Miles.
    const fileName = currentImportSourceRef.current?.fileName;
    const signature = `${fileName ?? ""}::${activityContext.accountName ?? ""}::${activityContext.accountKind ?? ""}::${activityContext.institution ?? ""}::${nextText}`;

    if (isSubmitting || isParsingStatement || importWorkflowModel.isWorkflowLocked || !nextText || !canRecognizeCitibankActivityCsv(nextText, fileName, activityContext)) {
      lastAutoPreviewCitibankSignatureRef.current = "";
      return;
    }

    if (lastAutoPreviewCitibankSignatureRef.current === signature) {
      return;
    }

    lastAutoPreviewCitibankSignatureRef.current = signature;
    const parsed = parseCitibankActivityCsv(nextText, fileName, activityContext);
    setIsSubmitting(true);
    try {
      await previewParsedImport({
        parsed,
        sourceType: "csv",
        nextStatementCheckpoints: [],
        successMessage: importMessages.uploadReady(parsed.rows.length)
      });
    } catch (error) {
      setPreviewError(buildImportPreviewError(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleDropImportFile(event) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragActive(false);
    // A dropped folder's entries are taken while the drop event runs.
    const taken = takeDropEntries(event.dataTransfer);
    if (taken.files.length || taken.entries.length) {
      void readDroppedEntries(taken).then(processPickedFiles);
    }
  }

  function handleDragOverImportFile(event) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragActive(true);
  }

  function handleDragLeaveImportFile(event) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragActive(false);
  }

  async function handleCommit() {
    const {
      request: commitRequest,
      rowsToCommit,
      accountMemoryWrites,
      chargedAgainReplacements,
      noLongerListedEntries,
      wrongCardDuplicates,
      committedSourceLabel
    } = buildImportCommitRequest({
      preview,
      previewRows,
      previewModel: importPreviewModel,
      statementCheckpoints,
      statementImportMeta,
      sourceLabel,
      importNote,
      chargedAgainChoices,
      accountResolutions: currentAccountResolutionsRef.current,
      accounts,
      waitingFileId: intakeQueue.find((item) => item.id === activeIntakeItemId)?.waitingFile?.id,
      previousAction: lastImportActionRef.current
    });
    if (!commitRequest) {
      return;
    }

    setIsSubmitting(true);
    setRecentImportStatus({ tone: "active", message: importMessages.recentCommitWorking });
    setIsRecentImportsRefreshing(true);
    let commitResult;
    try {
      commitResult = await commitImportBatch(commitRequest);
    } catch (error) {
      // A failed commit keeps the review as it is and opens nothing.
      const commitErrorDetail = buildImportPreviewError(error, importMessages.commitFailed);
      setRecentImportStatus({
        tone: "error",
        message: commitErrorDetail.message,
        diagnosticHref: commitErrorDetail.diagnosticHref,
        diagnosticId: commitErrorDetail.diagnosticId
      });
      setPreviewError(commitErrorDetail);
      setOptimisticRecentImport(null);
      setIsSubmitting(false);
      setIsRecentImportsRefreshing(false);
      return;
    }

    splitCleanupCommitCountRef.current += 1;
    const splitCleanupCommitKey = splitCleanupCommitCountRef.current;
    dispatchSplitCleanup({ type: "commitSaved", commitKey: splitCleanupCommitKey });
    setOptimisticRecentImport(buildOptimisticRecentImportBatch({
      commitResult,
      committedSourceLabel,
      importNote,
      rowsToCommit,
      statementCheckpoints,
      statementImportMeta,
      previewRows,
      accounts
    }));
    setRecentImportStatus(null);
    // The file as the user picked it; pasted rows have none.
    const committedFileName = intakeQueue.find((item) => item.id === activeIntakeItemId)?.fileName
      ?? currentImportSourceRef.current?.fileName
      ?? "";
    const doneSummary = buildImportDoneSummary({
      importId: commitResult.importId,
      fileName: committedFileName,
      accounts,
      title: isStatementReview
        ? buildStatementTitle({ parserKey: statementImportMeta.parserKey, statementReconciliations, sourceLabel: committedSourceLabel })
        : committedSourceLabel || DEFAULT_SOURCE_LABEL,
      sourceLabel: committedSourceLabel || DEFAULT_SOURCE_LABEL,
      preview,
      previewRows,
      statementReconciliations,
      isStatement: isStatementReview,
      removedEntryCount: countEntriesRemovedOnCommit({
        isStatement: isStatementReview,
        noLongerListedCount: noLongerListedEntries.length,
        wrongCardCount: wrongCardDuplicates.length,
        chargedAgainReplacements
      })
    });
    const committedIntakeItemId = activeIntakeItemId;
    // The ledger and maybe a remembered account changed: the answers for
    // the files that wait are out of date.
    readyFileChecks.recheck();
    // What was remembered is what the next file of the same kind gets.
    if (accountMemoryWrites.length) {
      setAccountMemory((current) => ({
        remembered: [
          ...accountMemoryWrites,
          ...(current?.remembered ?? []).filter((entry) => !accountMemoryWrites.some((write) => write.key === entry.key))
        ],
        cardLast4: current?.cardLast4 ?? []
      }));
      accountMemoryRequestRef.current = null;
    }
    if (currentBatchFile) {
      const batchFileId = committedIntakeItemId ?? `import-${commitResult.importId}`;
      setCommittedBatchFiles((current) => [
        ...current,
        {
          ...currentBatchFile,
          id: batchFileId,
          importId: commitResult.importId,
          // For the visit card (friction fix 2): what this commit saved.
          visit: buildVisitFileRecord({
            id: batchFileId,
            label: currentBatchFile.label,
            fileName: committedFileName,
            importId: commitResult.importId,
            committedAt: new Date().toISOString(),
            rows: rowsToCommit,
            statementReconciliations: statementImportMeta.sourceType === "pdf" ? statementReconciliations : [],
            accounts
          })
        }
      ]);
    }
    resetImportForm({ preserveRecentImportStatus: true });
    setLastCommitSummary(doneSummary);
    if (committedIntakeItemId) {
      setIntakeQueue((current) => current.filter((item) => item.id !== committedIntakeItemId));
    }
    // The commit is saved: the next file waiting opens now (once the reset
    // above has rendered), while the rest of the page catches up.
    setIsSubmitting(false);
    if (nextIntakeItem) {
      setPendingNextItemId(nextIntakeItem.id);
    }
    const committedImportId = commitResult.importId;
    // Confirmed habits fill in the new entries that would sit in Other: its
    // own request after the save (none, or a failure: no line).
    const habitFillInsRequest = requestImportFillIns(committedImportId);
    const refreshAfterCommit = () => habitFillInsRequest.then((habitFillIns) => refreshRecentImportsUntilVisible({
      committedImportId,
      refreshOptions: {
        broadcast: true,
        invalidateImports: true,
        ...(habitFillIns ? { invalidateEntries: true, invalidateMonth: true, invalidateSummary: true, invalidateSplits: true } : {})
      }
    }).then((latestPage) => {
      setPostImportSplitMatchCount(Number(latestPage?.importsPage?.pendingSplitMatchCount ?? 0));
      const commitMonths = rowsToCommit
        .map((row) => row.date?.slice(0, 7))
        .filter(Boolean)
        .sort();
      setPostImportSplitMatchMonth(commitMonths[commitMonths.length - 1] ?? "");
      dispatchSplitCleanup({ type: "commitRefreshed", commitKey: splitCleanupCommitKey });
      // The saved batch names its accounts with their owners.
      const committedBatch = latestPage?.importsPage?.recentImports?.find((item) => item.id === committedImportId);
      setRecentImportStatus({
        tone: "success",
        message: importMessages.recentCommitSuccess(
          committedFileName || committedSourceLabel || DEFAULT_SOURCE_LABEL,
          committedBatch?.accountNames ?? []
        ),
        earlierImports: buildEarlierImportLines(latestPage?.importsPage?.recentImports ?? [], committedImportId),
        habitFillIns
      });
      return true;
    }));
    // A failed refresh keeps the commit on screen and raises the shell's
    // refresh notice, whose retry runs it again; a superseded one is silent.
    await runBackgroundRefresh(refreshAfterCommit);
    setIsRecentImportsRefreshing(false);
    // An extra, after the save is on screen: a failed or slow check shows
    // nothing and never touches the saved import.
    void requestCheckup({ viewId })
      .then((report) => {
        setAfterImportCheck(summarizeAfterImportCheck(report));
        setAfterImportReport(report);
      })
      .catch(() => {
        setAfterImportCheck(null);
        setAfterImportReport(null);
      });
  }

  // One file's background check (lever 3): the review's preview, the
  // review's rules.
  async function runReadyFileCheck(item) {
    const memory = await loadAccountMemory().catch(() => null);
    return checkReadyFile({ item, accounts, memory, ownerName: people[0]?.name ?? "", previewImport: previewImportBatch });
  }

  // "Save all": each file that looks right, in review order, checked again
  // and saved through its own commit and fill-in, as its commit button
  // would. It stops at the first file not saved; the ones before it stay
  // saved, it and the rest stay in the queue.
  async function handleSaveReadyFiles() {
    const items = readySplit.ready;
    // A second tap while a run is starting or going does nothing.
    if (!items.length || saveAllRunningRef.current) {
      return;
    }
    saveAllRunningRef.current = true;
    // While the run goes, its files can be neither opened by the review nor
    // opened next after a commit (findNextIntakeItem): a review of one would
    // start from a preview made before the run saved it.
    const runIds = new Set(items.map((item) => item.id));
    savingReadyIdsRef.current = runIds;
    setSavingReadyIds(runIds);
    setReadySaveState({ status: "saving", index: 0, total: items.length });
    setIsRecentImportsRefreshing(true);
    let outcome;
    try {
      outcome = await saveReadyFiles({
        items,
        recheck: (item) => withTimeout(runReadyFileCheck(item), READY_CHECK_TIMEOUT_MS, null),
        commit: (request) => commitImportBatch(request),
        afterCommit: (_checked, commitResult) => requestImportFillIns(commitResult.importId),
        onProgress: ({ index, total }) => setReadySaveState({ status: "saving", index, total })
      });
    } finally {
      saveAllRunningRef.current = false;
    }
    const splitCleanupCommitKey = recordReadyFileSaves(outcome.saved);
    // The saved files leave the queue in the same render as the run's lock.
    savingReadyIdsRef.current = new Set();
    setSavingReadyIds(new Set());
    const stopped = outcome.stopped;
    const failure = stopped?.reason === "failed" ? buildImportPreviewError(stopped.error, importMessages.commitFailed) : null;
    setReadySaveState(stopped
      ? {
        status: "stopped",
        savedCount: outcome.saved.length,
        total: items.length,
        itemId: stopped.item.id,
        fileName: stopped.item.fileName,
        reason: stopped.reason === "failed" && isCommitOutcomeUnknown(stopped.error) ? "unknown" : stopped.reason,
        message: failure?.message,
        diagnosticHref: failure?.diagnosticHref,
        leftCount: outcome.untouched.length
      }
      : null);
    if (failure) {
      // As a failed commit: the error, with its diagnostics, under Recent imports.
      setRecentImportStatus({ tone: "error", message: failure.message, diagnosticHref: failure.diagnosticHref, diagnosticId: failure.diagnosticId });
    }
    // Earlier months are saved now: what waits is checked again.
    readyFileChecks.recheck();
    const lastSaved = outcome.saved.at(-1);
    if (!lastSaved) {
      setIsRecentImportsRefreshing(false);
      return;
    }
    const fillInsByFile = outcome.saved.map((entry) => entry.afterCommit).filter(Boolean);
    const lastImportId = lastSaved.commitResult.importId;
    const savedMonths = outcome.saved.flatMap((entry) => entry.checked.commit.rowsToCommit.map((row) => row.date?.slice(0, 7))).filter(Boolean).sort();
    // The same steps as after a commit (handleCommit).
    await runBackgroundRefresh(() => refreshRecentImportsUntilVisible({
      committedImportId: lastImportId,
      refreshOptions: {
        broadcast: true,
        invalidateImports: true,
        ...(fillInsByFile.length ? { invalidateEntries: true, invalidateMonth: true, invalidateSummary: true, invalidateSplits: true } : {})
      }
    }).then((latestPage) => {
      setPostImportSplitMatchCount(Number(latestPage?.importsPage?.pendingSplitMatchCount ?? 0));
      setPostImportSplitMatchMonth(savedMonths.at(-1) ?? "");
      dispatchSplitCleanup({ type: "commitRefreshed", commitKey: splitCleanupCommitKey });
      const committedBatch = latestPage?.importsPage?.recentImports?.find((item) => item.id === lastImportId);
      setRecentImportStatus((current) => (current?.tone === "error" ? current : {
        tone: "success",
        message: importMessages.recentCommitSuccess(lastSaved.item.fileName, committedBatch?.accountNames ?? []),
        earlierImports: buildEarlierImportLines(latestPage?.importsPage?.recentImports ?? [], lastImportId),
        // One file's fill-in line, with its Undo all, as after its commit;
        // with several, each is in Ask's Done for you.
        habitFillIns: outcome.saved.length === 1 ? fillInsByFile[0] : null
      }));
      return true;
    }));
    setIsRecentImportsRefreshing(false);
    // As after a commit: a failed or slow check shows nothing.
    void requestCheckup({ viewId })
      .then((report) => {
        setAfterImportCheck(summarizeAfterImportCheck(report));
        setAfterImportReport(report);
      })
      .catch(() => {
        setAfterImportCheck(null);
        setAfterImportReport(null);
      });
  }

  // Clear on the files to look at one by one: they leave the queue (sent
  // files keep waiting for the next visit), the files that look right and
  // the file in review stay, so its commit still deletes its waiting file.
  function handleClearFilesToLookAt() {
    setIntakeQueue((current) => current.filter((item) => readyIds.has(item.id) || item.id === activeIntakeItemId));
    setIntakeFolderName("");
    setIntakeLeftOut([]);
    setIsIntakeFolderCut(false);
  }

  // What each saved file leaves behind, as a commit does: its done chip and
  // visit record, the account it was remembered for, and its place in the
  // queue gone. The last one's summary (with its rollback) shows as Done.
  function recordReadyFileSaves(saved) {
    if (!saved.length) {
      return 0;
    }
    const savedIds = new Set(saved.map((entry) => entry.item.id));
    const memoryWrites = saved.flatMap((entry) => entry.checked.commit.accountMemoryWrites);
    if (memoryWrites.length) {
      setAccountMemory((current) => ({
        remembered: [
          ...memoryWrites,
          ...(current?.remembered ?? []).filter((entry) => !memoryWrites.some((write) => write.key === entry.key))
        ],
        cardLast4: current?.cardLast4 ?? []
      }));
      accountMemoryRequestRef.current = null;
    }
    const committedAt = new Date().toISOString();
    setCommittedBatchFiles((current) => [
      ...current,
      ...saved.map(({ item, checked, commitResult }) => {
        const label = describeIntakeItemLabel(item);
        const isStatementFile = checked.prepared.statementImportMeta.sourceType === "pdf";
        return {
          id: item.id,
          label,
          title: item.fileName,
          importId: commitResult.importId,
          visit: buildVisitFileRecord({
            id: item.id,
            label,
            fileName: item.fileName,
            importId: commitResult.importId,
            committedAt,
            rows: checked.commit.rowsToCommit,
            statementReconciliations: isStatementFile ? checked.preview.statementReconciliations ?? [] : [],
            accounts
          })
        };
      })
    ]);
    setIntakeQueue((current) => current.filter((item) => !savedIds.has(item.id)));
    splitCleanupCommitCountRef.current += 1;
    const splitCleanupCommitKey = splitCleanupCommitCountRef.current;
    dispatchSplitCleanup({ type: "commitSaved", commitKey: splitCleanupCommitKey });
    const last = saved.at(-1);
    const { preview: lastPreview, prepared: lastPrepared, commit: lastCommit } = last.checked;
    const lastReconciliations = lastPreview.statementReconciliations ?? [];
    const isLastStatement = lastPrepared.statementImportMeta.sourceType === "pdf" && lastReconciliations.length > 0;
    const lastSourceLabel = lastCommit.committedSourceLabel || DEFAULT_SOURCE_LABEL;
    setLastCommitSummary(buildImportDoneSummary({
      importId: last.commitResult.importId,
      fileName: last.item.fileName,
      accounts,
      title: isLastStatement
        ? buildStatementTitle({ parserKey: lastPrepared.statementImportMeta.parserKey, statementReconciliations: lastReconciliations, sourceLabel: lastSourceLabel })
        : lastSourceLabel,
      sourceLabel: lastSourceLabel,
      preview: lastPreview,
      previewRows: lastPreview.previewRows ?? [],
      statementReconciliations: lastReconciliations,
      isStatement: isLastStatement,
      removedEntryCount: 0
    }));
    return splitCleanupCommitKey;
  }

  async function handleExplainMismatch() {
    if (!preview || isExplainingMismatch) {
      return;
    }
    // Past the explanation route's cap: say so instead of sending it.
    if (jsonBodyBytes({ preview }) > IMPORT_EXPLAIN_MAX_BYTES) {
      setPreviewError({ message: limitsCopy.explainTooBig });
      return;
    }
    setIsExplainingMismatch(true);
    try {
      const response = await fetch("/api/ai-assist/import-explanation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preview })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error ?? "Could not explain the statement mismatch.");
      }
      setAiMismatchExplanations(data.explanations ?? []);
    } catch (error) {
      setPreviewError(buildImportPreviewError(error, "Could not explain the statement mismatch."));
    } finally {
      setIsExplainingMismatch(false);
    }
  }

  async function handleRankDuplicateCandidates() {
    if (isRankingDuplicates) {
      return;
    }
    const pairs = previewRows.flatMap((row) => (row.reconciliationMatches ?? []).map((match) => ({
      rowId: row.rowId,
      existingTransactionId: match.existingTransactionId,
      incomingDescription: row.description,
      existingDescription: match.description
    }))).filter((pair) => pair.existingTransactionId).slice(0, 12);
    if (!pairs.length) {
      return;
    }
    setIsRankingDuplicates(true);
    try {
      const response = await fetch("/api/ai-assist/import-match-ranking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pairs })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error ?? "Could not rank duplicate candidates.");
      }
      setAiDuplicateScores(data.scores ?? []);
      if (data.reason) {
        setPreviewError({ message: data.reason });
      }
    } catch (error) {
      setPreviewError(buildImportPreviewError(error, "Could not rank duplicate candidates."));
    } finally {
      setIsRankingDuplicates(false);
    }
  }

  async function refreshRecentImportsUntilVisible({
    committedImportId,
    refreshOptions
  }) {
    const maxAttempts = 20;
    let latestPage = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      latestPage = await onRefresh(refreshOptions);
      if (!committedImportId || latestPage?.importsPage?.recentImports?.some((item) => item.id === committedImportId)) {
        return latestPage;
      }

      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
    }

    return latestPage;
  }

  // The fill-in line's "See them": Ask's Done for you, opened on this file.
  function handleSeeHabitFillIns(fillIns) {
    navigate(buildAskLocation(new URLSearchParams(window.location.search), { done: fillIns.groupId }));
  }

  // The fill-in line's Undo all: one all-or-nothing request; then the pages
  // that show entries and Splits read again.
  async function handleUndoHabitFillIns(fillIns) {
    const result = await undoImportFillIns(fillIns.groupId);
    if (result.ok) {
      runBackgroundRefresh(() => onRefresh({
        broadcast: true,
        invalidateEntries: true,
        invalidateMonth: true,
        invalidateSummary: true,
        invalidateSplits: true
      }));
    }
    return result;
  }

  async function handleRollback(importId) {
    setIsSubmitting(true);
    setIsRecentImportsRefreshing(true);
    try {
      await rollbackImportBatch(importId);
      setCommittedBatchFiles((current) => current.filter((file) => file.importId !== importId));
      await onRefresh({
        broadcast: true,
        invalidateEntries: true,
        invalidateImports: true,
        invalidateMonth: true,
        invalidateSummary: true,
        invalidateSplits: true
      });
    } finally {
      setIsSubmitting(false);
      setIsRecentImportsRefreshing(false);
    }
  }

  function clearStatementFixes() {
    statementFixesRef.current = [];
    autoAppliedStatementFixKeysRef.current = new Set();
    setAutoAppliedStatementFixCount(0);
    setDismissedStatementFindingIds([]);
    setIsEditingStatementRows(false);
    setKeepsNoLongerListedEntries(false);
    setWrongCardChoices({ confirmed: [], kept: [] });
    chargedAgainChoicesRef.current = {};
    setChargedAgainChoices({});
  }

  // "Use the bank's charge" or "Keep both" on a charged-again entry. A
  // statement's check is worked out again, as the pick changes its balance.
  function chooseChargedAgain(transactionId, choice) {
    const next = { ...chargedAgainChoicesRef.current, [transactionId]: choice };
    chargedAgainChoicesRef.current = next;
    setChargedAgainChoices(next);
    if (statementImportMeta.sourceType === "pdf") {
      return refreshPreviewFromRows({
        rows: previewRowsRef.current.map(importService.buildRawRowFromPreviewRow),
        nextStatementCheckpoints: statementCheckpointsRef.current,
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed
      });
    }
    return undefined;
  }

  // The user's answer on the wrong-card Apple Pay cards: confirm the
  // removal, keep the entries, or take a confirmation back before commit.
  function confirmWrongCardRemoval(transactionIds) {
    setWrongCardChoices((current) => ({
      confirmed: Array.from(new Set([...current.confirmed, ...transactionIds])),
      kept: current.kept.filter((id) => !transactionIds.includes(id))
    }));
  }

  function keepWrongCardEntries(transactionIds) {
    setWrongCardChoices((current) => ({
      confirmed: current.confirmed.filter((id) => !transactionIds.includes(id)),
      kept: Array.from(new Set([...current.kept, ...transactionIds]))
    }));
  }

  function undoWrongCardRemoval(transactionIds) {
    setWrongCardChoices((current) => ({ ...current, confirmed: current.confirmed.filter((id) => !transactionIds.includes(id)) }));
  }

  // `context` carries the file's source type and checkpoints when this runs
  // right after a first preview, before the panel state has caught up.
  function refreshWithStatementFixes(nextStatementFixes, context = {}) {
    statementFixesRef.current = nextStatementFixes;
    return refreshPreviewFromRows({
      rows: previewRowsRef.current.map(importService.buildRawRowFromPreviewRow),
      nextStatementFixes,
      nextSourceType: context.nextSourceType ?? statementImportMeta.sourceType,
      nextStatementCheckpoints: context.nextStatementCheckpoints ?? statementCheckpointsRef.current,
      activeMessage: importMessages.statementReconciliationRefreshing,
      successMessage: importMessages.statementReconciliationRefreshed
    });
  }

  function applyStatementFixes(fixes, context) {
    const keys = new Set(statementFixesRef.current.map(getStatementFixKey));
    return refreshWithStatementFixes([
      ...statementFixesRef.current,
      ...fixes.filter((fix) => !keys.has(getStatementFixKey(fix)))
    ], context);
  }

  function undoStatementFixes(fixes) {
    const keys = new Set(fixes.map(getStatementFixKey));
    return refreshWithStatementFixes(statementFixesRef.current.filter((fix) => !keys.has(getStatementFixKey(fix))));
  }

  function changeAutomaticStatementFixes(isAutomatic) {
    writeAutomaticStatementFixes(isAutomatic);
    setIsAutomaticStatementFixes(isAutomatic);
  }

  // With "Fix it for me" on, the fixes a statement proves are applied once,
  // as if the user had approved them; they stay undoable until the commit.
  function applyProvenStatementFixes(nextPreview, isAutomatic, context) {
    if (!isAutomatic || nextPreview?.statementReconciliations?.length === 0) {
      return;
    }
    const proven = getProvenStatementFixes(nextPreview?.statementDiagnosis, autoAppliedStatementFixKeysRef.current);
    if (!proven.length) {
      return;
    }
    for (const fix of proven) {
      autoAppliedStatementFixKeysRef.current.add(getStatementFixKey(fix));
    }
    setAutoAppliedStatementFixCount((current) => current + proven.length);
    void applyStatementFixes(proven, context);
  }

  function dismissStatementFindings(findingIds) {
    setDismissedStatementFindingIds((current) => Array.from(new Set([...current, ...findingIds])));
  }

  function updatePreviewRow(rowId, patch) {
    // Edits to reconciliation-sensitive fields invalidate prior match decisions, so
    // the row goes back to a neutral "included until re-previewed" state.
    const reconciliationKeyFields = ["date", "description", "amountMinor", "entryType", "transferDirection", "accountId", "accountName"];
    const shouldClearReconciliationMatches = reconciliationKeyFields.some((field) => Object.prototype.hasOwnProperty.call(patch, field));
    setPreviewRows((current) => current.map((row) => (
      row.rowId === rowId
        ? {
          ...row,
          ...patch,
          // The person's own category: habits leave it after the commit.
          ...(Object.prototype.hasOwnProperty.call(patch, "categoryName") ? { categoryChosen: true } : {}),
          reconciliationMatches: shouldClearReconciliationMatches ? undefined : row.reconciliationMatches,
          reconciliationMatch: shouldClearReconciliationMatches ? undefined : row.reconciliationMatch,
          reconciliationMatchCount: shouldClearReconciliationMatches ? undefined : row.reconciliationMatchCount,
          reconciliationTargetTransactionId: shouldClearReconciliationMatches ? undefined : row.reconciliationTargetTransactionId,
          // A card payment pair was found for the row as it was.
          transferMatch: shouldClearReconciliationMatches && row.transferMatch?.basis === "clear_pair" ? undefined : row.transferMatch,
          commitStatus: shouldClearReconciliationMatches ? "included" : (patch.commitStatus ?? row.commitStatus),
          commitStatusReason: shouldClearReconciliationMatches ? undefined : row.commitStatusReason,
          commitStatusExplicit: shouldClearReconciliationMatches ? false : row.commitStatusExplicit
        }
        : row
    )));
  }

  // Ticks or unticks one card payment pair; the commit links only ticked ones.
  function setClearPairTicked(rowId, ticked) {
    setPreviewRows((current) => current.map((row) => (
      row.rowId === rowId ? { ...row, transferMatchDeclined: ticked ? undefined : true } : row
    )));
  }

  function openSplitMatchReview() {
    const params = new URLSearchParams({
      view: viewId || "household",
      month: postImportSplitMatchMonth || previewRows[0]?.date?.slice(0, 7) || safeImportsPage.recentImports[0]?.endDate?.slice(0, 7) || "",
      split_mode: "matches"
    });
    if (!params.get("month")) {
      params.delete("month");
    }
    navigate({
      pathname: "/splits",
      search: `?${params.toString()}`
    });
  }

  function updatePreviewRowAccount(rowId, patch) {
    let nextRows = [];
    setPreviewRows((current) => {
      nextRows = current.map((row) => (
        row.rowId === rowId
          ? {
            ...row,
            ...patch,
            reconciliationMatches: undefined,
            reconciliationMatch: undefined,
            reconciliationMatchCount: undefined,
            reconciliationTargetTransactionId: undefined,
            commitStatus: "included",
            commitStatusReason: undefined,
            commitStatusExplicit: false
          }
          : row
      ));
      return nextRows;
    });

    // Account changes alter the backend candidate set, so a local clear is not
    // enough. Re-run preview immediately to avoid leaving stale near-match
    // badges on rows that should disappear after remapping.
    void refreshPreviewFromRows({
      rows: nextRows.map(importService.buildRawRowFromPreviewRow),
      activeMessage: importMessages.accountMappingRefreshing,
      successMessage: importMessages.accountMappingRefreshed
    });
  }

  function updatePreviewRowCommitStatus(rowId, commitStatus) {
    const nextRows = previewRows.map((row) => (
      row.rowId === rowId
        ? {
          ...row,
          commitStatus,
          reconciliationTargetTransactionId: commitStatus === "included" ? row.reconciliationTargetTransactionId : undefined,
          commitStatusReason: getPreviewCommitStatusReason(commitStatus, row.reconciliationMatches?.[0]?.matchKind ?? row.reconciliationMatch?.matchKind),
          isCertifiedConflict: commitStatus === "included" ? false : row.isCertifiedConflict,
          isStatementMatchResolved: false,
          commitStatusExplicit: true
        }
        : row
    ));
    setPreviewRows(nextRows);
    if (statementCheckpoints.length) {
      void refreshPreviewFromRows({
        rows: nextRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed
      });
    }
  }

  const displayedRecentImports = useMemo(() => {
    if (!optimisticRecentImport) {
      return safeImportsPage.recentImports;
    }

    return [
      optimisticRecentImport,
      ...safeImportsPage.recentImports.filter((item) => item.id !== optimisticRecentImport.id)
    ];
  }, [optimisticRecentImport, safeImportsPage.recentImports]);

  const recentImportAccountOptions = useMemo(
    () => getRecentImportAccountOptions(displayedRecentImports, accounts),
    [accounts, displayedRecentImports]
  );
  const filteredRecentImports = useMemo(
    () => filterRecentImportsByAccount(displayedRecentImports, recentImportAccountFilter),
    [displayedRecentImports, recentImportAccountFilter]
  );
  const recentImportModel = useMemo(
    () => buildRecentImportModel(filteredRecentImports, recentImportPage),
    [filteredRecentImports, recentImportPage]
  );

  useEffect(() => {
    setRecentImportPage((current) => Math.min(Math.max(current, 1), recentImportModel.pageCount));
  }, [recentImportModel.pageCount]);

  useEffect(() => {
    if (optimisticRecentImport && safeImportsPage.recentImports.some((item) => item.id === optimisticRecentImport.id)) {
      setOptimisticRecentImport(null);
    }
  }, [optimisticRecentImport, safeImportsPage.recentImports]);

  // Links an estimate whose bank row is gone to the row of this file the
  // user picked as its final charge (rowId null: none); a row linked before
  // goes back to how the preview had it.
  function linkUnlistedEstimate(estimate, rowId) {
    setPreviewRows((currentRows) => currentRows.map((row) => {
      if (row.rowId === rowId) {
        return {
          ...row,
          reconciliationTargetTransactionId: estimate.transactionId,
          commitStatus: "included",
          commitStatusReason: importMessages.unlistedEstimateLinkedReason(
            estimate.originalAmount,
            formatService.money(estimate.amountMinor),
            formatService.money(row.amountMinor)
          ),
          commitStatusExplicit: true
        };
      }
      if (row.reconciliationTargetTransactionId === estimate.transactionId) {
        const original = preview?.previewRows?.find((item) => item.rowId === row.rowId);
        return {
          ...row,
          reconciliationTargetTransactionId: original?.reconciliationTargetTransactionId,
          commitStatus: original?.commitStatus ?? "included",
          commitStatusReason: original?.commitStatusReason,
          commitStatusExplicit: false
        };
      }
      return row;
    }));
  }

  function promotePreviewRowReconciliationTarget(rowId, targetTransactionId) {
    const nextRows = previewRows.map((row) => (
      row.rowId === rowId
        ? {
          ...row,
          reconciliationTargetTransactionId: targetTransactionId,
          commitStatus: "included",
          commitStatusReason: "This import will promote the selected existing ledger row instead of creating a new one.",
          commitStatusExplicit: true
        }
        : row
    ));
    setPreviewRows(nextRows);
    if (statementCheckpoints.length) {
      void refreshPreviewFromRows({
        rows: nextRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed
      });
    }
  }

  function getPreviewAccountOwnerPatch(accountName, row, accountId) {
    // Direct-account imports carry a single owner. Joint/shared imports keep
    // their existing ownership semantics and do not auto-rewrite owner names.
    if (row.ownershipType !== "direct") {
      return {};
    }

    const nextOwnerName = importService.getDirectOwnerForAccount(accounts, people, accountName, row.ownerName ?? ownerName, accountId);
    return nextOwnerName ? { ownerName: nextOwnerName } : {};
  }

  function updateStatementCheckpoint(index, patch) {
    setStatementCheckpoints((current) => current.map((checkpoint, checkpointIndex) => (
      checkpointIndex === index ? { ...checkpoint, ...patch } : checkpoint
    )));
  }

  function remapPreviewAccount(fromAccountName, toAccountId) {
    if (!toAccountId) {
      return;
    }

    const nextAccount = accounts.find((account) => account.id === toAccountId);
    if (!nextAccount) {
      return;
    }

    // Statement account labels are parser hints. This remap replaces that hint
    // with a real app account across both preview rows and checkpoints.
    const nextRows = previewRowsRef.current.map((row) => (
      getPreviewRowStatementAccountName(row) === fromAccountName
        ? {
          ...row,
          statementAccountName: fromAccountName,
          accountId: nextAccount.id,
          accountName: nextAccount.name,
          ...getPreviewAccountOwnerPatch(nextAccount.name, row, nextAccount.id)
        }
        : row
    ));
    const nextCheckpoints = statementCheckpointsRef.current.map((checkpoint) => (
      getCheckpointDetectedAccountName(checkpoint) === fromAccountName
        ? { ...checkpoint, detectedAccountName: fromAccountName, accountId: nextAccount.id, accountName: nextAccount.name }
        : checkpoint
    ));
    setPreviewRows(nextRows);
    setStatementCheckpoints(nextCheckpoints);
    previewRowsRef.current = nextRows;
    statementCheckpointsRef.current = nextCheckpoints;
    void refreshPreviewFromRows({
      rows: nextRows.map(importService.buildRawRowFromPreviewRow),
      nextStatementCheckpoints: nextCheckpoints,
      activeMessage: importMessages.accountMappingRefreshing,
      successMessage: importMessages.accountMappingRefreshed
    });
  }

  async function applyStatementAccountMapping(fromAccountName, nextAccount) {
    const nextRows = previewRowsRef.current.map((row) => (
      getPreviewRowStatementAccountName(row) === fromAccountName
        ? {
          ...row,
          statementAccountName: fromAccountName,
          accountId: nextAccount.id,
          accountName: nextAccount.name,
          ...getCreatedAccountOwnerPatch(nextAccount, row)
        }
        : row
    ));
    const nextCheckpoints = statementCheckpointsRef.current.map((checkpoint) => (
      getCheckpointDetectedAccountName(checkpoint) === fromAccountName
        ? { ...checkpoint, detectedAccountName: fromAccountName, accountId: nextAccount.id, accountName: nextAccount.name }
        : checkpoint
    ));

    setPreviewRows(nextRows);
    setStatementCheckpoints(nextCheckpoints);
    previewRowsRef.current = nextRows;
    statementCheckpointsRef.current = nextCheckpoints;
    try {
      await refreshPreviewFromRows({
        rows: nextRows.map(importService.buildRawRowFromPreviewRow),
        nextStatementCheckpoints: nextCheckpoints,
        activeMessage: importMessages.accountMappingRefreshing,
        successMessage: importMessages.accountMappingRefreshed
      });
    } catch {
      // refreshPreviewFromRows already translated the failure into UI state.
    }
  }

  function openCreateStatementAccountDialog(statementAccountName) {
    const checkpoint = statementCheckpoints.find((item) => getCheckpointDetectedAccountName(item) === statementAccountName);
    const kind = inferStatementAccountKind(statementAccountName, statementImportMeta.parserKey);
    const openingBalanceMinor = inferOpeningBalanceInputMinor({
      checkpoint,
      kind,
      previewRows: previewRows.filter((row) => getPreviewRowStatementAccountName(row) === statementAccountName)
    });

    setPendingStatementAccountName(statementAccountName);
    setAccountDialogError("");
    setAccountDialog({
      mode: "create",
      accountId: "",
      name: checkpoint?.accountName || statementAccountName,
      institution: inferStatementInstitution(statementAccountName, statementImportMeta.parserKey),
      kind,
      currency: "SGD",
      openingBalance: formatService.formatMinorInput(openingBalanceMinor),
      ownerPersonId: viewId === "household" ? "" : viewId,
      isJoint: viewId === "household"
    });
  }

  function getCreatedAccountOwnerPatch(account, row) {
    if (row.ownershipType !== "direct") {
      return {};
    }
    if (account.isJoint) {
      return {};
    }

    const owner = people.find((person) => person.id === account.ownerPersonId);
    return owner ? { ownerName: owner.name } : {};
  }

  async function handleSaveStatementAccount() {
    if (!accountDialog || !pendingStatementAccountName) {
      return;
    }

    setIsSubmitting(true);
    setAccountDialogError("");
    try {
      const data = await saveAccount({
        mode: "create",
        accountId: "",
        name: accountDialog.name,
        institution: accountDialog.institution,
        kind: accountDialog.kind,
        currency: accountDialog.currency,
        openingBalanceMinor: formatService.parseDraftMoneyInput(accountDialog.openingBalance ?? "0"),
        ownerPersonId: accountDialog.ownerPersonId,
        isJoint: accountDialog.isJoint
      });
      const createdAccount = {
        id: data.accountId,
        name: accountDialog.name.trim(),
        institution: accountDialog.institution.trim(),
        kind: accountDialog.kind,
        currency: accountDialog.currency,
        ownerPersonId: accountDialog.isJoint ? "" : accountDialog.ownerPersonId,
        isJoint: accountDialog.isJoint
      };
      const detectedAccountName = pendingStatementAccountName;
      await onRefresh(buildImportAccountCreationRefreshPlan());
      await applyStatementAccountMapping(detectedAccountName, createdAccount);
      setReviewChangeCount((count) => count + 1);
      setUploadStatus({ tone: "success", message: importMessages.accountCreatedFromStatement(createdAccount.name) });
      setAccountDialog(null);
      setPendingStatementAccountName("");
    } catch (error) {
      setAccountDialogError(error instanceof Error ? error.message : "Account save failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleRefreshStatementReconciliation() {
    if (!previewRows.length) {
      return;
    }

    void refreshPreviewFromRows({
      rows: previewRows.map(importService.buildRawRowFromPreviewRow),
      activeMessage: importMessages.statementReconciliationRefreshing,
      successMessage: importMessages.statementReconciliationRefreshed
    });
  }

  async function handleDeleteDiagnosticLedgerRow(row) {
    if (!row?.id) {
      throw new Error("Missing ledger row id.");
    }

    setUploadStatus({ tone: "active", message: `Deleting ${row.description || "ledger row"} and refreshing statement check.` });
    setIsSubmitting(true);
    try {
      await deleteDiagnosticLedgerEntry(row);
      deletedDiagnosticLedgerIdsRef.current.add(row.id);
      setPreview((currentPreview) => filterDeletedDiagnosticLedgerRowsFromPreview(
        currentPreview,
        deletedDiagnosticLedgerIdsRef.current
      ));
      await refreshPreviewFromRows({
        rows: previewRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed,
        silent: true
      });
      setUploadStatus({ tone: "success", message: "Ledger row deleted. Statement check refreshed." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to delete ledger row.";
      setUploadStatus({ tone: "error", message });
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDeleteDiagnosticLedgerRows(rows) {
    const ledgerRows = rows.filter((row) => row?.id);
    if (!ledgerRows.length) {
      throw new Error("No ledger rows were available to delete.");
    }

    setUploadStatus({
      tone: "active",
      message: importMessages.deleteDiagnosticEntriesProgress(ledgerRows.length)
    });
    setIsSubmitting(true);
    try {
      for (const row of ledgerRows) {
        await deleteDiagnosticLedgerEntry(row);
        deletedDiagnosticLedgerIdsRef.current.add(row.id);
      }
      setPreview((currentPreview) => filterDeletedDiagnosticLedgerRowsFromPreview(
        currentPreview,
        deletedDiagnosticLedgerIdsRef.current
      ));
      await refreshPreviewFromRows({
        rows: previewRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed,
        silent: true
      });
      setUploadStatus({
        tone: "success",
        message: importMessages.deleteDiagnosticEntriesSuccess(ledgerRows.length)
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to delete ledger rows.";
      setUploadStatus({ tone: "error", message });
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSetDiagnosticLedgerPostDate(row, postDate, options = {}) {
    if (!row?.id) {
      throw new Error("Missing ledger row id.");
    }
    if (!postDate) {
      throw new Error("Missing posted date.");
    }

    const formattedPostDate = options.label ?? postDate;
    const activeMessage = options.mode === "defer"
      ? importMessages.deferDiagnosticEntryProgress({ description: row.description, deferDate: formattedPostDate })
      : importMessages.setDiagnosticPostDateProgress({ description: row.description, postDate: formattedPostDate });
    const successMessage = options.mode === "defer"
      ? importMessages.deferDiagnosticEntrySuccess({ deferDate: formattedPostDate })
      : importMessages.setDiagnosticPostDateSuccess({ postDate: formattedPostDate });

    setUploadStatus({ tone: "active", message: activeMessage });
    setIsSubmitting(true);
    try {
      await updateDiagnosticLedgerPostDate(row, postDate);
      await refreshPreviewFromRows({
        rows: previewRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed,
        silent: true
      });
      setUploadStatus({ tone: "success", message: successMessage });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to update posted date.";
      await refreshPreviewFromRows({
        rows: previewRows.map(importService.buildRawRowFromPreviewRow),
        activeMessage: importMessages.statementReconciliationRefreshing,
        successMessage: importMessages.statementReconciliationRefreshed,
        silent: true
      });
      setUploadStatus({
        tone: "error",
        message: importMessages.setDiagnosticPostDateUnconfirmed(message)
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  // The account check's "Remove this entry": an entry the bank's statement
  // never listed. A failed delete surfaces in the confirm; a failed refresh
  // keeps the delete and shows the retryable notice.
  async function handleRemoveUnlistedEntry(entry) {
    await deleteDiagnosticLedgerEntry({ id: entry.entryId, description: entry.description });
    runBackgroundRefresh(() => onRefresh({
      broadcast: true,
      invalidateEntries: true,
      invalidateImports: true,
      invalidateMonth: true,
      invalidateSummary: true,
      invalidateSplits: true
    }));
  }

  async function deleteDiagnosticLedgerEntry(row) {
    const response = await fetch("/api/entries/delete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ entryId: row.id })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error ?? `Failed to delete ${row.description || "ledger row"}.`);
    }
  }

  async function updateDiagnosticLedgerPostDate(row, postDate) {
    const response = await fetch("/api/entries/update-post-date", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ entryId: row.id, postDate })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error ?? `Failed to update posted date for ${row.description || "ledger row"}.`);
    }
  }

  // Counts a change to the file in review that opening another file would
  // drop.
  function trackReviewChange(handler) {
    return (...args) => {
      setReviewChangeCount((count) => count + 1);
      return handler(...args);
    };
  }

  // A new drop after the last batch finished starts a new list of files.
  function startBatchIfIdle() {
    if (!isBatchInProgress) {
      setCommittedBatchFiles([]);
      setSkippedLockedFiles([]);
      setAfterImportReport(null);
    }
  }

  // The visit card's "Look at it": a statement that does not add up opens
  // its account in Check every account; anything else goes where its
  // finding says it is fixed.
  function lookAtVisitItem(item) {
    if (item.kind === "statement_off") {
      const row = panelRef.current?.querySelector(`.import-account-check-row[data-account-id="${CSS.escape(item.accountId)}"]`);
      const check = row?.closest("details");
      if (row instanceof HTMLElement && check) {
        check.open = true;
        row.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      navigate({ pathname: "/check", search: viewId && viewId !== "household" ? `?view=${encodeURIComponent(viewId)}` : "" });
      return;
    }
    navigate(item.path || "/check");
  }

  function showRecentImports() {
    setRecentImportsOpen(true);
    window.requestAnimationFrame(() => document.getElementById("import-history")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  // "Done" ends the visit: the card goes and copies left in the queue
  // (listed as skipped) go with it.
  function finishVisit() {
    setLastCommitSummary(null);
    setCommittedBatchFiles([]);
    setSkippedLockedFiles([]);
    setAfterImportCheck(null);
    setAfterImportReport(null);
    setIntakeQueue((current) => current.filter((item) => !item.duplicate));
    setIntakeFolderName("");
    setIntakeLeftOut([]);
    setIsIntakeFolderCut(false);
  }

  // Scrolls to the control that fixes a blocker. Rows to check are decided
  // in the row editor, which a statement opens on request.
  // A blocker (or a bare target) to jump to; J and K carry on from a
  // blocker jumped to by any means.
  function jumpToBlocker(blockerOrTarget) {
    const target = blockerOrTarget.target ?? blockerOrTarget;
    if (typeof blockerOrTarget.order === "number") {
      blockerCursorRef.current = blockerOrTarget.order;
    }
    if (target.kind === "review-rows" && isStatementReview && !isEditingStatementRows) {
      setIsEditingStatementRows(true);
      setPendingJumpTarget(target);
      return;
    }
    jumpToImportTarget(target, panelRef.current ?? document);
  }

  // "Skip for now": the file in review goes to the end of the queue, still
  // parsed, and the next file opens. A file that was dropped on its own (or
  // pasted) joins the queue first. Nothing is saved.
  function handleSkipForNow() {
    const nextItem = nextIntakeItem;
    if (!nextItem) {
      return;
    }
    // Pasted CSV text has no file; it queues as text under its source label.
    const source = currentImportSourceRef.current ?? (csvText ? { parsed: null, sourceType: "csv", csvText, fileName: sourceLabel } : null);
    if (activeIntakeItem) {
      setIntakeQueue((current) => skipIntakeItem(current, activeIntakeItem.id));
    } else if (source) {
      const item = buildIntakeQueueItem({
        id: `${Date.now()}-skipped-${source.fileName ?? source.parsed?.sourceLabel ?? sourceLabel}`,
        fileName: source.fileName ?? source.parsed?.sourceLabel ?? sourceLabel,
        parsed: source.parsed,
        sourceType: source.sourceType,
        csvText: source.csvText,
        inbox: safeImportsPage.importInbox,
        existingFingerprints: new Set(intakeQueue.map((queued) => queued.fingerprint))
      });
      tagIntakeItem(item, source);
      setIntakeQueue((current) => skipIntakeItem([...current, item], item.id));
    }
    void handleLoadIntakeItem(nextItem);
  }

  // A chip in the phone sheet closes the sheet first; its action runs once
  // focus has come back from the sheet, so a jump keeps the focus it moves.
  function afterClosingProgressSheet(action) {
    return (...args) => {
      setIsProgressSheetOpen(false);
      setAfterProgressSheet(() => () => action(...args));
    };
  }

  function showCurrentFile() {
    const section = preview ? previewSectionRef.current : mappingSectionRef.current ?? previewSectionRef.current;
    if (section) {
      revealAndFocus(section);
    }
  }

  function showDoneFile() {
    const heading = panelRef.current?.querySelector(".import-done-card h3");
    if (heading instanceof HTMLElement) {
      revealAndFocus(heading);
    }
  }

  // An official statement is reviewed card by card (ImportPreviewReview);
  // its optional AI checks then sit under "More checks".
  const isStatementReview = statementImportMeta.sourceType === "pdf" && statementReconciliations.length > 0;
  // Any file in review folds Bring files to one line ("Change" opens it
  // again). A plain CSV keeps its column mapping beside its preview.
  // With a commit just made and no other file open, the step is Done; a
  // file opened after it (a CSV waits for its preview in Bring files) shows
  // the commit's summary in short above it instead.
  const isFileOpen = Boolean(preview || activeIntakeItemId);
  const importStage = preview ? "review" : lastCommitSummary && !activeIntakeItemId ? "done" : "bring";
  const canCollapseBringFiles = Boolean(preview);
  const isBringFilesShown = !canCollapseBringFiles || isBringFilesOpen;
  const isMappingShown = importWorkflowModel.readyForMapping && (isBringFilesShown || isMappingNeeded);
  // With files queued, or Bring files opened again over a file in review,
  // the drop zone is one slim line so the queue starts on the first screen.
  const isDropZoneSlim = intakeQueue.length > 0 || (canCollapseBringFiles && isBringFilesOpen);
  const nextIntakeItem = findNextIntakeItem(intakeQueue, activeIntakeItemId, savingReadyIds);
  // A batch is in progress while a file is queued, in review, or just
  // committed; the import bar then sticks to the top (desktop and tablet).
  const isBatchInProgress = Boolean(preview || lastCommitSummary || activeIntakeItemId) || intakeQueue.length > 0;
  // The new look moves the up and down shortcut clear of the commit bar
  // while a batch is open (new-look.css), in the same commit as the bar.
  const newLook = useNewLook();
  useLayoutEffect(() => (newLook && isBatchInProgress ? holdPageFlag(PAGE_FLAG.pageActionBar) : undefined), [newLook, isBatchInProgress]);
  const activeIntakeItem = activeIntakeItemId ? intakeQueue.find((item) => item.id === activeIntakeItemId) : undefined;
  const currentBatchFile = activeIntakeItem
    ? { id: activeIntakeItem.id, label: describeIntakeItemLabel(activeIntakeItem), title: activeIntakeItem.fileName }
    : preview
      ? {
        id: "current",
        label: describeImportFileLabel({
          fileName: preview.sourceLabel ?? sourceLabel,
          sourceType: statementImportMeta.sourceType,
          parserKey: statementImportMeta.parserKey,
          checkpoints: statementCheckpoints
        }),
        title: preview.sourceLabel ?? sourceLabel
      }
      : null;
  // The card names the account itself only when no Account row does.
  const previewAccountNames = [...new Set(previewRows.map((row) => row.accountName).filter(Boolean))];
  const singlePreviewAccountName = previewAccountNames.length === 1 ? previewAccountNames[0] : undefined;
  const importBatch = isBatchInProgress
    ? buildImportBatchFiles({ committedFiles: committedBatchFiles, currentFile: currentBatchFile, queue: savingReadyIds.size ? intakeQueue.filter((item) => !savingReadyIds.has(item.id)) : intakeQueue, activeItemId: activeIntakeItemId, skippedFiles: skippedLockedFiles })
    : { files: [], index: 0, total: 0 };
  // Friction fix 2: after the last file of a visit with two or more saved,
  // one card for the visit instead of the last file's Done card.
  const visitFiles = committedBatchFiles.map((file) => file.visit).filter(Boolean);
  const isVisitCardShown = importStage === "done" && shouldShowVisitCard({ committedCount: visitFiles.length, hasNextFile: Boolean(nextIntakeItem) });
  const visitSummary = isVisitCardShown
    ? buildVisitSummary({
      files: visitFiles,
      afterItems: listAfterImportItems(afterImportReport, visitFiles),
      skipped: [
        ...skippedLockedFiles.map((file) => ({ fileName: file.name, reason: importMessages.visitSkipReasons.locked })),
        ...intakeQueue.filter((item) => item.duplicate || item.unreadable).map((item) => ({
          fileName: item.fileName,
          reason: item.unreadable ? importMessages.visitSkipReasons.unreadable : importMessages.visitSkipReasons.copy
        }))
      ]
    })
    : null;
  // Each queued file's accounts (friction fix 1), once the memory is read.
  const queueAccountResolutions = new Map(intakeQueue.map((item) => [item.id, resolveImportAccounts({ parsed: item.parsed, accounts, memory: accountMemory })]));
  // Lever 3: each queued file is checked in the background, one at a time,
  // with the preview its review would make (import-ready-files.js); the
  // ones that look right wait under one "Save all", the rest below them.
  const orderedIntakeQueue = orderIntakeQueue(intakeQueue);
  const readyFileChecks = useReadyFileChecks({
    queue: orderedIntakeQueue,
    check: runReadyFileCheck,
    isEnabled: readySaveState?.status !== "saving",
    // An account added, renamed or archived changes what a file matches.
    resetKey: accounts.map((account) => [account.id, account.name, account.ownerLabel, account.isJoint, account.isActive].join(":")).join("|")
  });
  const readySplit = splitReadyFiles(
    orderedIntakeQueue.filter((item) => item.id !== activeIntakeItemId),
    readyFileChecks.assessments
  );
  const readyIds = new Set(readySplit.ready.map((item) => item.id));
  const queueOthers = readyIds.size ? intakeQueue.filter((item) => !readyIds.has(item.id)) : intakeQueue;
  // Opening another file drops what the user changed in this one: row
  // edits, mappings and the statement fixes they approved.
  const hasUnsavedReviewWork = Boolean(preview) && reviewChangeCount > 0;
  const showImportBlockers = Boolean(preview) || importBlockers.blockers.length > 0;
  const isBatchBarStuck = useImportStickyBar(panelRef, batchBarRef, isBatchInProgress);
  // A password kept for the other locked files is forgotten when the batch
  // ends (nothing left to review and nothing being read) and when the page is
  // left. It was never stored anywhere else.
  useEffect(() => {
    if (!isBatchInProgress && !isParsingStatement) {
      batchPasswordRef.current.clear();
    }
  }, [isBatchInProgress, isParsingStatement]);
  useEffect(() => {
    const keeper = batchPasswordRef.current;
    return () => keeper.clear();
  }, []);
  useImportBlockerKeys({ hasPreview: Boolean(preview), blockers: importBlockers.blockers, cursorRef: blockerCursorRef, onJump: jumpToBlocker });
  // The file a commit opens next, opened from this render so it starts from
  // the reset form rather than the committed file's choices.
  useEffect(() => {
    if (!pendingNextItemId) {
      return;
    }
    setPendingNextItemId(null);
    const item = intakeQueue.find((queued) => queued.id === pendingNextItemId);
    if (item) {
      void handleLoadIntakeItem(item);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per commit; handleLoadIntakeItem is this render's
  }, [pendingNextItemId]);
  // A phone sheet chip's action, once the sheet has closed. The sheet hands
  // focus back to its opener in a timeout of its own (Radix FocusScope),
  // queued before this one, so the action's focus is the one that stays.
  useEffect(() => {
    if (isProgressSheetOpen || !afterProgressSheet) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setAfterProgressSheet(null);
      afterProgressSheet();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [afterProgressSheet, isProgressSheetOpen]);
  // A jump that had to open the row editor first lands once it is shown.
  useEffect(() => {
    if (!pendingJumpTarget || !isEditingStatementRows) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      jumpToImportTarget(pendingJumpTarget, panelRef.current ?? document);
      setPendingJumpTarget(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isEditingStatementRows, pendingJumpTarget]);
  // Change / Choose account: once the file is previewed, its account choice.
  useEffect(() => {
    if (!isAccountJumpPending || !preview) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      setIsAccountJumpPending(false);
      jumpToImportTarget({ kind: "account-mapping" }, panelRef.current ?? document);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isAccountJumpPending, preview]);
  const optionalAiChecks = (
    <>
  {hasStatementReconciliationMismatch ? (
              <section className="import-warning import-warning-attention" aria-live="polite">
                <strong>Plain-language check</strong>
                <p className="lede compact">This is optional guidance. The exact ledger rows and statement controls above remain the source of truth.</p>
                {aiMismatchExplanations.length ? (
                  <div className="stack compact-stack">
                    {aiMismatchExplanations.map((item) => <p key={item.accountName}><strong>{item.accountName}:</strong> {item.message}</p>)}
                  </div>
                ) : (
                  <button type="button" className="subtle-action" onClick={() => void handleExplainMismatch()} disabled={isExplainingMismatch}>
                    {isExplainingMismatch ? "Explaining..." : "Explain what to check"}
                  </button>
                )}
              </section>
            ) : null}

            {previewReconciliationRowCount ? (
              <section className="import-warning import-warning-attention" aria-live="polite">
                <strong>Possible duplicate rows</strong>
                <p className="lede compact">These are already constrained by account, amount, and date. Optional ranking only compares merchant descriptions and never changes a skip or certification decision.</p>
                {aiDuplicateScores.length ? (
                  <p className="lede compact">Top optional description similarity: {aiDuplicateScores[0].similarity}% for a row already shown in the reconciliation review.</p>
                ) : (
                  <button type="button" className="subtle-action" onClick={() => void handleRankDuplicateCandidates()} disabled={isRankingDuplicates}>
                    {isRankingDuplicates ? "Ranking..." : "Rank descriptions"}
                  </button>
                )}
              </section>
            ) : null}
    </>
  );

  return (
    <article ref={panelRef} className={`panel import-panel${isBatchInProgress ? " has-sticky-bar" : ""}`}>
      {isPageDragActive ? (
        <div className="import-page-drop-hint" role="status">{importMessages.pageDropHint}</div>
      ) : null}
      <div className="panel-head">
        <div>
          <h2>{messages.tabs.imports}</h2>
          <span className="panel-context">{importMessages.viewing(viewLabel)}</span>
        </div>
      </div>
      <ImportBatchBar
        barRef={batchBarRef}
        isSticky={isBatchInProgress}
        isStuck={isBatchBarStuck}
        stepper={(
          <ImportStepper
            stage={importStage}
            bringSummary={canCollapseBringFiles
              ? uploadStatus?.message ?? preview?.sourceLabel ?? sourceLabel
              : importMessages.stageBringSummary(intakeQueue.length)}
            isBringAlert={canCollapseBringFiles && uploadStatus?.tone === "error"}
            isBringOpen={isBringFilesOpen}
            canCollapseBring={canCollapseBringFiles}
            onToggleBring={() => setIsBringFilesOpen((current) => !current)}
          />
        )}
        batch={importBatch}
        doneImportId={lastCommitSummary?.importId}
        hasUnsavedReviewWork={hasUnsavedReviewWork}
        blockers={importBlockers}
        showBlockers={showImportBlockers}
        onOpenFile={(item) => void handleLoadIntakeItem(item)}
        onShowCurrentFile={showCurrentFile}
        onShowDoneFile={showDoneFile}
        onJump={jumpToBlocker}
      />
      {lastCommitSummary && isFileOpen ? (
        <ImportDoneCard
          compact
          summary={lastCommitSummary}
          onRollback={async () => {
            await handleRollback(lastCommitSummary.importId);
            setLastCommitSummary(null);
          }}
        />
      ) : null}
      {isVisitCardShown ? (
        <ImportVisitCard
          summary={visitSummary}
          onLookAt={lookAtVisitItem}
          onRecentImports={showRecentImports}
          onDone={finishVisit}
        />
      ) : importStage === "done" ? (
        <ImportDoneCard
          summary={lastCommitSummary}
          nextItem={nextIntakeItem}
          onReviewNext={() => nextIntakeItem && void handleLoadIntakeItem(nextIntakeItem)}
          onRollback={async () => {
            await handleRollback(lastCommitSummary.importId);
            setLastCommitSummary(null);
          }}
          onClose={() => setLastCommitSummary(null)}
        />
      ) : null}
      {isBringFilesShown ? (
        <>
          {/* Stage 1: the drop zone first, then the queue, then the inbox. */}
          <section className="panel-subsection import-workflow">
            <div className="import-header">
              <h3>{importMessages.composerTitle}</h3>
              {importDraftExists ? (
                <button type="button" className="subtle-action" onClick={() => resetImportForm()} disabled={isSubmitting}>
                  {importMessages.startOver}
                </button>
              ) : null}
            </div>
            <ImportSelectFileStage
              currentStage={importWorkflowModel.currentStage}
              sourceLabel={sourceLabel}
              onSourceLabelChange={handleSourceLabelChange}
              defaultAccountName={defaultAccountName}
              onDefaultAccountChange={handleDefaultAccountChange}
              accounts={accounts}
              ownerName={ownerName}
              onOwnerNameChange={handleOwnerNameChange}
              people={people}
              importNote={importNote}
              onImportNoteChange={setImportNote}
              csvText={csvText}
              onCsvTextChange={handleCsvTextChange}
              fileInputRef={fileInputRef}
              onUploadImportFile={handleUploadImportFile}
              onUploadImportFolder={handleUploadImportFolder}
              isDragActive={isDragActive}
              isParsingStatement={isParsingStatement}
              onDragOverImportFile={handleDragOverImportFile}
              onDragLeaveImportFile={handleDragLeaveImportFile}
              onDropImportFile={handleDropImportFile}
              uploadStatus={uploadStatus}
              allowAiStatementFallback={allowAiStatementFallback}
              onAllowAiStatementFallbackChange={setAllowAiStatementFallback}
              rollbackPolicy={safeImportsPage.rollbackPolicy}
              isPasteDefaultsOpen={isPasteDefaultsOpen}
              onTogglePasteDefaults={() => setIsPasteDefaultsOpen((current) => !current)}
              isSlim={isDropZoneSlim}
              intro={importMessages.composerDetail}
              hasWaitingFiles={Boolean(nextIntakeItem)}
              onShowQueue={() => jumpToImportTarget({ kind: "intake-queue" }, panelRef.current ?? document)}
            />
          </section>
          <ImportReadyFilesSection
            items={readySplit.ready}
            checkingCount={readySplit.checkingCount}
            saveState={readySaveState?.status === "stopped" && !intakeQueue.some((item) => item.id === readySaveState.itemId) ? null : readySaveState}
            hasUnsavedReviewWork={hasUnsavedReviewWork}
            onSaveAll={() => void handleSaveReadyFiles()}
            onOpen={(item) => void handleLoadIntakeItem(item)}
            onRemove={(item) => void handleRemoveIntakeItem(item.id)}
            accountResolutions={accountMemory ? queueAccountResolutions : undefined}
            accounts={accounts}
            onChangeAccount={(item) => void handleChangeIntakeAccount(item)}
            notes={readyIds.size && !queueOthers.length ? [
              ...(intakeLeftOut.length ? [importMessages.queueLeftOut(intakeLeftOut)] : []),
              ...(isIntakeFolderCut ? [importMessages.queueFolderCut(FOLDER_FILE_LIMIT)] : [])
            ] : []}
          />
          {readyIds.size && !queueOthers.length ? null : (
          <ImportIntakeQueueSection
            items={queueOthers}
            summary={readyIds.size ? summarizeIntakeQueue(queueOthers) : intakeQueueSummary}
            title={readyIds.size ? importMessages.readyOthersTitle(queueOthers.length) : undefined}
            activeItemId={activeIntakeItemId}
            hasUnsavedReviewWork={hasUnsavedReviewWork}
            onLoadItem={handleLoadIntakeItem}
            onRemoveItem={handleRemoveIntakeItem}
            onClear={readyIds.size ? handleClearFilesToLookAt : handleClearIntakeQueue}
            onChooseFiles={() => fileInputRef.current?.click()}
            folderName={intakeFolderName}
            leftOut={intakeLeftOut}
            folderCutCount={isIntakeFolderCut ? FOLDER_FILE_LIMIT : 0}
            accountResolutions={accountMemory ? queueAccountResolutions : undefined}
            accounts={accounts}
            onChangeAccount={(item) => void handleChangeIntakeAccount(item)}
          />
          )}
          <ImportInboxSection
            inbox={safeImportsPage.importInbox}
            accounts={accounts}
            viewId={viewId}
            intakeQueue={intakeQueue}
            defaultOpen={isInboxOpenByDefault({ queuedCount: intakeQueue.length, isFileInReview: Boolean(preview) || isMappingNeeded })}
            onSelectExpectedFile={handleSelectExpectedFile}
            onRemoveEntry={handleRemoveUnlistedEntry}
          />
        </>
      ) : null}
      {isMappingShown || preview || statementWarnings.length ? (
      <section className="panel-subsection import-workflow">
        {/* Stage 2: map source columns into the app's import schema. */}
        {isMappingShown ? (
          <ImportMappingStage
            mappingSectionRef={mappingSectionRef}
            currentStage={importWorkflowModel.currentStage}
            csvInspection={csvInspection}
            unknownCategoryMode={unknownCategoryMode}
            onUnknownCategoryModeChange={setUnknownCategoryMode}
            missingRequiredFields={importWorkflowModel.missingRequiredFields}
            duplicateMappings={importWorkflowModel.duplicateMappings}
            columnMappings={columnMappings}
            onColumnMappingChange={(header, nextValue) => {
              setColumnMappings((current) => ({ ...current, [header]: nextValue }));
            }}
            isSubmitting={isSubmitting}
            isParsingStatement={isParsingStatement}
            readyForPreview={importWorkflowModel.readyForPreview}
            onPreview={handlePreview}
            previewError={previewError}
          />
        ) : null}

        {/* Stage 3: review the normalized preview and commit only safe rows.
            Nothing shows here until a preview (or its warnings) exists. A
            file dropped on the file in review does not start an intake. */}
        {preview || statementWarnings.length ? (
        <div
          ref={previewSectionRef}
          data-import-target="preview-rows"
          className={`import-stage-card ${importWorkflowModel.currentStage === 3 ? "is-current" : ""}`}
          data-page-drop={preview ? "off" : undefined}
        >
          {preview && !isStatementReview ? (
            <ImportFileCard
              title={currentBatchFile?.label ?? preview.sourceLabel ?? sourceLabel}
              subtitle={showStatementAccountMapping ? undefined : singlePreviewAccountName}
              rowCount={countRowsToImport(previewRows)}
              coverage={preview.startDate && preview.endDate
                ? importMessages.fileCardCovers(formatService.formatDateOnly(preview.startDate), formatService.formatDateOnly(preview.endDate))
                : undefined}
              showAccountState={showStatementAccountMapping}
              // The same count the "Map N accounts" blocker on the import bar says.
              unknownAccountCount={importPreviewModel.hasUnmappedAccounts ? Math.max(1, importPreviewModel.unmappedCommitAccountNames?.length ?? 1) : 0}
              ownerName={getImportRowsOwnerName(previewRows)}
            />
          ) : null}
          {isStatementReview ? null : (
          <div className="import-stage-head">
            <div className="section-head">
              <h3>{importMessages.previewRows}</h3>
              <span className="panel-context">
                {preview ? importMessages.transactionCount(preview.importedRows) : importMessages.previewEmpty}
              </span>
            </div>
            <div className="import-stage-head-actions">
              <span className={`import-stage-label ${importWorkflowModel.currentStage === 3 ? "is-current" : ""}`}>
                {importMessages.steps[2]}
              </span>
              {preview ? (
                <button
                  type="button"
                  className="subtle-action"
                  onClick={() => resetImportForm()}
                >
                  {importMessages.startOver}
                </button>
              ) : null}
            </div>
          </div>
          )}
          {preview && !isStatementReview ? <p className="import-stage-note">{importMessages.previewReady}</p> : null}
          {previewRows.length > 100 ? (
            <p className="import-stage-note">{importMessages.largeImportNotice(previewRows.length)}</p>
          ) : null}
          {statementWarnings.length || repeatedRows.extraRowCount ? (
            <section className="import-warning import-warning-attention" aria-live="polite">
              <strong>{importMessages.fileNotesTitle}</strong>
              {statementWarnings.map((warning) => <p key={warning} className="lede compact">{warning}</p>)}
              {repeatedRows.extraRowCount ? (
                <div data-import-target="repeated-rows">
                  <p className="lede compact">{importMessages.repeatedRowsNote(repeatedRows.extraRowCount)}</p>
                  <p className="lede compact">
                    {listOf([
                      ...repeatedRows.groups.map((group) => importMessages.repeatedRowsGroup(
                        group.description,
                        formatService.formatDateOnly(group.date),
                        formatService.money(group.amountMinor),
                        group.rowIds.length
                      )),
                      ...(repeatedRows.moreGroupCount ? [importMessages.repeatedRowsMore(repeatedRows.moreGroupCount)] : [])
                    ])}
                  </p>
                </div>
              ) : null}
            </section>
          ) : null}
          {hasUnbalancedStatement ? (
            <ImportStatementRecovery
              recovery={statementRecovery}
              isSubmitting={isSubmitting}
              onAddRow={handleAddRecoveryRow}
            />
          ) : null}

          <InferredAmountsContext.Provider value={inferredAmountKeys}>
          <ImportPreviewReview
            onClearPairTickChange={setClearPairTicked}
            preview={preview}
            previewRows={previewRows}
            accounts={accounts}
            accountMappingAccountNames={accountMappingAccountNames}
            knownAccountNames={knownAccountNames}
            detectedPreviewAccountNames={detectedPreviewAccountNames}
            unknownPreviewAccountNames={unknownPreviewAccountNames}
            unknownCategoryMode={unknownCategoryMode}
            showStatementAccountMapping={showStatementAccountMapping}
            isActivityAccountOverride={isActivityAccountOverride}
            accountGuessSource={accountGuessSource}
            visibleOverlapImports={visibleOverlapImports}
            previewReconciliationRowCount={previewReconciliationRowCount}
            certifiedConflictRows={certifiedConflictRows}
            reconciledExistingRowCount={reconciledExistingRowCount}
            statementImportSourceType={statementImportMeta.sourceType}
            skippedPreviewRowCount={skippedPreviewRowCount}
            needsReviewPreviewRowCount={needsReviewPreviewRowCount}
            statementReconciliations={statementReconciliations}
            hasStatementReconciliationMismatch={hasStatementReconciliationMismatch}
            statementCheckpoints={statementCheckpoints}
            viewId={viewId}
            hasDuplicateCheckpointAccounts={hasDuplicateCheckpointAccounts}
            duplicateCheckpointAccounts={duplicateCheckpointAccounts}
            isSubmitting={isSubmitting}
            canJumpToSkippedRows={skippedPreviewRowCount > 0}
            onRemapPreviewAccount={trackReviewChange(remapPreviewAccount)}
            onCreateStatementAccount={openCreateStatementAccountDialog}
            onDismissOverlap={(importId) => setDismissedOverlapIds((current) => [...new Set([...current, importId])])}
            onUpdatePreviewRowCommitStatus={trackReviewChange(updatePreviewRowCommitStatus)}
            onJumpToSkippedRows={() => setJumpToSkippedRowsRequestKey((current) => current + 1)}
            onRefreshStatementReconciliation={handleRefreshStatementReconciliation}
            onDeleteDiagnosticLedgerRow={handleDeleteDiagnosticLedgerRow}
            onDeleteDiagnosticLedgerRows={handleDeleteDiagnosticLedgerRows}
            onSetDiagnosticLedgerPostDate={handleSetDiagnosticLedgerPostDate}
            onUpdateStatementCheckpoint={trackReviewChange(updateStatementCheckpoint)}
            dismissedStatementFindingIds={dismissedStatementFindingIds}
            onApplyStatementFixes={trackReviewChange(applyStatementFixes)}
            onUndoStatementFixes={trackReviewChange(undoStatementFixes)}
            onDismissStatementFindings={trackReviewChange(dismissStatementFindings)}
            needsStatementAccountMapping={needsStatementAccountMapping}
            statementImportMeta={statementImportMeta}
            isEditingRows={isEditingStatementRows}
            onToggleEditRows={() => setIsEditingStatementRows((current) => !current)}
            moreChecks={isStatementReview ? optionalAiChecks : null}
            isAutomaticStatementFixes={isAutomaticStatementFixes}
            autoAppliedStatementFixCount={autoAppliedStatementFixCount}
            onAutomaticStatementFixesChange={changeAutomaticStatementFixes}
            keepsNoLongerListedEntries={keepsNoLongerListedEntries}
            onKeepsNoLongerListedEntriesChange={trackReviewChange(setKeepsNoLongerListedEntries)}
            onLinkUnlistedEstimate={trackReviewChange(linkUnlistedEstimate)}
            confirmedWrongCardIds={wrongCardChoices.confirmed}
            keptWrongCardIds={wrongCardChoices.kept}
            onConfirmWrongCard={trackReviewChange(confirmWrongCardRemoval)}
            onKeepWrongCard={trackReviewChange(keepWrongCardEntries)}
            onUndoWrongCard={trackReviewChange(undoWrongCardRemoval)}
            chargedAgainChoices={chargedAgainChoices}
            onChooseChargedAgain={trackReviewChange(chooseChargedAgain)}
          />

          {isStatementReview ? null : optionalAiChecks}

          {preview && (!isStatementReview || isEditingStatementRows) ? (
            <ImportPreviewRowsTable
              previewRows={previewRows}
              accounts={accounts}
              categories={categories}
              people={people}
              knownAccountNames={knownAccountNames}
              statementImportSourceType={statementImportMeta.sourceType}
              hasAlreadyCoveredCheckpointRefresh={hasAlreadyCoveredCheckpointRefresh}
              hasEmptyStatementCheckpointOnly={hasEmptyStatementCheckpointOnly}
              ledgerMatchedStatement={ledgerMatchedStatement}
              jumpToSkippedRowsRequestKey={jumpToSkippedRowsRequestKey}
              onUpdatePreviewRow={trackReviewChange(updatePreviewRow)}
              onUpdatePreviewRowAccount={trackReviewChange(updatePreviewRowAccount)}
              onUpdatePreviewRowCommitStatus={trackReviewChange(updatePreviewRowCommitStatus)}
              onPromotePreviewRowReconciliationTarget={trackReviewChange(promotePreviewRowReconciliationTarget)}
              getPreviewAccountOwnerPatch={getPreviewAccountOwnerPatch}
              isPhoneLayout={isPhoneLayout}
            />
          ) : null}
          </InferredAmountsContext.Provider>
          {preview ? (
            <ImportCommitBar
              previewRows={previewRows}
              statementCheckpointCount={statementCheckpoints.length - investmentValueCount}
              investmentValueCount={investmentValueCount}
              ledgerMatchedStatement={ledgerMatchedStatement}
              reconciledExistingRowCount={reconciledExistingRowCount}
              removedEntryCount={(statementImportMeta.sourceType === "pdf"
                ? statementReconciliations.reduce((total, reconciliation) => total + countRemovedByStatement(reconciliation), 0)
                : importPreviewModel.noLongerListedEntriesToRemove.length + importPreviewModel.wrongCardDuplicatesToRemove.length)
                + selectChargedAgainReplacements(preview, chargedAgainChoices).length}
              reopenedEstimateCount={importPreviewModel.reopenedEstimates.length}
              statementImportSourceType={statementImportMeta.sourceType}
              isCommitDisabled={isCommitDisabled}
              isSubmitting={isSubmitting}
              commitLabel={describeCommitLabel({ commitKind, commitLabel, nextItem: nextIntakeItem })}
              commitWarning={commitWarning}
              remainingCount={importBlockers.remainingCount}
              onJumpToNext={importBlockers.blockers.length ? () => jumpToBlocker(importBlockers.blockers[0]) : undefined}
              onShowRemaining={isPhoneLayout ? () => setIsProgressSheetOpen(true) : undefined}
              skip={nextIntakeItem ? {
                question: hasUnsavedReviewWork ? importMessages.batchSwitchWarning(nextIntakeItem.fileName) : null,
                onSkip: handleSkipForNow
              } : undefined}
              onCommit={handleCommit}
              onStartOver={() => resetImportForm()}
              isStatementSavedBefore={commitKind === "saved_again"}
            />
          ) : (
            <EmptyState>{importMessages.previewEmpty}</EmptyState>
          )}
        </div>
        ) : null}
      </section>
      ) : null}

      {afterImportCheck && !isVisitCardShown ? (
        <section className="import-post-cleanup-card" data-import-target="after-import-check">
          <div>
            <h3>{importMessages.afterImportCheckTitle(afterImportCheck.totalCount)}</h3>
            {afterImportCheck.doubleCount ? <p>{importMessages.afterImportDoubles(afterImportCheck.doubleCount)}</p> : null}
            {afterImportCheck.transferCount ? (
              <p>{importMessages.afterImportTransfers(afterImportCheck.transferCount, afterImportCheck.clearPairCount)}</p>
            ) : null}
          </div>
          <div className="import-post-cleanup-actions">
            <button
              type="button"
              className="dialog-primary"
              onClick={() => navigate({ pathname: "/check", search: viewId && viewId !== "household" ? `?view=${encodeURIComponent(viewId)}` : "" })}
            >
              {importMessages.afterImportCheckOpen}
            </button>
            <button type="button" className="subtle-action" onClick={() => setAfterImportCheck(null)}>
              {importMessages.afterImportCheckLater}
            </button>
          </div>
        </section>
      ) : null}

      {showSplitCleanupNotice ? (
        <section className="import-post-cleanup-card">
          <div>
            <h3>{importMessages.splitCleanupTitle(pendingSplitMatchCount)}</h3>
            <p>{importMessages.splitCleanupDetail}</p>
          </div>
          <div className="import-post-cleanup-actions">
            <button type="button" className="dialog-primary" onClick={openSplitMatchReview}>
              {importMessages.reviewSplitMatchesNow}
            </button>
            <button type="button" className="subtle-action" onClick={() => dispatchSplitCleanup({ type: "later" })}>
              {importMessages.reviewSplitMatchesLater}
            </button>
          </div>
        </section>
      ) : null}

      <ImportRecentHistorySection
        recentImports={filteredRecentImports}
        recentImportAccountFilter={recentImportAccountFilter}
        recentImportAccountOptions={recentImportAccountOptions}
        recentImportGroups={recentImportModel.groups}
        recentImportsOpen={recentImportsOpen}
        recentImportStatus={recentImportStatus}
        hasOptimisticRecentImport={Boolean(optimisticRecentImport)}
        recentImportPage={recentImportPage}
        recentImportPageCount={recentImportModel.pageCount}
        recentImportStart={recentImportModel.start}
        recentImportEnd={recentImportModel.end}
        onToggleOpen={() => setRecentImportsOpen((current) => !current)}
        onAccountFilterChange={setRecentImportAccountFilter}
        onPreviousPage={() => setRecentImportPage((current) => Math.max(1, current - 1))}
        onNextPage={() => setRecentImportPage((current) => Math.min(recentImportModel.pageCount, current + 1))}
        onRollback={handleRollback}
        onSeeHabitFillIns={handleSeeHabitFillIns}
        onUndoHabitFillIns={handleUndoHabitFillIns}
        isRefreshing={isRecentImportsRefreshing}
      />
      {isProgressSheetOpen && preview && isPhoneLayout ? (
        <ImportProgressSheet
          batch={importBatch}
          doneImportId={lastCommitSummary?.importId}
          hasUnsavedReviewWork={hasUnsavedReviewWork}
          blockers={importBlockers}
          onClose={() => setIsProgressSheetOpen(false)}
          onOpenFile={afterClosingProgressSheet((item) => void handleLoadIntakeItem(item))}
          onShowCurrentFile={afterClosingProgressSheet(showCurrentFile)}
          onShowDoneFile={afterClosingProgressSheet(showDoneFile)}
          onJump={afterClosingProgressSheet(jumpToBlocker)}
        />
      ) : null}
      {lockedPrompt ? (
        <LockedStatementDialog
          key={lockedPrompt.fileId}
          request={lockedPrompt.request}
          isChecking={lockedPrompt.isChecking}
          onAnswer={answerLockedPrompt}
        />
      ) : null}
      <AccountDialog
        dialog={accountDialog}
        error={accountDialogError}
        people={people}
        isSubmitting={isSubmitting}
        onChange={setAccountDialog}
        onClose={() => {
          setAccountDialog(null);
          setAccountDialogError("");
          setPendingStatementAccountName("");
        }}
        onSave={handleSaveStatementAccount}
      />
    </article>
  );
}

function buildOptimisticRecentImportBatch({
  commitResult,
  committedSourceLabel,
  importNote,
  rowsToCommit,
  statementCheckpoints,
  statementImportMeta,
  previewRows,
  accounts
}) {
  // Same "Account - Owner" label the server gives the saved batch, so the
  // Recent imports account filter keeps this row until the server one lands.
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const labelFor = (item) => {
    const account = item.accountId ? accountsById.get(item.accountId) : null;
    return account ? formatAccountSelectLabel(account) : item.accountName;
  };
  const accountNames = Array.from(new Set([
    ...previewRows.map(labelFor).filter(Boolean),
    ...statementCheckpoints.map(labelFor).filter(Boolean)
  ])).sort();
  // A statement with no rows is dated by its saved value, as the server
  // dates it once saved.
  const rowDates = rowsToCommit
    .map((row) => row.date)
    .filter((date) => typeof date === "string" && date.length >= 10)
    .sort();
  const valueDates = statementCheckpoints
    .map((checkpoint) => checkpoint.investmentValue?.asOfDate)
    .filter(Boolean)
    .sort();
  const dateValues = rowDates.length ? rowDates : valueDates;
  const investmentValueCount = statementCheckpoints.filter((checkpoint) => checkpoint.investmentValue).length;
  const startDate = dateValues[0] ?? undefined;
  const endDate = dateValues[dateValues.length - 1] ?? undefined;

  return {
    id: commitResult.importId,
    sourceLabel: committedSourceLabel,
    sourceType: statementImportMeta.sourceType,
    parserKey: statementImportMeta.parserKey,
    importedAt: new Date().toISOString(),
    status: "completed",
    transactionCount: commitResult.importedRows ?? rowsToCommit.length,
    startDate,
    endDate,
    accountNames,
    ...(investmentValueCount ? { investmentValueCount } : {}),
    overlapImportCount: 0,
    overlapImports: [],
    // An investment statement's value is not a certificate.
    statementCertificateCount: statementCheckpoints.filter((checkpoint) => !checkpoint.investmentValue).length,
    statementCertificateStatus: statementCheckpoints.some((checkpoint) => !checkpoint.investmentValue) ? "certified" : undefined,
    rollbackProtected: false,
    note: importNote?.trim() || undefined
  };
}

function inferOpeningBalanceInputMinor({ checkpoint, kind, previewRows }) {
  // An investment statement's value is what the account is worth, not money
  // the ledger started with: the account starts from nothing.
  if (!checkpoint || kind === "investment") {
    return 0;
  }

  if (checkpoint.previousBalanceMinor != null) {
    return Number(checkpoint.previousBalanceMinor);
  }

  const internalStatementBalanceMinor = kind === "credit_card"
    ? -checkpoint.statementBalanceMinor
    : checkpoint.statementBalanceMinor;
  const statementNetMinor = previewRows.reduce((sum, row) => sum + getPreviewRowSignedMinor(row), 0);
  const internalOpeningBalanceMinor = internalStatementBalanceMinor - statementNetMinor;
  return kind === "credit_card" ? -internalOpeningBalanceMinor : internalOpeningBalanceMinor;
}

function getPreviewRowSignedMinor(row) {
  return row.entryType === "income" || (row.entryType === "transfer" && row.transferDirection === "in")
    ? Number(row.amountMinor)
    : -Number(row.amountMinor);
}

function withDetectedStatementAccounts(checkpoints) {
  return checkpoints.map((checkpoint) => ({
    ...checkpoint,
    detectedAccountName: checkpoint.detectedAccountName ?? checkpoint.accountName
  }));
}

function getCheckpointDetectedAccountName(checkpoint) {
  return checkpoint.detectedAccountName ?? checkpoint.accountName;
}

function getPreviewRowStatementAccountName(row) {
  return row.statementAccountName ?? row.rawRow?.statementAccountName ?? row.rawRow?.statementAccount ?? row.rawRow?.account ?? row.accountName;
}

function getPreviewCommitStatusReason(commitStatus, matchKind) {
  if (commitStatus === "skipped" && matchKind === "exact") {
    return "An exact reconciliation match already exists in the ledger.";
  }

  if (commitStatus === "skipped" && matchKind === "probable") {
    return "A probable reconciliation match already exists in the ledger.";
  }

  if (commitStatus === "skipped") {
    return "Skipped by user before commit.";
  }

  if (commitStatus === "needs_review") {
    return "A possible reconciliation match needs a user decision before commit.";
  }

  return undefined;
}

function buildStatementPreviewSnapshot(previewRows, statementCheckpoints) {
  return JSON.stringify({
    checkpoints: statementCheckpoints.map((checkpoint) => ([
      checkpoint.accountId ?? "",
      checkpoint.accountName ?? "",
      checkpoint.detectedAccountName ?? "",
      checkpoint.checkpointMonth ?? "",
      checkpoint.statementStartDate ?? "",
      checkpoint.statementEndDate ?? "",
      Number(checkpoint.statementBalanceMinor ?? 0),
      Number(checkpoint.previousBalanceMinor ?? 0)
    ])),
    rows: previewRows.map((row) => ([
      row.rowId,
      row.commitStatus,
      row.reconciliationTargetTransactionId ?? "",
      row.accountId ?? "",
      row.accountName ?? "",
      row.statementAccountName ?? "",
      row.date,
      row.description,
      Number(row.amountMinor ?? 0)
    ]))
  });
}

function applyStatementAccountMatches(statementCheckpoints, matches) {
  if (!matches?.length) {
    return statementCheckpoints;
  }
  let changed = false;
  const next = statementCheckpoints.map((checkpoint) => {
    const detectedAccountName = checkpoint.detectedAccountName ?? checkpoint.accountName;
    const match = !checkpoint.accountId && matches.find((item) => item.detectedAccountName === detectedAccountName);
    if (!match) {
      return checkpoint;
    }
    changed = true;
    return { ...checkpoint, detectedAccountName, accountId: match.accountId, accountName: match.accountName };
  });
  return changed ? next : statementCheckpoints;
}

// The account a figure opened Imports for, or null when none was named.
function readLinkedImportAccount() {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.has("import_account") ? params.get("import_account") ?? "" : null;
  } catch {
    return null;
  }
}
