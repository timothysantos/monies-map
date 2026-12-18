// First, so these rules load before the stylesheets the modules below import.
import "./settings-route.css";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, LogOut } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";

import { messages } from "./copy/en-SG";
import { settingsMessages } from "./copy/en-SG-settings";
import { moniesClient } from "./monies-client-service";
import {
  archiveAccount,
  applyStatementCorrections,
  compareAccountCheckpointStatement,
  deleteAccountCheckpoint,
  fetchCheckpointExport,
  saveAccount,
  restoreAccountCheckpoint,
  saveAccountCheckpoint,
  undoStatementCorrections
} from "./accounts-api";
import {
  createReconciliationException,
  deleteCategoryMatchRule,
  deleteSettingsCategory,
  dismissAllUnresolvedTransfers,
  dismissUnresolvedTransfer,
  ignoreCategoryMatchRuleIssue,
  applyCategoryMatchRuleToPastEntries,
  ignoreCategoryMatchRuleSuggestion,
  retainLatestErrorDiagnostics,
  requestAiCategoryRuleSuggestions,
  resolveReconciliationException,
  runDemoAction,
  saveCategoryMatchRule,
  savePaymentWay,
  revokeShortcutConnection,
  saveShortcutSettings,
  saveSettingsCategory,
  updateSettingsPerson
} from "./settings-api";
import { AccountDialog } from "./account-dialog";
import { ConfirmLead, SheetDialog } from "./sheet-dialog";
import { useClaudeCreditStatus } from "./claude-credit-status";
import { SettingsAccountsSection } from "./settings-accounts-section";
import { SettingsColoursSection } from "./settings-colours-section";
import { SettingsAskRemembersSection } from "./settings-ask-remembers-section";
import { SettingsFileIntakeSection } from "./settings-file-intake-section";
import { SettingsAssistantKeysSection } from "./settings-assistant-keys-section";
import { SettingsCardRewardsSection } from "./settings-card-rewards-section";
import { SettingsLeadViewSection } from "./settings-lead-view-section";
import { SettingsNewLookSection } from "./settings-new-look-section";
import { SettingsCategoryDialog, SettingsCategoryMatchRuleDialog, SettingsPersonDialog } from "./settings-dialogs";
import { SettingsReconciliationDialog } from "./settings-reconciliation-dialog";
import { buildCheckpointTermsDraft, readCheckpointTermsDraft, showsCheckpointTerms } from "./checkpoint-terms-model";
import { EntryTransferTools } from "./entry-editor";
import {
  SettingsActivitySection,
  SettingsAskAiSection,
  SettingsCategoriesSection,
  SettingsCategoryMatchRulesSection,
  SettingsDemoSection,
  SettingsErrorDiagnosticsSection,
  SettingsPaymentWaysSection,
  SettingsPeopleSection,
  SettingsShortcutApiSection,
  SettingsTransfersSection,
  SettingsTrustSection
} from "./settings-sections";
import { GuardedSettingsSection, SettingsGroup } from "./settings-section";
import { SettingsPlaces } from "./settings-places";
import { DeleteRowButton } from "./delete-row-button";
import { FALLBACK_THEME } from "./ui-options";
import { buildSettingsRefreshPlan } from "./settings-refresh-plan";
import { buildSettingsSummaries } from "./settings-summary-model";
import {
  buildCheckpointHistoryYears,
  buildCreateAccountDialog,
  buildCreateCategoryDialog,
  buildCreateCategoryRuleDialog,
  buildEditAccountDialog,
  buildEditCategoryDialog,
  buildEditCategoryRuleDialog,
  buildPersonDialog,
  buildReconciliationDialog,
  buildPaymentWaysDraft,
  buildSafeSettingsPage,
  buildShortcutSettingsDraft,
  buildStatementComparePanel,
  buildSuggestionCategoryRuleDialog,
  filterCheckpointHistoryByYear,
  getVisibleSettingsAccounts,
  getVisibleSettingsCategories,
  groupSettingsAuditEventsByDate,
  nextSettingsSectionsOpen,
  reorderShortcutAccountPriorityIds
} from "./settings-workflow";
import { useIsMobileLayout } from "./use-viewport";
import { inspectCsv } from "../lib/csv";
import { getCurrentMonthKey } from "../lib/month";
import { parseStatementText } from "../lib/statement-import";
import { useRouteWorkReport } from "./use-route-work-status";
import { isRetiredSubscriptionCategory } from "../domain/retired-subscription-categories";
import { useNewLookSettingsStyles } from "./new-look-switch";

// Moving the two old subscription categories: its own chunk, loaded only for
// a household that still has either (retired-categories-panel.jsx).
const RetiredCategoriesPanel = lazy(() => import("./retired-categories-panel"));

const { format: formatService, imports: importService } = moniesClient;

function createShortcutApiKey() {
  const bytes = new Uint8Array(24);
  window.crypto.getRandomValues(bytes);
  return `mm_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function copyShortcutConnection(value) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall through for browsers that expose Clipboard API but deny access.
    }
  }

  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) {
    throw new Error(settingsMessages.shortcutCopyFailed);
  }
}

export function SettingsPanel({
  settingsPage,
  accounts,
  categories,
  people,
  viewId,
  viewLabel,
  appEnvironment,
  viewerIdentity,
  loginIdentityError,
  isUnregisteringLogin,
  onUnregisterLogin,
  onLogout,
  onRefresh,
  fetchRequiredQuery,
  runBackgroundRefresh = undefined,
  routeUsable = false
}) {
  const queryClient = useQueryClient();
  const newLook = useNewLookSettingsStyles();
  // The new look on a wide screen shows an open section in the column
  // beside the rows, so one is open at a time there.
  const isMobileLayout = useIsMobileLayout();
  const singleSectionRef = useRef(false);
  singleSectionRef.current = newLook && !isMobileLayout;
  // The Claude credit status for the Ask and AI section: read once Settings
  // is first usable (claude-credit-status.js), never while it loads.
  const [creditStatusEnabled, setCreditStatusEnabled] = useState(routeUsable);
  if (routeUsable && !creditStatusEnabled) {
    setCreditStatusEnabled(true);
  }
  const claudeCredit = useClaudeCreditStatus({ queryClient, enabled: creditStatusEnabled, fetchRequiredQuery });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [emptyStateText, setEmptyStateText] = useState("");
  const [emptyStateDialogOpen, setEmptyStateDialogOpen] = useState(false);
  const [reloadText, setReloadText] = useState("");
  const [reloadDialogOpen, setReloadDialogOpen] = useState(false);
  const [demoActionError, setDemoActionError] = useState("");
  const [settingsActionError, setSettingsActionError] = useState("");
  const [dismissTransfersConfirmOpen, setDismissTransfersConfirmOpen] = useState(false);
  const [demoStateOpen, setDemoStateOpen] = useState(false);
  const [settingsSectionsOpen, setSettingsSectionsOpen] = useState({
    people: false,
    accounts: false,
    shortcutApi: false,
    fileIntake: false,
    assistantKeys: false,
    askAi: false,
    askRemembers: false,
    cardRewards: false,
    paymentWays: false,
    categories: false,
    categoryRules: false,
    colours: false,
    leadView: false,
    newLook: false,
    trust: false,
    transfers: false,
    errorDiagnostics: false,
    activity: false
  });
  const [personDialog, setPersonDialog] = useState(null);
  const [accountDialog, setAccountDialog] = useState(null);
  const [accountDialogError, setAccountDialogError] = useState("");
  const [categoryDialog, setCategoryDialog] = useState(null);
  const [categoryRuleDialog, setCategoryRuleDialog] = useState(null);
  const [reconciliationDialog, setReconciliationDialog] = useState(null);
  const [reconciliationError, setReconciliationError] = useState("");
  // The last checkpoint save, for its Undo line in Accounts.
  const [checkpointUndo, setCheckpointUndo] = useState(null);
  const [checkpointHistoryYear, setCheckpointHistoryYear] = useState("");
  const [statementComparePanel, setStatementComparePanel] = useState(null);
  const [statementCompareResult, setStatementCompareResult] = useState(null);
  const [statementCompareStatus, setStatementCompareStatus] = useState(null);
  // The last corrections applied from the comparison, for their undo.
  const [statementCorrection, setStatementCorrection] = useState(null);
  const [dismissedCorrectionFindingIds, setDismissedCorrectionFindingIds] = useState([]);
  const statementCompareRequestRef = useRef(null);
  const [aiCategoryRuleStatus, setAiCategoryRuleStatus] = useState("");
  const [transferDialogEntryId, setTransferDialogEntryId] = useState(null);
  const [transferDialogEntry, setTransferDialogEntry] = useState(null);
  const [transferCandidates, setTransferCandidates] = useState([]);
  const [transferCandidatesError, setTransferCandidatesError] = useState("");
  const [refreshingTransferCandidatesEntryId, setRefreshingTransferCandidatesEntryId] = useState(null);
  const [rankingTransferCandidatesEntryId, setRankingTransferCandidatesEntryId] = useState(null);
  const [transferAiScores, setTransferAiScores] = useState({});
  const [linkingTransferEntryId, setLinkingTransferEntryId] = useState(null);
  const [settlingTransferEntryId, setSettlingTransferEntryId] = useState(null);
  const [transferSettlementDrafts, setTransferSettlementDrafts] = useState({});
  const [isRefreshingTransfers, setIsRefreshingTransfers] = useState(false);
  const shouldRefreshTransfersOnFocusRef = useRef(false);
  const [searchParams] = useSearchParams();
  // Settings shows demo and reconciliation sections that expect a shaped page
  // slice, so keep the fallback DTO builder in the settings workflow module.
  const safeSettingsPage = useMemo(() => buildSafeSettingsPage(settingsPage), [settingsPage]);
  const visibleAccounts = useMemo(() => getVisibleSettingsAccounts(accounts, viewId), [accounts, viewId]);
  const visibleCategories = useMemo(() => getVisibleSettingsCategories(categories), [categories]);
  const categoryOptions = useMemo(() => categories.map((category) => category.name), [categories]);
  // Shown while either old subscription category is left, and kept for the
  // rest of the visit once shown, so its "Moved" line stays after the move.
  const hasRetiredCategories = categories.some((category) => isRetiredSubscriptionCategory(category.name));
  const retiredPanelShown = useRef(false);
  if (hasRetiredCategories) retiredPanelShown.current = true;
  const recentActivityGroups = useMemo(
    () => groupSettingsAuditEventsByDate(safeSettingsPage.recentAuditEvents),
    [safeSettingsPage.recentAuditEvents]
  );
  const checkpointHistoryYears = useMemo(
    () => buildCheckpointHistoryYears(reconciliationDialog?.history ?? []),
    [reconciliationDialog?.history]
  );
  const visibleCheckpointHistory = useMemo(
    () => filterCheckpointHistoryByYear(reconciliationDialog?.history ?? [], checkpointHistoryYear),
    [checkpointHistoryYear, reconciliationDialog?.history]
  );
  const canUseDemoControls = appEnvironment === "demo" || appEnvironment === "local";
  // Whose phone the Apple Pay section is about; "" is the first person's.
  const [shortcutPersonId, setShortcutPersonId] = useState("");
  // The first person's entry names the person; their settings are the flat
  // fields. Memoized: the draft effect below depends on the selected object.
  const shortcutConnections = useMemo(() => {
    const { endpointPath: _endpointPath, connections = [], ...flat } = safeSettingsPage.shortcutSettings;
    return connections.map((connection, index) => (index === 0 ? { ...flat, ...connection } : connection));
  }, [safeSettingsPage.shortcutSettings]);
  const selectedShortcutConnection = shortcutConnections.find((connection) => connection.personId === shortcutPersonId)
    ?? shortcutConnections[0]
    ?? safeSettingsPage.shortcutSettings;
  const [shortcutSettingsDraft, setShortcutSettingsDraft] = useState(() => buildShortcutSettingsDraft(selectedShortcutConnection, accounts));
  const [shortcutSettingsError, setShortcutSettingsError] = useState("");
  const [shortcutSettingsStatus, setShortcutSettingsStatus] = useState("");
  const [paymentWaysDraft, setPaymentWaysDraft] = useState(() => buildPaymentWaysDraft(safeSettingsPage.paymentWays, people));
  const [paymentWaysError, setPaymentWaysError] = useState("");
  const [paymentWaysStatus, setPaymentWaysStatus] = useState("");
  useRouteWorkReport({
    busy: isSubmitting
      || emptyStateDialogOpen
      || reloadDialogOpen
      || dismissTransfersConfirmOpen
      || Boolean(personDialog)
      || Boolean(accountDialog)
      || Boolean(categoryDialog)
      || Boolean(categoryRuleDialog)
      || Boolean(reconciliationDialog)
      || statementCompareStatus?.tone === "active"
      || Boolean(transferDialogEntryId)
      || Boolean(refreshingTransferCandidatesEntryId)
      || Boolean(rankingTransferCandidatesEntryId)
      || Boolean(linkingTransferEntryId)
      || Boolean(settlingTransferEntryId)
      || isRefreshingTransfers
  });

  useEffect(() => {
    setShortcutSettingsDraft(buildShortcutSettingsDraft(selectedShortcutConnection, accounts));
  }, [selectedShortcutConnection, accounts]);

  useEffect(() => {
    setPaymentWaysDraft(buildPaymentWaysDraft(safeSettingsPage.paymentWays, people));
  }, [safeSettingsPage.paymentWays, people]);

  useEffect(() => {
    const targetSection = searchParams.get("settings_section");
    if (targetSection !== "categoryRules" && targetSection !== "errorDiagnostics" && targetSection !== "paymentWays") {
      return;
    }

    const sectionKey = targetSection === "errorDiagnostics" ? "errorDiagnostics" : targetSection === "paymentWays" ? "paymentWays" : "categoryRules";
    const elementId = targetSection === "errorDiagnostics" ? "settings-error-diagnostics" : targetSection === "paymentWays" ? "settings-payment-ways" : "settings-category-rules";
    setSettingsSectionsOpen((current) => nextSettingsSectionsOpen(current, sectionKey, { open: true, single: singleSectionRef.current }));
    window.requestAnimationFrame(() => {
      document.getElementById(elementId)?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  }, [searchParams]);

  useEffect(() => {
    if (!reconciliationDialog) {
      setCheckpointHistoryYear("");
      return;
    }

    if (checkpointHistoryYears.length && !checkpointHistoryYears.includes(checkpointHistoryYear)) {
      setCheckpointHistoryYear(checkpointHistoryYears[0]);
    }
  }, [checkpointHistoryYear, checkpointHistoryYears, reconciliationDialog]);

  useEffect(() => {
    function refreshTransfersAfterExternalReview() {
      if (!shouldRefreshTransfersOnFocusRef.current || document.visibilityState === "hidden") {
        return;
      }

      shouldRefreshTransfersOnFocusRef.current = false;
      void handleRefreshUnresolvedTransfers({ silent: true });
    }

    window.addEventListener("focus", refreshTransfersAfterExternalReview);
    document.addEventListener("visibilitychange", refreshTransfersAfterExternalReview);
    return () => {
      window.removeEventListener("focus", refreshTransfersAfterExternalReview);
      document.removeEventListener("visibilitychange", refreshTransfersAfterExternalReview);
    };
  }, [onRefresh]);

  async function handleReseed() {
    setIsSubmitting(true);
    setDemoActionError("");
    setSettingsActionError("");
    try {
      await runDemoAction("/api/demo/reseed", "Demo reseed failed.");
      await onRefresh({
        ...buildSettingsRefreshPlan("demo_reseed"),
        broadcast: true
      });
    } catch (error) {
      setDemoActionError(error instanceof Error ? error.message : "Demo reseed failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRefresh() {
    setIsSubmitting(true);
    setDemoActionError("");
    setSettingsActionError("");
    try {
      await onRefresh();
      setReloadText("");
      setReloadDialogOpen(false);
    } catch (error) {
      setDemoActionError(error instanceof Error ? error.message : "Reload failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleEmptyState() {
    setIsSubmitting(true);
    setDemoActionError("");
    setSettingsActionError("");
    try {
      await runDemoAction("/api/demo/empty", "Empty-state reset failed.");
      const refreshedAppShell = await onRefresh({
        ...buildSettingsRefreshPlan("demo_empty_state"),
        broadcast: true
      });
      if (refreshedAppShell?.accounts?.length) {
        throw new Error(settingsMessages.emptyStateStillHasAccounts);
      }
      setEmptyStateText("");
      setEmptyStateDialogOpen(false);
    } catch (error) {
      setDemoActionError(error instanceof Error ? error.message : "Empty-state reset failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  function openCreateAccountDialog() {
    setAccountDialogError("");
    setAccountDialog(buildCreateAccountDialog());
  }

  function openEditAccountDialog(account) {
    setAccountDialogError("");
    setAccountDialog(buildEditAccountDialog(account, formatService.formatMinorInput));
  }

  function openReconciliationDialog(account) {
    setReconciliationError("");
    setReconciliationDialog(
      buildReconciliationDialog(account, formatService.formatCheckpointStatementInputMinor)
    );
  }

  function openStatementComparePanel(account, checkpoint) {
    const nextPanel = buildStatementComparePanel(account, checkpoint);
    if (!nextPanel) {
      return;
    }

    setSettingsSectionsOpen((current) => nextSettingsSectionsOpen(current, "accounts", { open: true, single: singleSectionRef.current }));
    setStatementComparePanel(nextPanel);
    setStatementCompareResult(null);
    setStatementCompareStatus(null);
    setStatementCorrection(null);
    setDismissedCorrectionFindingIds([]);
    statementCompareRequestRef.current = null;
    setReconciliationDialog(null);
  }

  function openStatementComparePanelFromDialog(item) {
    if (!reconciliationDialog?.accountId) {
      return;
    }

    openStatementComparePanel(
      {
        id: reconciliationDialog.accountId,
        name: reconciliationDialog.accountName
      },
      item
    );
  }

  function openCreateCategoryDialog() {
    setCategoryDialog(buildCreateCategoryDialog(FALLBACK_THEME));
  }

  function openEditCategoryDialog(category) {
    setCategoryDialog(buildEditCategoryDialog(category));
  }

  function openCreateCategoryRuleDialog() {
    setCategoryRuleDialog(buildCreateCategoryRuleDialog(categories));
  }

  function openEditCategoryRuleDialog(rule) {
    setCategoryRuleDialog(buildEditCategoryRuleDialog(rule));
  }

  function openCategoryRuleSuggestionDialog(suggestion) {
    setCategoryRuleDialog(
      buildSuggestionCategoryRuleDialog(
        suggestion,
        settingsMessages.categoryRuleSuggestionNote
      )
    );
  }

  function openEditPersonDialog(person) {
    setPersonDialog(buildPersonDialog(person));
  }

  async function handleSaveAccount() {
    if (!accountDialog) {
      return;
    }

    setIsSubmitting(true);
    setAccountDialogError("");
    setSettingsActionError("");
    try {
      await saveAccount({
        mode: accountDialog.mode,
        accountId: accountDialog.accountId,
        name: accountDialog.name,
        institution: accountDialog.institution,
        kind: accountDialog.kind,
        currency: accountDialog.currency,
        openingBalanceMinor: formatService.parseDraftMoneyInput(accountDialog.openingBalance ?? "0"),
        ownerPersonId: accountDialog.ownerPersonId,
        isJoint: accountDialog.isJoint
      });
      setAccountDialog(null);
      await onRefresh(buildSettingsRefreshPlan("account_saved"));
    } catch (error) {
      setAccountDialogError(error instanceof Error ? error.message : "Account save failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleArchiveAccount(accountId) {
    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await archiveAccount(accountId);
      await onRefresh(buildSettingsRefreshPlan("account_archived"));
    } finally {
      setIsSubmitting(false);
    }
  }

  // After a checkpoint save or its Undo: Settings and Summary (card bill,
  // Money insights) read again in the background, and the kept reminders
  // are dropped so Ask reads them again with the new minimum and due date.
  function refreshAfterCheckpointChange(kind) {
    queryClient.removeQueries({ queryKey: ["reminders"] });
    const task = () => onRefresh(buildSettingsRefreshPlan(kind));
    if (runBackgroundRefresh) {
      return runBackgroundRefresh(task);
    }
    return task();
  }

  async function handleSaveReconciliation() {
    if (!reconciliationDialog?.accountId || !reconciliationDialog.checkpointMonth.trim()) {
      return;
    }

    const dialog = reconciliationDialog;
    setIsSubmitting(true);
    setSettingsActionError("");
    setReconciliationError("");
    let saved;
    try {
      saved = await saveAccountCheckpoint({
        accountId: dialog.accountId,
        checkpointMonth: dialog.checkpointMonth,
        statementStartDate: dialog.statementStartDate,
        statementEndDate: dialog.statementEndDate,
        statementBalanceMinor: formatService.parseDraftMoneyInput(dialog.statementBalance ?? "0"),
        ...(showsCheckpointTerms(dialog) ? readCheckpointTermsDraft(dialog) : {}),
        note: dialog.note
      });
    } catch (error) {
      setReconciliationError(error instanceof Error ? error.message : "Checkpoint save failed.");
      setIsSubmitting(false);
      return;
    }
    setReconciliationDialog(null);
    setCheckpointUndo({
      accountId: dialog.accountId,
      accountName: dialog.accountName,
      checkpointMonth: saved.checkpointMonth ?? dialog.checkpointMonth,
      previous: saved.previous ?? null,
      written: saved.written,
      savedAt: saved.savedAt,
      text: settingsMessages.checkpointSavedNotice(dialog.accountName, formatService.formatMonthLabel(dialog.checkpointMonth))
    });
    setIsSubmitting(false);
    await refreshAfterCheckpointChange("checkpoint_saved");
  }

  async function handleUndoCheckpointSave() {
    // previous is null when the save made the checkpoint; undefined once undone.
    if (!checkpointUndo || checkpointUndo.previous === undefined) {
      return;
    }
    const undo = checkpointUndo;
    setIsSubmitting(true);
    const result = await restoreAccountCheckpoint(undo);
    if (!result.ok) {
      // Changed since the save (an import, another save, Undo already run):
      // nothing was put back and trying again cannot help, so Undo goes.
      setCheckpointUndo({ ...undo, ...(result.changed ? { previous: undefined } : {}), text: settingsMessages.checkpointUndoFailed });
      setIsSubmitting(false);
      return;
    }
    setCheckpointUndo({ ...undo, previous: undefined, text: settingsMessages.checkpointRestoredNotice(undo.accountName) });
    setIsSubmitting(false);
    await refreshAfterCheckpointChange("checkpoint_restored");
  }

  async function handleDeleteCheckpoint(item) {
    if (!reconciliationDialog?.accountId) {
      return;
    }

    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await deleteAccountCheckpoint({
        accountId: reconciliationDialog.accountId,
        checkpointMonth: item.month
      });
      setReconciliationDialog((current) => current ? {
        ...current,
        history: current.history.filter((historyItem) => historyItem.month !== item.month)
      } : current);
      await onRefresh(buildSettingsRefreshPlan("checkpoint_deleted"));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDownloadCheckpointExport(item) {
    if (!reconciliationDialog?.accountId) {
      return;
    }

    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      const exportFile = await fetchCheckpointExport({
        accountId: reconciliationDialog.accountId,
        checkpointMonth: item.month
      });

      const blobUrl = URL.createObjectURL(exportFile.blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = exportFile.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Checkpoint export failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCompareStatementUpload(target, event) {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (!file || !target?.accountId || !target?.checkpointMonth) {
      return;
    }

    setIsSubmitting(true);
    setStatementCompareResult(null);
    setStatementCorrection(null);
    setDismissedCorrectionFindingIds([]);
    setStatementCompareStatus({ tone: "active", message: settingsMessages.statementCompareReading(file.name) });
    try {
      const request = {
        accountId: target.accountId,
        checkpointMonth: target.checkpointMonth,
        sourceType: "csv",
        otherSections: [],
        rows: []
      };
      if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
        const parsed = parseStatementText(await importService.extractPdfText(file), file.name);
        const selectedStatement = importService.selectParsedStatementForCompare(parsed, target);
        Object.assign(request, {
          sourceType: "pdf",
          rows: selectedStatement.rows,
          otherSections: selectedStatement.otherSections,
          uploadedStatementStartDate: selectedStatement.checkpoint?.statementStartDate,
          uploadedStatementEndDate: selectedStatement.checkpoint?.statementEndDate
        });
      } else {
        request.rows = inspectCsv(await file.text()).rows;
      }

      setStatementCompareStatus({ tone: "active", message: settingsMessages.statementCompareChecking(request.rows.length) });
      statementCompareRequestRef.current = request;
      const comparison = await runStatementCompare(request);
      setStatementCompareStatus({ tone: "success", message: settingsMessages.statementCompareReady(comparison) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Statement compare failed.";
      setStatementCompareStatus({ tone: "error", message });
    } finally {
      setIsSubmitting(false);
    }
  }

  // The comparison as the ledger is now, with the saved statement's
  // current difference.
  async function runStatementCompare(request) {
    const data = await compareAccountCheckpointStatement(request);
    setStatementCompareResult(data.comparison);
    const targetCard = data.comparison.statementDiagnosis?.cards?.find((card) => card.accountId === request.accountId);
    if (targetCard) {
      setStatementComparePanel((current) => current ? { ...current, deltaMinor: targetCard.deltaMinor } : current);
    }
    return data.comparison;
  }

  async function handleApplyStatementCorrections(corrections, summary) {
    const request = statementCompareRequestRef.current;
    if (!request || !corrections.length) {
      return;
    }
    setIsSubmitting(true);
    setStatementCompareStatus(null);
    try {
      const result = await applyStatementCorrections({
        accountId: request.accountId,
        checkpointMonth: request.checkpointMonth,
        corrections
      });
      setStatementCorrection({ correctionIds: result.correctionIds, summary });
      await runStatementCompare(request);
      await onRefresh(buildSettingsRefreshPlan("statement_corrected"));
    } catch (error) {
      setStatementCompareStatus({ tone: "error", message: error instanceof Error ? error.message : "Statement correction failed." });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleUndoStatementCorrections() {
    const request = statementCompareRequestRef.current;
    if (!request || !statementCorrection) {
      return;
    }
    setIsSubmitting(true);
    setStatementCompareStatus(null);
    try {
      await undoStatementCorrections({ correctionIds: statementCorrection.correctionIds });
      setStatementCorrection(null);
      setStatementCompareStatus({ tone: "success", message: settingsMessages.statementCorrectionUndone });
      await runStatementCompare(request);
      await onRefresh(buildSettingsRefreshPlan("statement_correction_undone"));
    } catch (error) {
      setStatementCompareStatus({ tone: "error", message: error instanceof Error ? error.message : "Undo failed." });
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleEditCheckpoint(item) {
    setReconciliationError("");
    setReconciliationDialog((current) => current ? {
      ...current,
      ...buildCheckpointTermsDraft(item),
      checkpointMonth: item.month,
      statementStartDate: item.statementStartDate ?? "",
      statementEndDate: item.statementEndDate ?? "",
      statementBalance: formatService.formatCheckpointStatementInputMinor(item.statementBalanceMinor, current.accountKind),
      note: item.note ?? ""
    } : current);
  }

  async function handleSaveCategory() {
    if (!categoryDialog?.name?.trim()) {
      return;
    }

    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await saveSettingsCategory({
        mode: categoryDialog.mode,
        categoryId: categoryDialog.categoryId,
        name: categoryDialog.name,
        slug: categoryDialog.slug,
        iconKey: categoryDialog.iconKey,
        colorHex: categoryDialog.colorHex
      });
      setCategoryDialog(null);
      await onRefresh(buildSettingsRefreshPlan("category_saved"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to save category");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSavePerson() {
    if (!personDialog?.personId || !personDialog.name?.trim()) {
      return;
    }

    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await updateSettingsPerson({
        personId: personDialog.personId,
        name: personDialog.name
      });
      setPersonDialog(null);
      await onRefresh(buildSettingsRefreshPlan("person_saved"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to update person");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDeleteCategory(category) {
    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await deleteSettingsCategory(category.id);
      await onRefresh(buildSettingsRefreshPlan("category_deleted"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to delete category");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSaveCategoryRule() {
    if (!categoryRuleDialog?.pattern?.trim() || !categoryRuleDialog.categoryId) {
      return;
    }

    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await saveCategoryMatchRule({
        ruleId: categoryRuleDialog.ruleId || undefined,
        sourceSuggestionId: categoryRuleDialog.sourceSuggestionId || undefined,
        pattern: categoryRuleDialog.pattern,
        categoryId: categoryRuleDialog.categoryId,
        priority: categoryRuleDialog.priority,
        isActive: categoryRuleDialog.isActive,
        note: categoryRuleDialog.note
      });
      setCategoryRuleDialog(null);
      await onRefresh(buildSettingsRefreshPlan("category_rule_saved"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to save category match rule");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleAcceptCategoryRuleSuggestion(suggestion) {
    setIsSubmitting(true);
    try {
      await saveCategoryMatchRule({
        sourceSuggestionId: suggestion.id,
        pattern: suggestion.pattern,
        categoryId: suggestion.categoryId,
        priority: 100,
        isActive: true,
        note: settingsMessages.categoryRuleSuggestionNote(suggestion.sourceCount)
      });
      await onRefresh(buildSettingsRefreshPlan("category_rule_suggestion_accepted"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to save category match rule");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleIgnoreCategoryRuleSuggestion(suggestion) {
    setIsSubmitting(true);
    try {
      await ignoreCategoryMatchRuleSuggestion(suggestion.id);
      await onRefresh(buildSettingsRefreshPlan("category_rule_suggestion_ignored"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to ignore category match suggestion");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleApplyCategoryRuleBackfill(backfill) {
    setIsSubmitting(true);
    try {
      await applyCategoryMatchRuleToPastEntries(backfill.ruleId);
      await onRefresh(buildSettingsRefreshPlan("category_rule_applied_to_past"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to apply the rule to past entries");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleIgnoreCategoryRuleIssue(issue) {
    setIsSubmitting(true);
    try {
      await ignoreCategoryMatchRuleIssue(issue.id);
      await onRefresh(buildSettingsRefreshPlan("category_rule_issue_ignored"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to ignore duplicate rule issue");
    } finally {
      setIsSubmitting(false);
    }
  }

  // The confirm popover (DeleteRowButton) owns the error: it stays open and
  // shows the message beside the button, where the person is looking, instead
  // of the page-top banner. Confirming again retries; deleting a rule that is
  // already gone succeeds, so a stale row clears on that refresh.
  async function handleDeleteCategoryRule(rule) {
    setIsSubmitting(true);
    try {
      await deleteCategoryMatchRule(rule.id);
      await onRefresh(buildSettingsRefreshPlan("category_rule_deleted"));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRequestAiCategoryRules() {
    setIsSubmitting(true);
    setAiCategoryRuleStatus("Preparing review-only suggestions...");
    try {
      const result = await requestAiCategoryRuleSuggestions();
      setAiCategoryRuleStatus(result.proposed
        ? `${result.proposed} suggestion${result.proposed === 1 ? "" : "s"} added for review.`
        : (result.reason ?? "No new safe suggestions were found."));
      await onRefresh(buildSettingsRefreshPlan("category_rule_suggestions_requested"));
    } catch (error) {
      setAiCategoryRuleStatus(error instanceof Error ? error.message : "Could not prepare category rule suggestions.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDismissUnresolvedTransfer(entryId) {
    setIsSubmitting(true);
    try {
      await dismissUnresolvedTransfer(entryId);
      await onRefresh(buildSettingsRefreshPlan("unresolved_transfer_dismissed"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to clear unresolved transfer");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDismissAllUnresolvedTransfers() {
    if (!safeSettingsPage.unresolvedTransfers.length) {
      return;
    }
    setDismissTransfersConfirmOpen(true);
  }

  async function handleRefreshUnresolvedTransfers(options = {}) {
    if (!options.silent) {
      setSettingsActionError("");
    }
    setIsRefreshingTransfers(true);
    try {
      await onRefresh();
    } catch (error) {
      if (!options.silent) {
        setSettingsActionError(error instanceof Error ? error.message : "Failed to refresh unresolved transfers");
      }
    } finally {
      setIsRefreshingTransfers(false);
    }
  }

  async function rankTransferCandidates(entry) {
    setRankingTransferCandidatesEntryId(entry.id);
    try {
      const response = await fetch("/api/ai-assist/transfer-match-ranking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: entry.id })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error ?? "Could not rank transfer candidates.");
      }
      setTransferAiScores((current) => ({
        ...current,
        [entry.id]: Object.fromEntries((data.scores ?? []).map((score) => [score.entryId, score.similarity]))
      }));
      if (data.reason) {
        setTransferCandidatesError(data.reason);
      }
    } catch (error) {
      setTransferCandidatesError(error instanceof Error ? error.message : "Could not rank transfer candidates.");
    } finally {
      setRankingTransferCandidatesEntryId(null);
    }
  }

  async function confirmDismissAllUnresolvedTransfers() {
    setDismissTransfersConfirmOpen(false);
    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await dismissAllUnresolvedTransfers();
      await onRefresh(buildSettingsRefreshPlan("unresolved_transfer_dismissed_all"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to clear unresolved transfers");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCreateReconciliationException(draft) {
    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await createReconciliationException(draft);
      await onRefresh(buildSettingsRefreshPlan("reconciliation_exception_created"));
      return true;
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to create reconciliation exception.");
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleResolveReconciliationException(exceptionId) {
    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await resolveReconciliationException({ exceptionId });
      await onRefresh(buildSettingsRefreshPlan("reconciliation_exception_resolved"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to resolve reconciliation exception.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRetainLatestErrorDiagnostics() {
    setIsSubmitting(true);
    setSettingsActionError("");
    try {
      await retainLatestErrorDiagnostics(50);
      await onRefresh(buildSettingsRefreshPlan("error_diagnostics_retained"));
    } catch (error) {
      setSettingsActionError(error instanceof Error ? error.message : "Failed to clean up error diagnostics.");
    } finally {
      setIsSubmitting(false);
    }
  }

  function buildTransferReviewUrl(item) {
    const params = new URLSearchParams(searchParams);
    params.set("view", viewId);
    params.set("month", item?.date?.slice(0, 7) || searchParams.get("month") || getCurrentMonthKey());
    params.set("entry_type", "transfer");
    params.set("editing_entry", item.entryId);
    return `/entries?${params.toString()}`;
  }

  function openTransferReview(item) {
    const url = buildTransferReviewUrl(item);
    shouldRefreshTransfersOnFocusRef.current = true;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function ensureTransferSettlementDraft(entry) {
    setTransferSettlementDrafts((current) => {
      if (current[entry.id]) {
        return current;
      }

      return {
        ...current,
        [entry.id]: {
          currentCategoryName: "Other",
          counterpartCategoryName: "Other"
        }
      };
    });
  }

  function updateTransferSettlementDraft(entryId, patch) {
    setTransferSettlementDrafts((current) => ({
      ...current,
      [entryId]: {
        currentCategoryName: current[entryId]?.currentCategoryName ?? "Other",
        counterpartCategoryName: current[entryId]?.counterpartCategoryName ?? "Other",
        ...patch
      }
    }));
  }

  async function loadTransferManager(entryId, { open = false } = {}) {
    setRefreshingTransferCandidatesEntryId(entryId);
    setTransferCandidatesError("");
    try {
      const response = await fetch(`/api/transfers/candidates?entryId=${encodeURIComponent(entryId)}`, {
        cache: "no-store"
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error || "Failed to load transfer matches.");
      }
      if (!data.entry) {
        throw new Error("Transfer row no longer exists.");
      }

      setTransferDialogEntry(data.entry);
      setTransferCandidates(Array.isArray(data.candidates) ? data.candidates : []);
      ensureTransferSettlementDraft(data.entry);
      if (open) {
        setTransferDialogEntryId(data.entry.id);
      }
      return data.entry;
    } catch (error) {
      setTransferCandidatesError(error instanceof Error ? error.message : "Failed to load transfer matches.");
      if (open) {
        setTransferDialogEntryId(entryId);
      }
      return null;
    } finally {
      setRefreshingTransferCandidatesEntryId((current) => current === entryId ? null : current);
    }
  }

  async function openTransferManager(entryId) {
    await loadTransferManager(entryId, { open: true });
  }

  async function refreshTransferCandidates(entry) {
    await loadTransferManager(entry.id);
  }

  async function linkTransferCandidate(entry, candidate) {
    const fromEntryId = entry.transferDirection === "in" ? candidate.id : entry.id;
    const toEntryId = entry.transferDirection === "in" ? entry.id : candidate.id;
    setLinkingTransferEntryId(entry.id);
    setSettingsActionError("");

    try {
      const response = await fetch("/api/transfers/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ fromEntryId, toEntryId })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error || "Failed to link transfer.");
      }

      setTransferDialogEntryId(null);
      setTransferDialogEntry(null);
      setTransferCandidates([]);
      await onRefresh(buildSettingsRefreshPlan("unresolved_transfer_linked"));
    } catch (error) {
      setTransferCandidatesError(error instanceof Error ? error.message : "Failed to link transfer.");
    } finally {
      setLinkingTransferEntryId(null);
    }
  }

  async function settleTransfer(entry) {
    const draft = transferSettlementDrafts[entry.id] ?? {
      currentCategoryName: "Other",
      counterpartCategoryName: "Other"
    };
    setSettlingTransferEntryId(entry.id);
    setSettingsActionError("");

    try {
      const response = await fetch("/api/transfers/settle", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          entryId: entry.id,
          counterpartEntryId: entry.linkedTransfer?.transactionId,
          currentCategoryName: draft.currentCategoryName,
          counterpartCategoryName: draft.counterpartCategoryName
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error || "Failed to convert transfer.");
      }

      setTransferDialogEntryId(null);
      setTransferDialogEntry(null);
      setTransferCandidates([]);
      await onRefresh(buildSettingsRefreshPlan("unresolved_transfer_settled"));
    } catch (error) {
      setTransferCandidatesError(error instanceof Error ? error.message : "Failed to convert transfer.");
    } finally {
      setSettlingTransferEntryId(null);
    }
  }

  function handleStatementCompareRowsMatched(statementRow, ledgerRow) {
    setStatementCompareResult((current) => current ? {
      ...current,
      matchedRowCount: current.matchedRowCount + 1,
      unmatchedStatementRows: current.unmatchedStatementRows.filter((row) => row.id !== statementRow.id),
      unmatchedLedgerRows: current.unmatchedLedgerRows.filter((row) => row.id !== ledgerRow.id),
      possibleMatches: current.possibleMatches.filter((candidate) => (
        candidate.statementRow.id !== statementRow.id
        && candidate.ledgerRow.id !== ledgerRow.id
      ))
    } : current);
    setStatementComparePanel((current) => current ? {
      ...current,
      deltaMinor: typeof current.deltaMinor === "number"
        ? current.deltaMinor + statementRow.signedAmountMinor - ledgerRow.signedAmountMinor
        : current.deltaMinor
    } : current);
    setStatementCompareStatus({ tone: "success", message: settingsMessages.statementCompareDirectionFixed });
    void onRefresh(buildSettingsRefreshPlan("statement_compare_linked"));
  }

  function handleStatementCompareEntryAdded(rowId) {
    setStatementCompareResult((current) => current ? {
      ...current,
      ledgerRowCount: current.ledgerRowCount + 1,
      unmatchedStatementRows: current.unmatchedStatementRows.filter((row) => row.id !== rowId)
    } : current);
    setStatementCompareStatus({ tone: "success", message: settingsMessages.statementCompareEntryAdded });
    void onRefresh(buildSettingsRefreshPlan("statement_compare_entry_added"));
  }

  function handleGenerateShortcutApiKey() {
    setShortcutSettingsDraft((current) => ({ ...current, apiKey: createShortcutApiKey() }));
    setShortcutSettingsStatus("");
  }

  // kind "log_cash": the Log cash Shortcut, the same key and connection, its
  // own route on the same Shortcut host (DOMAIN.md "Cash Entry").
  async function handleInstallShortcut(kind = "apple_pay") {
    const apiKey = shortcutSettingsDraft.apiKey.trim() || createShortcutApiKey();
    const nextDraft = { ...shortcutSettingsDraft, apiKey };
    const applePayUrl = new URL(safeSettingsPage.shortcutSettings.endpointPath, window.location.origin);
    const connectionUrl = kind === "log_cash" ? new URL("/api/shortcuts/cash/create", applePayUrl) : applePayUrl;
    connectionUrl.searchParams.set("shortcut_token", apiKey);

    setShortcutSettingsDraft(nextDraft);
    setShortcutSettingsError("");
    setShortcutSettingsStatus(settingsMessages.shortcutPreparingInstall);
    setIsSubmitting(true);
    try {
      await copyShortcutConnection(connectionUrl.toString());
      await saveShortcutSettings({ ...nextDraft, personId: selectedShortcutConnection?.personId });
      setShortcutSettingsStatus(settingsMessages.shortcutConnectionCopied);
      await onRefresh(buildSettingsRefreshPlan("shortcut_settings_saved"));
    } catch (error) {
      setShortcutSettingsError(error instanceof Error ? error.message : settingsMessages.shortcutInstallFailed);
      setShortcutSettingsStatus("");
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleMoveShortcutAccount(fromIndex, toIndex) {
    const nextPriorityIds = reorderShortcutAccountPriorityIds(
      shortcutSettingsDraft.defaultAccountPriorityIds,
      fromIndex,
      toIndex
    );
    if (nextPriorityIds === shortcutSettingsDraft.defaultAccountPriorityIds) {
      return;
    }

    const nextDraft = {
      ...shortcutSettingsDraft,
      defaultAccountPriorityIds: nextPriorityIds
    };
    setShortcutSettingsDraft(nextDraft);
    setShortcutSettingsError("");

    if (!nextDraft.apiKey.trim()) {
      setShortcutSettingsStatus(settingsMessages.shortcutPriorityNeedsKey);
      return;
    }

    setIsSubmitting(true);
    setShortcutSettingsStatus(settingsMessages.shortcutPrioritySaving);
    try {
      await saveShortcutSettings({ ...nextDraft, personId: selectedShortcutConnection?.personId });
      setShortcutSettingsStatus(settingsMessages.shortcutPrioritySaved);
      await onRefresh(buildSettingsRefreshPlan("shortcut_settings_saved"));
    } catch (error) {
      setShortcutSettingsError(error instanceof Error ? error.message : "Failed to save shortcut settings.");
      setShortcutSettingsStatus("");
    } finally {
      setIsSubmitting(false);
    }
  }

  // Saves straight away, like the account priority.
  async function handleForeignCurrencyAccountChange(foreignCurrencyAccountId) {
    const nextDraft = { ...shortcutSettingsDraft, foreignCurrencyAccountId };
    setShortcutSettingsDraft(nextDraft);
    setShortcutSettingsError("");
    if (!nextDraft.apiKey.trim()) {
      setShortcutSettingsStatus(settingsMessages.shortcutPriorityNeedsKey);
      return;
    }
    setIsSubmitting(true);
    setShortcutSettingsStatus(settingsMessages.shortcutPrioritySaving);
    try {
      await saveShortcutSettings({ ...nextDraft, personId: selectedShortcutConnection?.personId });
      setShortcutSettingsStatus(settingsMessages.shortcutForeignCurrencySaved);
      await onRefresh(buildSettingsRefreshPlan("shortcut_settings_saved"));
    } catch (error) {
      setShortcutSettingsError(error instanceof Error ? error.message : "Failed to save shortcut settings.");
      setShortcutSettingsStatus("");
    } finally {
      setIsSubmitting(false);
    }
  }

  // Saves straight away, like the account priority. The other select keeps
  // the person's current value.
  async function handlePaymentWayChange(personId, change) {
    const current = paymentWaysDraft.find((way) => way.personId === personId);
    if (!current) {
      return;
    }
    const next = { ...current, ...change };
    setPaymentWaysDraft((ways) => ways.map((way) => (way.personId === personId ? next : way)));
    setPaymentWaysError("");
    setPaymentWaysStatus(settingsMessages.paymentWaysSaving);
    setIsSubmitting(true);
    try {
      await savePaymentWay(next);
      setPaymentWaysStatus(settingsMessages.paymentWaysSaved(next.personName));
      await onRefresh(buildSettingsRefreshPlan("payment_way_saved"));
    } catch (error) {
      setPaymentWaysDraft((ways) => ways.map((way) => (way.personId === personId ? current : way)));
      setPaymentWaysError(error instanceof Error ? error.message : settingsMessages.paymentWaysSaveFailed);
      setPaymentWaysStatus("");
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleShortcutPersonChange(personId) {
    setShortcutPersonId(personId);
    setShortcutSettingsError("");
    setShortcutSettingsStatus("");
  }

  async function handleRevokeShortcutConnection() {
    setIsSubmitting(true);
    setShortcutSettingsError("");
    try {
      await revokeShortcutConnection({ personId: selectedShortcutConnection?.personId });
      setShortcutSettingsStatus(settingsMessages.shortcutRevoked(selectedShortcutConnection?.personName));
      await onRefresh(buildSettingsRefreshPlan("shortcut_settings_saved"));
    } catch (error) {
      setShortcutSettingsError(error instanceof Error ? error.message : "Failed to stop the shortcut key.");
      setShortcutSettingsStatus("");
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSaveShortcutSettings() {
    setIsSubmitting(true);
    setShortcutSettingsError("");
    try {
      await saveShortcutSettings({ ...shortcutSettingsDraft, personId: selectedShortcutConnection?.personId });
      setShortcutSettingsStatus(settingsMessages.shortcutSettingsSaved);
      await onRefresh(buildSettingsRefreshPlan("shortcut_settings_saved"));
    } catch (error) {
      setShortcutSettingsError(error instanceof Error ? error.message : "Failed to save shortcut settings.");
      setShortcutSettingsStatus("");
    } finally {
      setIsSubmitting(false);
    }
  }

  // The status word on each closed row of the Settings list.
  const summaries = buildSettingsSummaries({
    people,
    accounts: visibleAccounts,
    shortcutIsSetUp: shortcutConnections.length
      ? shortcutConnections.some((connection) => connection.apiKey?.trim())
      : Boolean(shortcutSettingsDraft.apiKey?.trim()),
    claudeStatus: claudeCredit.status,
    categories: visibleCategories,
    exceptions: safeSettingsPage.reconciliationExceptions ?? [],
    unresolvedTransfers: safeSettingsPage.unresolvedTransfers ?? []
  });

  function toggleSettingsSection(sectionKey) {
    setSettingsSectionsOpen((current) => nextSettingsSectionsOpen(current, sectionKey, { single: singleSectionRef.current }));
  }

  return (
    <article className="panel settings-page">
      {settingsActionError ? <p className="form-error" role="alert">{settingsActionError}</p> : null}
      <div className="panel-head">
        <div>
          <h2>{messages.tabs.settings}</h2>
          <span className="panel-context">{settingsMessages.viewing(viewLabel)}</span>
        </div>
      </div>

      {viewerIdentity?.email ? (
        <section className="chart-card settings-card settings-login-card">
          <div className="settings-login-main">
            <span className="settings-login-icon" aria-hidden="true">
              <LogOut size={18} />
            </span>
            <div>
              <h3>{viewerIdentity.personId ? "Login linked" : "Signed in"}</h3>
              <p>{viewerIdentity.email}</p>
              {loginIdentityError ? <span className="form-error" role="alert">{loginIdentityError}</span> : null}
            </div>
          </div>
          <div className="settings-login-actions">
            {viewerIdentity.personId ? (
              <button type="button" className="subtle-action" disabled={isUnregisteringLogin} onClick={() => void onUnregisterLogin()}>
                {isUnregisteringLogin ? "Unregistering..." : "Unregister"}
              </button>
            ) : null}
            <button type="button" className="subtle-action" onClick={onLogout}>Log out</button>
          </div>
        </section>
      ) : null}

      {newLook ? <SettingsPlaces viewId={searchParams.get("view")} /> : null}

      <SettingsGroup id="household">
        <GuardedSettingsSection>
          <SettingsPeopleSection
            summary={summaries.people}
            people={people}
            isOpen={settingsSectionsOpen.people}
            onToggle={() => toggleSettingsSection("people")}
            onEditPerson={openEditPersonDialog}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsAccountsSection
            summary={summaries.accounts}
            accounts={visibleAccounts}
            categories={categories}
            people={people}
            isOpen={settingsSectionsOpen.accounts}
            isSubmitting={isSubmitting}
            statementComparePanel={statementComparePanel}
            statementCompareResult={statementCompareResult}
            statementCompareStatus={statementCompareStatus}
            statementCorrection={statementCorrection}
            dismissedCorrectionFindingIds={dismissedCorrectionFindingIds}
            onApplyStatementCorrections={handleApplyStatementCorrections}
            onUndoStatementCorrections={handleUndoStatementCorrections}
            checkpointUndo={checkpointUndo}
            onUndoCheckpointSave={handleUndoCheckpointSave}
            onDismissStatementCorrections={(ids) => setDismissedCorrectionFindingIds((current) => [...current, ...ids])}
            onToggle={() => toggleSettingsSection("accounts")}
            onCreateAccount={openCreateAccountDialog}
            onEditAccount={openEditAccountDialog}
            onArchiveAccount={handleArchiveAccount}
            onReconcileAccount={openReconciliationDialog}
            onOpenStatementCompare={openStatementComparePanel}
            onCloseStatementCompare={() => setStatementComparePanel(null)}
            onUploadStatementCompare={handleCompareStatementUpload}
            onRowsMatched={handleStatementCompareRowsMatched}
            onEntryAdded={handleStatementCompareEntryAdded}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsCardRewardsSection
            categories={categories}
            isOpen={settingsSectionsOpen.cardRewards}
            onToggle={() => toggleSettingsSection("cardRewards")}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsPaymentWaysSection
            summary={summaries.paymentWays}
            accounts={accounts}
            draft={paymentWaysDraft}
            error={paymentWaysError}
            isOpen={settingsSectionsOpen.paymentWays}
            isSubmitting={isSubmitting}
            status={paymentWaysStatus}
            onChange={handlePaymentWayChange}
            onToggle={() => toggleSettingsSection("paymentWays")}
          />
        </GuardedSettingsSection>
      </SettingsGroup>

      <SettingsGroup id="checks">
        <GuardedSettingsSection>
          <SettingsTrustSection
            summary={summaries.trust}
            accounts={visibleAccounts}
            exceptions={safeSettingsPage.reconciliationExceptions ?? []}
            isOpen={settingsSectionsOpen.trust}
            isSubmitting={isSubmitting}
            onToggle={() => toggleSettingsSection("trust")}
            onCreateException={handleCreateReconciliationException}
            onResolveException={handleResolveReconciliationException}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsTransfersSection
            summary={summaries.transfers}
            transfers={safeSettingsPage.unresolvedTransfers}
            isOpen={settingsSectionsOpen.transfers}
            isSubmitting={isSubmitting}
            onToggle={() => toggleSettingsSection("transfers")}
            onDismissTransfer={handleDismissUnresolvedTransfer}
            onDismissAllTransfers={handleDismissAllUnresolvedTransfers}
            onRefreshTransfers={() => handleRefreshUnresolvedTransfers()}
            onOpenTransferReview={openTransferReview}
            onManageTransfer={openTransferManager}
            isRefreshing={isRefreshingTransfers}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsActivitySection
            summary={summaries.activity}
            activityGroups={recentActivityGroups}
            isOpen={settingsSectionsOpen.activity}
            onToggle={() => toggleSettingsSection("activity")}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsErrorDiagnosticsSection
            summary={summaries.errorDiagnostics}
            diagnostics={safeSettingsPage.errorDiagnostics ?? []}
            isOpen={settingsSectionsOpen.errorDiagnostics}
            isSubmitting={isSubmitting}
            onToggle={() => toggleSettingsSection("errorDiagnostics")}
            onRetainLatest={handleRetainLatestErrorDiagnostics}
          />
        </GuardedSettingsSection>
      </SettingsGroup>

      <SettingsGroup id="adding">
        <GuardedSettingsSection>
          <SettingsShortcutApiSection
            summary={summaries.shortcutApi}
            accounts={accounts}
            draft={shortcutSettingsDraft}
            error={shortcutSettingsError}
            isOpen={settingsSectionsOpen.shortcutApi}
            isSubmitting={isSubmitting}
            shortcutSettings={safeSettingsPage.shortcutSettings}
            connections={shortcutConnections}
            selectedConnection={selectedShortcutConnection}
            status={shortcutSettingsStatus}
            onPersonChange={handleShortcutPersonChange}
            onRevoke={handleRevokeShortcutConnection}
            onApiKeyChange={(apiKey) => {
              setShortcutSettingsDraft((current) => ({ ...current, apiKey }));
              setShortcutSettingsStatus("");
            }}
            onDefaultParamsChange={(defaultParams) => {
              setShortcutSettingsDraft((current) => ({ ...current, defaultParams }));
              setShortcutSettingsStatus("");
            }}
            onGenerateApiKey={handleGenerateShortcutApiKey}
            onInstallShortcut={handleInstallShortcut}
            onMoveAccount={handleMoveShortcutAccount}
            onForeignCurrencyAccountChange={handleForeignCurrencyAccountChange}
            onToggle={() => toggleSettingsSection("shortcutApi")}
            onSave={handleSaveShortcutSettings}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsFileIntakeSection
            isOpen={settingsSectionsOpen.fileIntake}
            onToggle={() => toggleSettingsSection("fileIntake")}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsAssistantKeysSection
            isOpen={settingsSectionsOpen.assistantKeys}
            onToggle={() => toggleSettingsSection("assistantKeys")}
          />
        </GuardedSettingsSection>
      </SettingsGroup>

      <SettingsGroup id="sorting">
        <GuardedSettingsSection>
          <SettingsCategoriesSection
            summary={summaries.categories}
            categories={visibleCategories}
            isOpen={settingsSectionsOpen.categories}
            onToggle={() => toggleSettingsSection("categories")}
            onCreateCategory={openCreateCategoryDialog}
            onEditCategory={openEditCategoryDialog}
            onDeleteCategory={handleDeleteCategory}
            notice={retiredPanelShown.current ? (
              <Suspense fallback={null}>
                <RetiredCategoriesPanel
                  categories={categories}
                  onMoved={() => onRefresh(buildSettingsRefreshPlan("retired_categories_moved"))}
                />
              </Suspense>
            ) : null}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsCategoryMatchRulesSection
            id="settings-category-rules"
            summary={summaries.categoryRules}
            rules={safeSettingsPage.categoryMatchRules ?? []}
            categories={categories}
            suggestions={safeSettingsPage.categoryMatchRuleSuggestions ?? []}
            backfills={safeSettingsPage.categoryRuleBackfills ?? []}
            ignoredIssueIds={safeSettingsPage.ignoredCategoryMatchRuleIssueIds ?? []}
            isOpen={settingsSectionsOpen.categoryRules}
            onToggle={() => toggleSettingsSection("categoryRules")}
            onCreateRule={openCreateCategoryRuleDialog}
            onEditRule={openEditCategoryRuleDialog}
            onDeleteRule={handleDeleteCategoryRule}
            onAcceptSuggestion={handleAcceptCategoryRuleSuggestion}
            onEditSuggestion={openCategoryRuleSuggestionDialog}
            onIgnoreSuggestion={handleIgnoreCategoryRuleSuggestion}
            onIgnoreIssue={handleIgnoreCategoryRuleIssue}
            onApplyBackfill={(backfill) => void handleApplyCategoryRuleBackfill(backfill)}
            aiStatus={aiCategoryRuleStatus}
            isAiWorking={isSubmitting}
            onRequestAiSuggestions={() => void handleRequestAiCategoryRules()}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsAskRemembersSection
            categories={categories}
            isOpen={settingsSectionsOpen.askRemembers}
            onToggle={() => toggleSettingsSection("askRemembers")}
          />
        </GuardedSettingsSection>
      </SettingsGroup>

      <SettingsGroup id="app">
        <GuardedSettingsSection>
          <SettingsAskAiSection
            status={claudeCredit.status}
            checkedAt={claudeCredit.checkedAt}
            isOpen={settingsSectionsOpen.askAi}
            onToggle={() => toggleSettingsSection("askAi")}
            onMarkToppedUp={claudeCredit.markToppedUp}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsColoursSection
            isOpen={settingsSectionsOpen.colours}
            onToggle={() => toggleSettingsSection("colours")}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsLeadViewSection
            isOpen={settingsSectionsOpen.leadView}
            onToggle={() => toggleSettingsSection("leadView")}
          />
        </GuardedSettingsSection>
        <GuardedSettingsSection>
          <SettingsNewLookSection
            isOpen={settingsSectionsOpen.newLook}
            onToggle={() => toggleSettingsSection("newLook")}
          />
        </GuardedSettingsSection>
        {canUseDemoControls ? (
          <GuardedSettingsSection>
            <SettingsDemoSection
              demo={safeSettingsPage.demo}
              error={demoActionError}
              emptyStateDialogOpen={emptyStateDialogOpen}
              emptyStateText={emptyStateText}
              isOpen={demoStateOpen}
              isSubmitting={isSubmitting}
              reloadDialogOpen={reloadDialogOpen}
              reloadText={reloadText}
              onEmptyStateDialogOpenChange={setEmptyStateDialogOpen}
              onReloadDialogOpenChange={setReloadDialogOpen}
              onToggle={() => setDemoStateOpen((current) => !current)}
              onEmptyStateTextChange={setEmptyStateText}
              onReloadTextChange={setReloadText}
              onReseed={handleReseed}
              onRefresh={handleRefresh}
              onEmptyState={handleEmptyState}
            />
          </GuardedSettingsSection>
        ) : null}
      </SettingsGroup>

      {transferDialogEntry ? (
        <EntryTransferTools
          entry={transferDialogEntry}
          categoryOptions={categoryOptions}
          transferCandidates={transferCandidates}
          transferDialogEntryId={transferDialogEntryId}
          transferSettlementDrafts={transferSettlementDrafts}
          linkingTransferEntryId={linkingTransferEntryId}
          settlingTransferEntryId={settlingTransferEntryId}
          refreshingTransferCandidatesEntryId={refreshingTransferCandidatesEntryId}
          rankingTransferCandidatesEntryId={rankingTransferCandidatesEntryId}
          transferAiScores={transferAiScores[transferDialogEntry.id] ?? {}}
          transferCandidatesError={transferCandidatesError}
          onEnsureSettlementDraft={ensureTransferSettlementDraft}
          onTransferDialogEntryChange={(next) => {
            const nextValue = typeof next === "function" ? next(transferDialogEntryId) : next;
            setTransferDialogEntryId(nextValue);
            if (!nextValue) {
              setTransferDialogEntry(null);
              setTransferCandidates([]);
              setTransferCandidatesError("");
            }
          }}
          onSettlementDraftChange={updateTransferSettlementDraft}
          onRefreshCandidates={refreshTransferCandidates}
          onRankCandidates={rankTransferCandidates}
          onLinkCandidate={linkTransferCandidate}
          onSettleTransfer={settleTransfer}
          showLabel={false}
          trigger={(
            <button type="button" hidden aria-hidden="true" tabIndex={-1}>
              {settingsMessages.manageTransferReview}
            </button>
          )}
        />
      ) : null}

      <SettingsPersonDialog
        dialog={personDialog}
        isSubmitting={isSubmitting}
        onChange={setPersonDialog}
        onClose={() => setPersonDialog(null)}
        onSave={handleSavePerson}
      />

      <AccountDialog
        dialog={accountDialog}
        error={accountDialogError}
        people={people}
        isSubmitting={isSubmitting}
        onChange={setAccountDialog}
        onClose={() => {
          setAccountDialog(null);
          setAccountDialogError("");
        }}
        onSave={handleSaveAccount}
      />

      <SettingsCategoryDialog
        dialog={categoryDialog}
        isSubmitting={isSubmitting}
        onChange={setCategoryDialog}
        onClose={() => setCategoryDialog(null)}
        onSave={handleSaveCategory}
      />

      <SettingsCategoryMatchRuleDialog
        dialog={categoryRuleDialog}
        categories={categories}
        isSubmitting={isSubmitting}
        onChange={setCategoryRuleDialog}
        onClose={() => setCategoryRuleDialog(null)}
        onSave={handleSaveCategoryRule}
      />

      <SettingsReconciliationDialog
        dialog={reconciliationDialog}
        isSubmitting={isSubmitting}
        checkpointHistoryYears={checkpointHistoryYears}
        checkpointHistoryYear={checkpointHistoryYear}
        visibleCheckpointHistory={visibleCheckpointHistory}
        onChange={setReconciliationDialog}
        onHistoryYearChange={setCheckpointHistoryYear}
        errorMessage={reconciliationError}
        onClose={() => {
          setReconciliationDialog(null);
          setReconciliationError("");
          setStatementCompareResult(null);
          setStatementCompareStatus(null);
        }}
        onSave={handleSaveReconciliation}
        onEditCheckpoint={handleEditCheckpoint}
        onDownloadCheckpoint={handleDownloadCheckpointExport}
        onCompareCheckpoint={openStatementComparePanelFromDialog}
        renderCheckpointDeleteAction={(item) => (
          <DeleteRowButton
            label={formatService.formatMonthLabel(item.month)}
            triggerLabel={settingsMessages.checkpointDelete}
            confirmLabel={settingsMessages.checkpointDelete}
            destructive={false}
            prompt={settingsMessages.checkpointDeleteDetail(formatService.formatMonthLabel(item.month))}
            onConfirm={() => handleDeleteCheckpoint(item)}
          />
        )}
        formatCheckpointMonth={(item) => formatService.formatMonthLabel(item.month)}
        formatCheckpointCoverage={formatService.formatCheckpointCoverage}
        formatCheckpointBalanceLine={(item) => formatService.formatCheckpointHistoryBalanceLine(item, reconciliationDialog?.accountKind)}
      />

      {dismissTransfersConfirmOpen ? (
        <SheetDialog
          tone="danger"
          className="settings-account-dialog"
          title="Clear unresolved transfers?"
          description={`This hides ${safeSettingsPage.unresolvedTransfers.length} unresolved transfer review${safeSettingsPage.unresolvedTransfers.length === 1 ? "" : "s"} from the review list.`}
          descriptionHidden
          closeLabel="Close confirmation dialog"
          lead={(
            <ConfirmLead
              icon={ArrowLeftRight}
              title={`${safeSettingsPage.unresolvedTransfers.length} unresolved transfer review${safeSettingsPage.unresolvedTransfers.length === 1 ? "" : "s"}`}
            >
              <p className="lsd-note">They are hidden from the review list.</p>
            </ConfirmLead>
          )}
          primaryLabel={isSubmitting ? messages.common.saving : "Clear transfers"}
          primaryDisabled={isSubmitting}
          isSubmitting={isSubmitting}
          onSubmit={confirmDismissAllUnresolvedTransfers}
          onClose={() => setDismissTransfersConfirmOpen(false)}
        />
      ) : null}

    </article>
  );
}
