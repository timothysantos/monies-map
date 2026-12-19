// The Lead · Support · Detail styles come with the blocks
// (ui/lead-support-detail.jsx, in the shared ui-components chunk), so they
// load before this route's overrides.
import "./splits-route.css";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { messages } from "./copy/en-SG";
import { splitsMessages } from "./copy/en-SG-splits";
import { FinancialInsight } from "./financial-insight";
import { checkInMemoryKey, useCheckInClock } from "./checkin-visit-memory";
import { PrivateMoney, useMoneyPrivacy } from "./money-privacy";
import { PAGE_FLAG, pageFlagRef } from "./page-flags";
import "./splits-panel.css";
import { LinkedNoteSyncDialog } from "./linked-note-sync-dialog";
import {
  useSplitEditState,
  validateSplitExpenseDraft,
  validateSplitSettlementDraft
} from "./split-editing";
import {
  createSplitGroup,
  createSettlementCheckpoint,
  deleteSplitExpense,
  deleteSplitSettlement,
  linkSplitMatch,
  markSettlementCheckpointPaid,
  matchSettlementCheckpoint,
  reopenSettlementCheckpoint,
  undoSettlementCheckpointPaid,
  undoSettlementLock as requestSettlementLockUndo,
  unmatchSettlementCheckpoint,
  saveSplitExpense,
  saveSplitSettlement,
  restoreSplitRecord,
  updateLinkedEntryCategory,
  updateLinkedEntryNote
} from "./splits-api";
import {
  applyOptimisticSplitMatch,
  buildOptimisticExpenseActivityItem,
  buildOptimisticSettlementActivityItem,
  removeOptimisticSplitActivity,
  upsertOptimisticSplitActivity
} from "./splits-optimistic";
import { ASK_SPLIT_DRAFT_STATE_KEY, readAskSplitFormDraft } from "./ask-split-form-handoff";
import { SplitArchiveDialog } from "./splits-archive-dialog";
import { SplitHistoryDialog } from "./splits-history-dialog";
import { splitActivityDomId } from "./splits-activity";
import { SplitDeleteDialog, SplitExpenseDialog, SplitGroupDialog, SplitSettlementDialog } from "./splits-dialogs";
import { readSettlementLock, settlementLockUndoRequest } from "./settlement-lock-notice";
import { useNewLook, useNewLookDesk } from "./new-look-switch";
import { undoBarCopy } from "./copy/undo-bar-copy";
import { undoBar } from "./undo-bar-model";
import { SearchFilterInput } from "./entries-filter-stack";
import { SplitsCheckpointPanel } from "./splits-checkpoint-panel";
import { SplitsGroupStrip } from "./splits-group-strip";
import { readLastGroupId, writeLastGroupId } from "./splits-group-strip-model";
import { SplitsMainSection } from "./splits-main-section";
import { buildSplitsLead } from "./splits-lead-model";
import { splitsLeadCopy } from "./copy/splits-lead-copy";
import { buildSplitsPanelModel } from "./splits-selectors";
import { loadSettledRecordSection, useSettledSplitRows } from "./splits-settled-rows";
import { moniesClient } from "./monies-client-service";
import {
  buildLinkedSplitRefreshOptions,
  createSplitRefreshGuard
} from "./splits-workflow";
import { buildSplitsSignals, SPLITS_CALM_LINES, SPLITS_TRIVIA_ROTATION } from "../domain/money-signals/splits-signals";
import { useRouteWorkReport } from "./use-route-work-status";
import { useHashTarget } from "./use-hash-target";
import { useAskReturn } from "./use-ask-origin";
import { todayInAppTimeZone } from "./app-dates";
import { useIsMobileLayout } from "./use-viewport";
import { splitCardLock } from "./split-card-lock";
import { useSplitCorrection } from "./use-split-correction";
import { entriesLocationForAction } from "./check-in-action";

const { format: formatService } = moniesClient;

// "Usually shared, not on Splits yet": its own chunk, read only when the
// page is on the group's activity (never part of the first screen or of the
// Splits page DTO).
const SplitsUsuallyShared = lazy(() => import("./splits-usually-shared.jsx").then((module) => ({ default: module.SplitsUsuallyShared })));

// Without the shell's notice (isolated renders), a failed refresh is dropped.
function runQuietly(task, _retry) {
  return Promise.resolve().then(task).catch(() => null);
}

export function SplitsPanel({ view, categories, people, onRefresh, runBackgroundRefresh = runQuietly, fetchRequiredQuery = undefined, startOptionalQuery = undefined }) {
  const splitsPage = view.splitsPage ?? {
    groups: [],
    activity: [],
    matches: [],
    month: view.monthPage?.month ?? ""
  };
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const [showBreakdown, setShowBreakdown] = useState(false);
  const useMobileSplitSheet = useIsMobileLayout();
  // On the new look's desk a split opens in the right column beside the
  // list (design.md "New Look", "Desktop"), as on a phone, not in place.
  const splitInDeskColumn = useNewLookDesk();
  const splitEditorInSheet = useMobileSplitSheet || splitInDeskColumn;
  const newLook = useNewLook();
  const [archiveDialog, setArchiveDialog] = useState(null);
  // The settlements whose collapsed section at the end of the list is open.
  const [openSettlementIds, setOpenSettlementIds] = useState([]);
  // The settled section an `editing_split_expense` link named, once read.
  const [settledDeepLink, setSettledDeepLink] = useState(null);
  const deepLinkReadRef = useRef("");
  // A scroll waiting for an opened section's rows to arrive.
  const [pendingSectionScroll, setPendingSectionScroll] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [groupDialog, setGroupDialog] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [splitNoteSyncPrompt, setSplitNoteSyncPrompt] = useState(null);
  const [isSyncingSplitNote, setIsSyncingSplitNote] = useState(false);
  const [splitCategorySyncPrompt, setSplitCategorySyncPrompt] = useState(null);
  const [isSyncingSplitCategory, setIsSyncingSplitCategory] = useState(false);
  const [isRefreshingDerived, setIsRefreshingDerived] = useState(false);
  const [optimisticSplitsPage, setOptimisticSplitsPage] = useState(null);
  const [dismissedMatchIds, setDismissedMatchIds] = useState([]);
  const [checkpointError, setCheckpointError] = useState("");
  const [checkpointNotice, setCheckpointNotice] = useState("");
  const [isCheckpointing, setIsCheckpointing] = useState(false);
  const [archiveUndoError, setArchiveUndoError] = useState("");
  const [checkpointTransferId, setCheckpointTransferId] = useState("");
  const [checkpointFxRateInput, setCheckpointFxRateInput] = useState("1");
  const [checkpointMatchTargetId, setCheckpointMatchTargetId] = useState(null);
  // The simplified settlement that refused the last split save or delete.
  const [settlementLock, setSettlementLock] = useState(null);
  const [showSettlementFollowUps, setShowSettlementFollowUps] = useState(false);
  // Settled-period corrections: the dialog, the link on a settled card and
  // Undo correction on a row (use-split-correction.jsx).
  const correction = useSplitCorrection({
    searchParams,
    setSearchParams,
    afterChange: () => refreshAfterSplitMutation({ broadcast: true }),
    announce: (text) => { setCheckpointError(""); setCheckpointNotice(text); },
    announceError: (text) => { setCheckpointNotice(""); setCheckpointError(text); }
  });
  const refreshGuardRef = useRef(null);
  const latestSplitsPageRef = useRef(splitsPage);
  const returnToSplitIdRef = useRef("");
  // The split whose card just closed: its row takes focus back.
  const closedSplitIdRef = useRef("");
  const defaultGroupId = splitsPage.groups.find((group) => group.isDefault)?.id ?? "split-group-none";
  const selectedGroupParam = searchParams.get("split_group");
  // With no group in the address, reopen the group this viewer used last.
  const lastUsedGroupId = readLastGroupId(view.id);
  const openingGroupId = splitsPage.groups.some((group) => group.id === lastUsedGroupId) ? lastUsedGroupId : defaultGroupId;
  const selectedGroupId = selectedGroupParam ?? openingGroupId;
  const selectedMode = searchParams.get("split_mode") ?? "entries";
  const splitSearchQuery = searchParams.get("split_search") ?? "";
  const isHouseholdView = view.id === "household";
  const displayView = useMemo(
    () => (optimisticSplitsPage ? { ...view, splitsPage: optimisticSplitsPage } : { ...view, splitsPage }),
    [optimisticSplitsPage, splitsPage, view]
  );
  // The settled sections' rows are not in the page: they load when a
  // section opens, a search looks inside them, or a deep link names one.
  const queryClient = useQueryClient();
  const rowsGroupId = (splitsPage.groups.find((group) => group.id === selectedGroupId) ?? splitsPage.groups[0])?.id ?? "split-group-none";
  const settledCheckpointIds = useMemo(
    () => (splitsPage.settledSections ?? []).filter((section) => section.groupId === rowsGroupId).map((section) => section.checkpointId),
    [rowsGroupId, splitsPage.settledSections]
  );
  // Without the shell (isolated renders) the reads go straight to the cache.
  const requiredQuery = useMemo(
    () => fetchRequiredQuery ?? ((options) => queryClient.fetchQuery({ queryKey: options.queryKey, queryFn: options.fetcher, retry: false })),
    [fetchRequiredQuery, queryClient]
  );
  const settledRows = useSettledSplitRows({
    queryClient,
    fetchRequiredQuery: requiredQuery,
    startOptionalQuery,
    viewId: view.id,
    groupId: rowsGroupId,
    checkpointIds: settledCheckpointIds,
    openIds: openSettlementIds,
    searchQuery: splitSearchQuery,
    canPrefetch: !useMobileSplitSheet
  });
  const splitModel = useMemo(
    () => buildSplitsPanelModel({
      view: displayView,
      categories,
      selectedGroupId,
      searchQuery: splitSearchQuery,
      dismissedMatchIds,
      archiveBatchId: archiveDialog?.batchId,
      settledRows
    }),
    [archiveDialog?.batchId, categories, dismissedMatchIds, displayView, selectedGroupId, settledRows, splitSearchQuery]
  );
  const {
    activeGroup,
    archivedBatches,
    categoryOptions,
    donutChart,
    donutRows,
    wholeGroupDonutChart,
    wholeGroupDonutRows,
    groupedCurrentActivity,
    groupBalanceMinor,
    groups,
    groupOptions,
    hasSettledBefore,
    groupActivity,
    groupFacts,
    pendingMatchCount,
    selectedArchivedBatch,
    settledSections,
    searchSuggestions,
    totalExpenseMinor,
    visibleMatches
  } = splitModel;
  const { areTotalsVisible } = useMoneyPrivacy();
  const lead = useMemo(
    () => (activeGroup
      ? buildSplitsLead({ group: activeGroup, viewId: view.id, people, areTotalsVisible, spendMinor: totalExpenseMinor, hasSettledBefore })
      : null),
    [activeGroup, areTotalsVisible, hasSettledBefore, people, totalExpenseMinor, view.id]
  );
  // A balance's "Open Splits" (figure-menu.js) lands on the group's list.
  useHashTarget(Boolean(activeGroup));
  const checkInClock = useCheckInClock();
  const checkIn = useMemo(() => ({
    memoryKey: checkInMemoryKey("splits", view.id, activeGroup?.id ?? "split-group-none"),
    contextKey: activeGroup?.id ?? "split-group-none",
    signals: buildSplitsSignals({
      audience: isHouseholdView ? "household" : "person",
      viewId: view.id,
      viewLabel: view.label,
      people,
      group: activeGroup ? { id: activeGroup.id, name: activeGroup.name, balanceMinor: groupBalanceMinor, currency: activeGroup.currency } : null,
      activity: groupActivity,
      // The whole group, settled or not, when the page keeps settled rows on
      // the server (otherwise counted from the activity).
      facts: groupFacts ?? undefined,
      pendingMatchCount,
      settlementCheckpoints: splitsPage.settlementCheckpoints ?? [],
      today: checkInClock.today,
      // Balances stay in the group's own currency, never converted.
      formatMoney: (amountMinor) => formatService.unmaskedMoneyWithCurrency(amountMinor, activeGroup?.currency ?? "SGD")
    }),
    page: "splits",
    // Splits rotates by the current month for the selected group.
    period: checkInClock.today.slice(0, 7),
    triviaRotation: SPLITS_TRIVIA_ROTATION,
    calmLines: SPLITS_CALM_LINES,
    alsoLabel: "Also in this group",
    clock: checkInClock
  }), [activeGroup, checkInClock, groupBalanceMinor, isHouseholdView, groupActivity, groupFacts, pendingMatchCount, people, splitsPage.settlementCheckpoints, view.id, view.label]);
  const financialInsightActions = useMemo(() => pendingMatchCount ? [{
    label: `Review ${pendingMatchCount} bank ${pendingMatchCount === 1 ? "match" : "matches"}`,
    onClick: () => openMatchesView()
  }] : [], [pendingMatchCount, activeGroup?.id, defaultGroupId]);
  const settlementCheckpoints = splitsPage.settlementCheckpoints ?? [];
  const activeCheckpointStatuses = ["open", "partially_matched"];
  const activeCheckpoint = settlementCheckpoints.find((checkpoint) =>
    !checkpoint.settledAt
    && activeCheckpointStatuses.includes(checkpoint.status)
    && checkpoint.currency === (activeGroup?.currency ?? "SGD")
  );
  const paidCheckpointsAwaitingBankMatch = settlementCheckpoints.filter((checkpoint) =>
    Boolean(checkpoint.settledAt)
    && activeCheckpointStatuses.includes(checkpoint.status)
  );
  const checkpointHasOverpayment = Boolean(activeCheckpoint && activeCheckpoint.matchedAmountMinor > activeCheckpoint.amountMinor);
  const {
    expenseDialog,
    settlementDialog,
    inlineSplitDraft,
    expenseDialogSnapshot,
    settlementDialogSnapshot,
    inlineSplitDraftSnapshot,
    inlineSplitError,
    deleteTarget,
    formError,
    hasExpenseDialogChanges,
    hasSettlementDialogChanges,
    hasInlineSplitChanges,
    setExpenseDialog,
    setSettlementDialog,
    setInlineSplitDraft,
    setInlineSplitError,
    setDeleteTarget,
    setFormError,
    openExpenseEditor,
    openSettlementEditor,
    openInlineExpenseEditor,
    openInlineSettlementEditor,
    openNewExpenseDialog,
    openNewSettlementDialog,
    closeExpenseDialog,
    closeSettlementDialog,
    clearInlineSplitDraft,
    resetForViewChange,
    requestDeleteSplit,
    clearInlineSplitSnapshot
  } = useSplitEditState({ categoryOptions, people });
  // A settled split expense opens its card read-only (the phone sheet, the
  // wide dialog and the inline card alike) with the reason and Undo; once
  // the undo succeeds it is editable in place (the optimistic "undone" lock
  // stands in until the refreshed page drops the lock). A failed undo shows
  // its own message in place of the reason.
  function settledCardLock(draft, recordKey) {
    if (isHouseholdView || draft?.kind !== "expense" || !draft.id) return null;
    const state = settlementLock?.recordKey === recordKey ? settlementLock : null;
    if (state?.undone) return null;
    // A settled row came with its section, not the page; it carries its lock.
    const item = displayView.splitsPage.activity.find((candidate) => candidate.kind === "expense" && candidate.id === draft.id)
      ?? settledRows.findItem("expense", draft.id);
    const lock = splitCardLock(item, splitsPage.settlementCheckpoints ?? [], recordKey);
    return correction.decorateLock(lock && state ? { ...lock, message: state.message } : lock, draft.id);
  }
  const expenseCardKey = `expense:${expenseDialog?.id}`;
  const expenseCardLock = settledCardLock(expenseDialog, expenseCardKey);
  const inlineCardKey = `inline:${inlineSplitDraft?.kind}:${inlineSplitDraft?.id}`;
  const inlineCardLock = settledCardLock(inlineSplitDraft, inlineCardKey);
  // A settled card that opens is asked about once: does the check-up flag it?
  const openSettledCardId = (expenseCardLock && expenseDialog?.id) || (inlineCardLock && inlineSplitDraft?.id) || "";
  const watchSettledCard = correction.watchCard;
  useEffect(() => {
    watchSettledCard(openSettledCardId);
  }, [openSettledCardId, watchSettledCard]);
  // The optimistic overlay alone is not counted: it can outlive a failed
  // refresh, and isRefreshingDerived already covers the in-flight window.
  // Back from Ask after the receipt button opened it: the scroll comes back
  // (the group is in the URL; docs/flows/ask-flow.md "Back to where you were").
  useAskReturn({ from: "splits", ready: Boolean(view.splitsPage) });
  useRouteWorkReport({
    busy: Boolean(archiveDialog)
      || showHistory
      || Boolean(groupDialog)
      || isSubmitting
      || Boolean(splitNoteSyncPrompt)
      || isSyncingSplitNote
      || Boolean(splitCategorySyncPrompt)
      || isSyncingSplitCategory
      || isRefreshingDerived
      || isCheckpointing
      || Boolean(expenseDialog)
      || Boolean(settlementDialog)
      || Boolean(inlineSplitDraft)
      || Boolean(deleteTarget)
  });

  useEffect(() => {
    refreshGuardRef.current = refreshGuardRef.current ?? createSplitRefreshGuard();
    latestSplitsPageRef.current = splitsPage;
  }, [splitsPage]);

  useEffect(() => {
    // Keep the URL explicit once the default group is known so refreshes and
    // deep links reopen the same split workspace.
    if (selectedGroupParam || selectedMode === "matches" || selectedGroupId === defaultGroupId) {
      return;
    }

    updateSplitView({ groupId: selectedGroupId, mode: "entries" });
  }, [defaultGroupId, selectedGroupId, selectedGroupParam, selectedMode]);

  // Remember the open group per viewer for the next visit.
  useEffect(() => {
    if (selectedMode !== "matches" && activeGroup?.id) {
      writeLastGroupId(view.id, activeGroup.id);
    }
  }, [activeGroup?.id, selectedMode, view.id]);

  useEffect(() => {
    setDismissedMatchIds([]);
    setShowBreakdown(false);
    setOptimisticSplitsPage(null);
    setIsRefreshingDerived(false);
    refreshGuardRef.current = createSplitRefreshGuard();
    resetForViewChange();
    setArchiveDialog(null);
    setOpenSettlementIds([]);
  }, [resetForViewChange, splitsPage.month, view.id]);

  useEffect(() => {
    if (!splitEditorInSheet) {
      return;
    }

    clearInlineSplitDraft();
  }, [clearInlineSplitDraft, splitEditorInSheet]);

  useEffect(() => {
    const targetSplitExpenseId = searchParams.get("editing_split_expense");
    if (!targetSplitExpenseId) {
      return;
    }

    // A settled expense is not in the page: its section is read first
    // (once per link), then opened, and the card opens from its rows.
    const settledTarget = settledDeepLink?.recordId === targetSplitExpenseId ? settledDeepLink.section : null;
    const targetExpense = splitsPage.activity.find((item) => (
      item.kind === "expense" && item.id === targetSplitExpenseId && !item.isArchived
    )) ?? settledTarget?.items.find((item) => item.kind === "expense" && item.id === targetSplitExpenseId);
    if (!targetExpense) {
      if (settledDeepLink?.recordId !== targetSplitExpenseId && splitsPage.settledSections?.length && deepLinkReadRef.current !== targetSplitExpenseId) {
        deepLinkReadRef.current = targetSplitExpenseId;
        void loadSettledRecordSection(queryClient, requiredQuery, { viewId: view.id, recordId: targetSplitExpenseId })
          .then((section) => setSettledDeepLink({ recordId: targetSplitExpenseId, section }));
      }
      return;
    }
    if (settledTarget) {
      setOpenSettlementIds((current) => (current.includes(settledTarget.checkpointId) ? current : [...current, settledTarget.checkpointId]));
    }

    const targetGroupId = targetExpense.groupId ?? "split-group-none";
    if (selectedMode !== "entries" || selectedGroupId !== targetGroupId) {
      updateSplitView({ groupId: targetGroupId, mode: "entries" });
      return;
    }

    // A wide screen opens the card in the list (like an Entries link does);
    // a phone, the household view and the archive open the sheet or dialog.
    if ((expenseDialog?.id ?? inlineSplitDraft?.id) === targetSplitExpenseId) {
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete("editing_split_expense");
        return next;
      }, { replace: true });
      return;
    }

    if (isHouseholdView || splitEditorInSheet) {
      returnToSplitIdRef.current = targetSplitExpenseId;
      openExpenseEditor(targetExpense);
    } else {
      openInlineExpenseEditor(targetExpense);
    }
  }, [
    expenseDialog?.id,
    inlineSplitDraft?.id,
    searchParams,
    selectedGroupId,
    selectedMode,
    setSearchParams,
    settledDeepLink,
    splitsPage.activity,
    splitsPage.settledSections
  ]);

  // The Ask page's "Edit in form" (?split_action=add-expense) opens the
  // usual new expense dialog for the open group, once, when the page (and
  // so the group) is there, filled in with what Ask's card drafted (history
  // state, ask-split-form-handoff.js; unsaved until the form's Save). The
  // effect runs on the link and the page's arrival only: the group, the
  // hand-off and the opener are read from a ref, so a render that rebuilds
  // them cannot open the dialog again before the router drops the
  // parameter, and dropping it (a replace) drops the hand-off with it.
  const splitAction = searchParams.get("split_action");
  const isSplitsPageReady = Boolean(view.splitsPage);
  const addExpenseLinkRef = useRef(null);
  const askSplitDraft = location.state?.[ASK_SPLIT_DRAFT_STATE_KEY];
  addExpenseLinkRef.current = () => {
    if (!isHouseholdView) {
      openNewExpenseDialog({ activeGroup, view, askDraft: readAskSplitFormDraft(askSplitDraft) });
    }
  };
  useEffect(() => {
    if (splitAction !== "add-expense" || !isSplitsPageReady) {
      return;
    }
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("split_action");
      return next;
    }, { replace: true });
    addExpenseLinkRef.current?.();
  }, [isSplitsPageReady, setSearchParams, splitAction]);

  function scrollBackToSplitCard(splitExpenseId) {
    if (!splitExpenseId || typeof window === "undefined") {
      return;
    }

    window.requestAnimationFrame(() => {
      const element = document.getElementById(splitActivityDomId("expense", splitExpenseId));
      if (!element) {
        return;
      }

      element.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }

  // A modal dialog without a trigger button drops focus on close. Give it
  // back to the split's row, so keyboard focus continues from where the card
  // was opened (a deleted split has no row left, and focus stays put).
  function returnFocusToSplitRow(event) {
    event.preventDefault();
    const splitId = closedSplitIdRef.current;
    closedSplitIdRef.current = "";
    if (splitId) {
      document.getElementById(splitActivityDomId("expense", splitId))?.focus({ preventScroll: true });
    }
  }

  // How the settled sections' rows and the settled search are loading, and
  // their Try again (splits-activity-section.jsx shows them).
  const settledLoading = {
    onRetry: (checkpointId) => void settledRows.loadSection(checkpointId),
    onPrefetch: settledRows.prefetchSection,
    searchStatus: settledRows.search.status,
    onRetrySearch: () => void settledRows.retrySearch()
  };

  function toggleSettlementSection(checkpointId) {
    setOpenSettlementIds((current) => (current.includes(checkpointId)
      ? current.filter((id) => id !== checkpointId)
      : [...current, checkpointId]));
  }

  function settledSectionElement(checkpointId) {
    return [...document.querySelectorAll("[data-settlement-section]")]
      .find((element) => element.getAttribute("data-settlement-section") === checkpointId) ?? null;
  }

  // Opens a settlement's collapsed section, then scrolls once its rows are
  // drawn (they load when it opens and render only while it is open).
  function revealSettlementSection(checkpointId, target) {
    if (!checkpointId || typeof window === "undefined") {
      return;
    }
    setOpenSettlementIds((current) => (current.includes(checkpointId) ? current : [...current, checkpointId]));
    setPendingSectionScroll({ checkpointId, target });
  }

  // The waiting scroll runs when the section's rows are on screen (or it
  // failed to load: then to the section, so its Try again is in view).
  const pendingSectionStatus = pendingSectionScroll
    ? settledSections.find((section) => section.checkpointId === pendingSectionScroll.checkpointId)?.status ?? "missing"
    : null;
  useEffect(() => {
    if (!pendingSectionScroll || pendingSectionStatus === "loading" || pendingSectionStatus === "idle") {
      return;
    }
    const { checkpointId, target } = pendingSectionScroll;
    setPendingSectionScroll(null);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const section = settledSectionElement(checkpointId);
      const firstRow = target === "first-row" && pendingSectionStatus === "ready" ? section?.querySelector(".split-activity-card") : null;
      (firstRow ?? section)?.scrollIntoView({ block: firstRow ? "center" : "start", behavior: "smooth" });
    }));
  }, [pendingSectionScroll, pendingSectionStatus]);

  function openSettlementFromArchive(checkpointId) {
    setArchiveDialog(null);
    revealSettlementSection(checkpointId, "section");
  }

  // View included activity: the simplified settlement's first row in this
  // group (its records sit in its collapsed section).
  function scrollToSettlementActivity(checkpoint = activeCheckpoint) {
    if (checkpoint?.id && settledSections.some((section) => section.checkpointId === checkpoint.id)) {
      revealSettlementSection(checkpoint.id, "first-row");
    }
  }

  function closeExpenseDialogAndReturn() {
    const returnToSplitId = returnToSplitIdRef.current || expenseDialog?.id || "";
    closedSplitIdRef.current = returnToSplitId;
    closeExpenseDialog();
    returnToSplitIdRef.current = "";
    scrollBackToSplitCard(returnToSplitId);
  }

  function updateSplitView(patch) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (patch.groupId) {
        next.set("split_group", patch.groupId);
      }
      if (patch.mode) {
        next.set("split_mode", patch.mode);
      }
      return next;
    });
  }

  function openCreateGroupDialog() {
    setFormError("");
    setGroupDialog({ name: "", currency: "SGD", expenseSource: "mixed" });
  }

  function updateSplitSearch(value) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      const normalizedValue = String(value ?? "").trim();
      if (normalizedValue) {
        next.set("split_search", normalizedValue);
      } else {
        next.delete("split_search");
      }
      return next;
    }, { replace: true });
  }

  function openArchiveList() {
    setArchiveUndoError("");
    setArchiveDialog({ batchId: null });
  }

  function openArchivedBatch(batchId) {
    setArchiveUndoError("");
    setArchiveDialog({ batchId });
  }

  // Undo settle-up from a settled batch: its activity, the settle-up
  // included, is open again and counts in the group balance.
  async function undoArchivedSettleUp(batchId) {
    if (!batchId || isCheckpointing) return;
    setArchiveUndoError("");
    setIsCheckpointing(true);
    try {
      await requestSettlementLockUndo({ batchId });
      setArchiveDialog(null);
      setCheckpointError("");
      setCheckpointNotice("Settle-up undone. Its activity is open again.");
      refreshAfterSplitMutation({ broadcast: true });
    } catch (error) {
      setArchiveUndoError(error instanceof Error ? error.message : "Failed to undo the settle-up.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  function applyOptimisticSplitsPage(updatePage) {
    setOptimisticSplitsPage((currentPage) => updatePage(currentPage ?? latestSplitsPageRef.current));
  }

  function refreshAfterSplitMutation(options) {
    // Split saves update the local activity list immediately, then ask the
    // server to recompute any downstream data that depends on ledger ownership
    // or linked entries. The generation guard prevents older refreshes from
    // clobbering newer optimistic edits.
    const refreshGeneration = refreshGuardRef.current?.next() ?? 1;
    setIsRefreshingDerived(true);

    // A failed refresh keeps the optimistic page and raises the shell's
    // refresh notice, whose retry runs this again.
    void runBackgroundRefresh(
      () => onRefresh(options).then(() => {
        if (refreshGuardRef.current?.isCurrent(refreshGeneration)) {
          setOptimisticSplitsPage(null);
        }
      }),
      () => refreshAfterSplitMutation(options)
    )
      .finally(() => {
        if (refreshGuardRef.current?.isCurrent(refreshGeneration)) {
          setIsRefreshingDerived(false);
        }
      });
  }

  function buildSplitNoteSyncPrompt(draft, snapshot) {
    if (!draft?.linkedTransactionId || !snapshot) {
      return null;
    }

    const previousNote = snapshot.note ?? "";
    const nextNote = draft.note ?? "";
    const linkedNote = draft.linkedTransactionNote ?? "";
    if (previousNote === nextNote || linkedNote === nextNote) {
      return null;
    }

    return {
      draftKind: draft.kind,
      editedValue: nextNote,
      connectedValue: linkedNote,
      editedLabel: draft.kind === "settlement" ? "Split settlement note being saved" : "Split expense note being saved",
      connectedLabel: "Connected ledger entry current note",
      description: "This split is connected to a ledger entry. Apply the same note to the ledger entry too?"
    };
  }

  function buildSplitCategorySyncPrompt(draft, snapshot) {
    if (draft?.kind !== "expense" || !draft.linkedTransactionId || !snapshot) {
      return null;
    }

    const previousCategory = snapshot.categoryName ?? "";
    const nextCategory = draft.categoryName ?? "";
    const linkedCategory = draft.linkedTransactionCategoryName ?? "";
    if (!nextCategory || previousCategory === nextCategory || linkedCategory === nextCategory) {
      return null;
    }

    return {
      draftKind: draft.kind,
      categoryName: nextCategory,
      editedValue: nextCategory,
      connectedValue: linkedCategory || previousCategory,
      title: "Update connected entry category?",
      editedLabel: "Split category being saved",
      connectedLabel: "Connected ledger entry current category",
      description: `This split expense changed category from ${previousCategory || "Unassigned"} to ${nextCategory}. Apply the same category to the connected ledger entry too?`,
      helpText: "Choose \"Update both\" when the ledger entry and split expense describe the same real-world item. Choose \"Save only this\" when the ledger entry should keep a different category.",
      valueFormatter: (value) => value || "Unassigned"
    };
  }

  function requestSplitCategorySync(draft, snapshot, saveKind) {
    const prompt = buildSplitCategorySyncPrompt(draft, snapshot);
    if (!prompt) {
      return false;
    }

    setSplitCategorySyncPrompt({
      ...prompt,
      saveKind
    });
    return true;
  }

  function requestSplitNoteSync(draft, snapshot, saveKind) {
    const prompt = buildSplitNoteSyncPrompt(draft, snapshot);
    if (!prompt) {
      return false;
    }

    setSplitNoteSyncPrompt({
      ...prompt,
      saveKind
    });
    return true;
  }

  async function saveGroup() {
    if (!groupDialog?.name?.trim()) {
      setFormError("Group name is required.");
      return;
    }

    setFormError("");
    setIsSubmitting(true);
    try {
      const data = await createSplitGroup(groupDialog);
      await onRefresh({ refreshShell: true, broadcast: true });
      setGroupDialog(null);
      updateSplitView({ groupId: data.groupId, mode: "entries" });
    } catch (error) {
      setFormError(error.message);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function saveExpense({ syncLinkedNote = false, syncLinkedCategory = false } = {}) {
    const draft = expenseDialog;
    const validationError = validateSplitExpenseDraft(expenseDialog);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setFormError("");
    setSettlementLock(null);
    setIsSubmitting(true);
    try {
      const response = await saveSplitExpense(draft);
      applyOptimisticSplitsPage((currentPage) => {
        // Keep the timeline snappy by inserting/updating the optimistic card
        // immediately. The later refresh fills in canonical balances and any
        // ledger-coupled recalculations.
        const existingItem = currentPage.activity.find((item) => item.kind === "expense" && item.id === (draft?.id ?? response.splitExpenseId));
        return {
          ...currentPage,
          activity: upsertOptimisticSplitActivity(currentPage.activity, buildOptimisticExpenseActivityItem({
            draft,
            splitExpenseId: response.splitExpenseId,
            viewId: view.id,
            people,
            groupOptions,
            existingItem
          }))
        };
      });
      if (syncLinkedNote && draft?.linkedTransactionId) {
        await updateLinkedEntryNote({
          entryId: draft.linkedTransactionId,
          note: draft.note ?? ""
        });
      }
      if (syncLinkedCategory && draft?.linkedTransactionId) {
        await updateLinkedEntryCategory({
          entryId: draft.linkedTransactionId,
          categoryName: draft.categoryName
        });
      }
      closeExpenseDialogAndReturn();
      refreshAfterSplitMutation(buildLinkedSplitRefreshOptions(draft?.linkedTransactionId));
      return true;
    } catch (error) {
      setFormError(error.message);
      setSettlementLock(readSettlementLock(error, `expense:${draft?.id}`));
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function saveSettlement({ syncLinkedNote = false } = {}) {
    const draft = settlementDialog;
    const validationError = validateSplitSettlementDraft(settlementDialog);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setFormError("");
    setSettlementLock(null);
    setIsSubmitting(true);
    try {
      const response = await saveSplitSettlement(draft);
      applyOptimisticSplitsPage((currentPage) => {
        const existingItem = currentPage.activity.find((item) => item.kind === "settlement" && item.id === (draft?.id ?? response.settlementId));
        return {
          ...currentPage,
          activity: upsertOptimisticSplitActivity(currentPage.activity, buildOptimisticSettlementActivityItem({
            draft,
            settlementId: response.settlementId,
            viewId: view.id,
            people,
            groupOptions,
            existingItem
          }))
        };
      });
      if (syncLinkedNote && draft?.linkedTransactionId) {
        await updateLinkedEntryNote({
          entryId: draft.linkedTransactionId,
          note: draft.note ?? ""
        });
      }
      closeSettlementDialog();
      refreshAfterSplitMutation(buildLinkedSplitRefreshOptions(draft?.linkedTransactionId));
      return true;
    } catch (error) {
      setFormError(error.message);
      setSettlementLock(readSettlementLock(error, `settlement:${draft?.id}`));
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function confirmMatch(match) {
    setIsSubmitting(true);
    try {
      await linkSplitMatch(match);
      // Matching changes both the split record and, for expenses, the way the
      // linked ledger row should appear elsewhere in the app.
      applyOptimisticSplitsPage((currentPage) => applyOptimisticSplitMatch(currentPage, match));
      refreshAfterSplitMutation(buildLinkedSplitRefreshOptions(match.transactionId));
    } finally {
      setIsSubmitting(false);
    }
  }

  // The inline editor on a wide screen: the split expense card, or the
  // settlement form.
  async function saveInlineSplit({ syncLinkedNote = false, syncLinkedCategory = false } = {}) {
    if (!inlineSplitDraft) {
      return;
    }

    const draft = inlineSplitDraft;
    const validationError = inlineSplitDraft.kind === "expense"
      ? validateSplitExpenseDraft(inlineSplitDraft)
      : validateSplitSettlementDraft(inlineSplitDraft);
    if (validationError) {
      setInlineSplitError(validationError);
      return;
    }

    setInlineSplitError("");
    setSettlementLock(null);
    setIsSubmitting(true);
    try {
      if (draft.kind === "expense") {
        const response = await saveSplitExpense(draft);
        applyOptimisticSplitsPage((currentPage) => {
          const existingItem = currentPage.activity.find((item) => item.kind === "expense" && item.id === (draft.id ?? response.splitExpenseId));
          return {
            ...currentPage,
            activity: upsertOptimisticSplitActivity(currentPage.activity, buildOptimisticExpenseActivityItem({
              draft,
              splitExpenseId: response.splitExpenseId,
              viewId: view.id,
              people,
              groupOptions,
              existingItem
            }))
          };
        });
      } else {
        const response = await saveSplitSettlement(draft);
        applyOptimisticSplitsPage((currentPage) => {
          const existingItem = currentPage.activity.find((item) => item.kind === "settlement" && item.id === (draft.id ?? response.settlementId));
          return {
            ...currentPage,
            activity: upsertOptimisticSplitActivity(currentPage.activity, buildOptimisticSettlementActivityItem({
              draft,
              settlementId: response.settlementId,
              viewId: view.id,
              people,
              groupOptions,
              existingItem
            }))
          };
        });
      }
      if (syncLinkedNote && draft.linkedTransactionId) {
        await updateLinkedEntryNote({
          entryId: draft.linkedTransactionId,
          note: draft.note ?? ""
        });
      }
      if (syncLinkedCategory && draft.kind === "expense" && draft.linkedTransactionId) {
        await updateLinkedEntryCategory({
          entryId: draft.linkedTransactionId,
          categoryName: draft.categoryName
        });
      }
      clearInlineSplitDraft();
      refreshAfterSplitMutation(
        draft.linkedTransactionId
          ? buildLinkedSplitRefreshOptions(draft.linkedTransactionId)
          : { broadcast: true }
      );
      return true;
    } catch (error) {
      setInlineSplitError(error.message);
      setSettlementLock(readSettlementLock(error, `inline:${draft.kind}:${draft.id}`));
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  function requestSaveExpense() {
    if (requestSplitCategorySync(expenseDialog, expenseDialogSnapshot, "expense-dialog")) {
      return;
    }

    if (requestSplitNoteSync(expenseDialog, expenseDialogSnapshot, "expense-dialog")) {
      return;
    }

    void saveExpense();
  }

  function requestSaveSettlement() {
    if (requestSplitNoteSync(settlementDialog, settlementDialogSnapshot, "settlement-dialog")) {
      return;
    }

    void saveSettlement();
  }

  function requestSaveInlineSplit() {
    if (requestSplitCategorySync(inlineSplitDraft, inlineSplitDraftSnapshot, "inline-split")) {
      return;
    }

    if (requestSplitNoteSync(inlineSplitDraft, inlineSplitDraftSnapshot, "inline-split")) {
      return;
    }

    void saveInlineSplit();
  }

  async function confirmSplitNoteSync({ updateLinked }) {
    const prompt = splitNoteSyncPrompt;
    if (!prompt) {
      return;
    }

    setIsSyncingSplitNote(true);
    setSplitNoteSyncPrompt((current) => current ? { ...current, error: "" } : current);
    try {
      let saved = false;
      if (prompt.saveKind === "expense-dialog") {
        saved = await saveExpense({ syncLinkedNote: updateLinked });
      } else if (prompt.saveKind === "settlement-dialog") {
        saved = await saveSettlement({ syncLinkedNote: updateLinked });
      } else {
        saved = await saveInlineSplit({ syncLinkedNote: updateLinked });
      }
      if (!saved) {
        return;
      }
      setSplitNoteSyncPrompt(null);
    } catch (error) {
      setSplitNoteSyncPrompt((current) => current
        ? { ...current, error: error instanceof Error ? error.message : "Failed to update connected note." }
        : current);
    } finally {
      setIsSyncingSplitNote(false);
    }
  }

  async function confirmSplitCategorySync({ updateLinked }) {
    const prompt = splitCategorySyncPrompt;
    if (!prompt) {
      return;
    }

    setIsSyncingSplitCategory(true);
    setSplitCategorySyncPrompt((current) => current ? { ...current, error: "" } : current);
    try {
      const saved = prompt.saveKind === "expense-dialog"
        ? await saveExpense({ syncLinkedCategory: updateLinked })
        : await saveInlineSplit({ syncLinkedCategory: updateLinked });
      if (!saved) {
        return;
      }
      setSplitCategorySyncPrompt(null);
    } catch (error) {
      setSplitCategorySyncPrompt((current) => current
        ? { ...current, error: error instanceof Error ? error.message : "Failed to update connected entry category." }
        : current);
    } finally {
      setIsSyncingSplitCategory(false);
    }
  }

  function openLinkedEntry(item) {
    if (!item.linkedTransactionId) {
      return;
    }

    const params = new URLSearchParams({
      view: view.id,
      month: item.date?.slice(0, 7) ?? splitsPage.month,
      entries_scope: searchParams.get("scope") ?? "direct_plus_shared",
      editing_entry: item.linkedTransactionId
    });
    navigate({
      pathname: "/entries",
      search: `?${params.toString()}`
    });
  }

  function handleCheckInAction(action) {
    if (action.id === "settle-group" && activeGroup) {
      openNewSettlementDialog({ activeGroup, groupBalanceMinor, viewId: view.id });
    } else if (action.id === "review-matches") {
      openMatchesView();
    } else if (action.id === "show-entries" && action.entryIds?.length) {
      navigate(entriesLocationForAction(`?${new URLSearchParams({ view: view.id, entries_scope: searchParams.get("scope") ?? "direct_plus_shared" })}`, action));
    }
  }

  function openMatchesView() {
    updateSplitView({ groupId: activeGroup?.id ?? defaultGroupId, mode: "matches" });
  }

  function openActiveGroupView() {
    updateSplitView({ groupId: activeGroup?.id ?? defaultGroupId, mode: "entries" });
  }

  async function simplifySettlement() {
    if (isHouseholdView || isCheckpointing) return;
    setCheckpointError("");
    setIsCheckpointing(true);
    try {
      await createSettlementCheckpoint({
        viewerPersonId: view.id,
        date: todayInAppTimeZone(),
        note: "Simplified settlement",
        currency: activeGroup?.currency
      });
      refreshAfterSplitMutation({ broadcast: true });
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : "Failed to simplify settlement.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  async function restoreSplitHistoryItem(item) {
    setHistoryError("");
    setIsSubmitting(true);
    try {
      await restoreSplitRecord({ recordKind: item.recordKind, recordId: item.recordId });
      setShowHistory(false);
      // A restored expense may link its entry again, which changes Entries
      // and person-view totals; history items do not say whether it has one.
      const mayRelinkEntry = item.recordKind === "expense";
      onRefresh({
        broadcast: true,
        invalidateEntries: mayRelinkEntry,
        invalidateMonth: mayRelinkEntry,
        invalidateSummary: mayRelinkEntry
      });
    } catch (error) {
      // The history dialog stays open, so show the refusal inside it. Another
      // tab may already have restored the record; refresh so the list catches up.
      setHistoryError(error instanceof Error ? error.message : "Failed to restore split.");
      void onRefresh();
    } finally {
      setIsSubmitting(false);
    }
  }

  async function reopenSettlement() {
    if (!activeCheckpoint || isCheckpointing) return;
    setCheckpointError("");
    setCheckpointNotice("");
    setIsCheckpointing(true);
    try {
      await reopenSettlementCheckpoint(activeCheckpoint.id);
      setCheckpointNotice("Simplified settlement undone. Its included activity is open again.");
      refreshAfterSplitMutation({ broadcast: true });
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : "Failed to reopen settlement.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  async function markCheckpointPaid(checkpoint) {
    if (!checkpoint || isCheckpointing) return;
    setCheckpointError("");
    setCheckpointNotice("");
    setIsCheckpointing(true);
    try {
      await markSettlementCheckpointPaid(checkpoint.id);
      setCheckpointMatchTargetId(null);
      setCheckpointTransferId("");
      setCheckpointNotice("Marked paid. It is now in Settled, awaiting bank match until you link the transfer.");
      refreshAfterSplitMutation({ broadcast: true });
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : "Failed to mark settlement paid.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  async function undoCheckpointPaid(checkpoint) {
    if (!checkpoint || isCheckpointing) return;
    setCheckpointError("");
    setCheckpointNotice("");
    setIsCheckpointing(true);
    try {
      await undoSettlementCheckpointPaid(checkpoint.id);
      setCheckpointMatchTargetId(null);
      setCheckpointTransferId("");
      setCheckpointNotice("Payment confirmation undone. The settlement is active again.");
      refreshAfterSplitMutation({ broadcast: true });
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : "Failed to undo paid settlement.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  async function matchCheckpoint(checkpoint) {
    if (!checkpoint || !checkpointTransferId || isCheckpointing) return;
    setCheckpointError("");
    setCheckpointNotice("");
    setIsCheckpointing(true);
    try {
      const selectedTransfer = (view.monthPage?.entries ?? []).find((entry) => entry.id === checkpointTransferId);
      const fxRateBasisPoints = selectedTransfer && selectedTransfer.currency !== checkpoint.currency
        ? Math.round(Number(checkpointFxRateInput || 0) * 10000)
        : 10000;
      await matchSettlementCheckpoint({ checkpointId: checkpoint.id, transactionId: checkpointTransferId, fxRateBasisPoints });
      setCheckpointTransferId("");
      setCheckpointFxRateInput("1");
      setCheckpointMatchTargetId(null);
      setCheckpointNotice("Bank transfer matched to the settlement.");
      refreshAfterSplitMutation({ broadcast: true, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : "Failed to match settlement.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  async function unmatchCheckpoint(checkpoint, transactionId) {
    if (!checkpoint || isCheckpointing) return;
    setCheckpointError("");
    setCheckpointNotice("");
    setIsCheckpointing(true);
    try {
      await unmatchSettlementCheckpoint({ checkpointId: checkpoint.id, transactionId });
      setCheckpointNotice("Bank transfer removed from the settlement.");
      refreshAfterSplitMutation({ broadcast: true, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
    } catch (error) {
      setCheckpointError(error instanceof Error ? error.message : "Failed to remove settlement transfer.");
    } finally {
      setIsCheckpointing(false);
    }
  }

  // The new look deletes at once and offers Undo (owner-approved mock, "no
  // confirm · undo instead"): a split row is archived to Splits activity
  // history, and Undo restores that same record through the history's
  // Restore command. A refusal (a settle-up holds it) opens the dialog
  // with the reason and its own Undo of the settle-up, as before.
  async function deleteSplitWithUndo(target) {
    setFormError("");
    setInlineSplitError("");
    const deleted = await confirmDeleteSplit(target);
    if (!deleted) {
      setDeleteTarget(target);
      return;
    }
    const name = target.description || target.note || undoBarCopy.thisSplit;
    undoBar.show({
      key: `split-deleted:${target.kind}:${target.id}`,
      message: undoBarCopy.deletedSplit(name),
      actionLabel: undoBarCopy.undo,
      doneMessage: undoBarCopy.restoredSplit(name),
      action: async () => {
        try {
          await restoreSplitRecord({ recordKind: target.kind === "expense" ? "expense" : "settlement", recordId: target.id });
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        const relinks = target.kind === "expense" && Boolean(target.linkedTransactionId);
        refreshAfterSplitMutation({ broadcast: true, invalidateEntries: relinks, invalidateMonth: relinks, invalidateSummary: relinks });
        return { ok: true };
      }
    });
  }
  const requestDeleteSplitHere = newLook ? (target) => void deleteSplitWithUndo(target) : requestDeleteSplit;

  // `target`: the row to delete now (the new look's undo path); the dialog's
  // own target otherwise. Answers whether it was deleted.
  async function confirmDeleteSplit(target = deleteTarget) {
    const deleteTarget = target;
    if (!deleteTarget) {
      return false;
    }

    setFormError("");
    setInlineSplitError("");
    setSettlementLock(null);
    setIsSubmitting(true);
    try {
      const deletedSplitKey = `${deleteTarget.kind}:${deleteTarget.id}`;
      if (deleteTarget.kind === "expense") {
        await deleteSplitExpense(deleteTarget.id);
      } else {
        await deleteSplitSettlement(deleteTarget.id);
      }
      applyOptimisticSplitsPage((currentPage) => ({
        ...currentPage,
        activity: removeOptimisticSplitActivity(currentPage.activity, deleteTarget),
        matches: currentPage.matches.filter((item) => item.splitRecordId !== deleteTarget.id)
      }));
      setDeleteTarget(null);
      if (`${inlineSplitDraft?.kind}:${inlineSplitDraft?.id}` === deletedSplitKey) {
        clearInlineSplitSnapshot();
        setInlineSplitError("");
        setInlineSplitDraft(null);
      }
      // Delete from the open card: the card closes with the split gone, not
      // left open on a deleted row.
      if (deleteTarget.kind === "expense" && expenseDialog?.id === deleteTarget.id) {
        closeExpenseDialogAndReturn();
      } else if (deleteTarget.kind === "settlement" && settlementDialog?.id === deleteTarget.id) {
        closeSettlementDialog();
      }
      refreshAfterSplitMutation({
        broadcast: true,
        invalidateEntries: Boolean(deleteTarget.linkedTransactionId),
        invalidateMonth: Boolean(deleteTarget.linkedTransactionId),
        invalidateSummary: Boolean(deleteTarget.linkedTransactionId)
      });
      return true;
    } catch (error) {
      setFormError(error.message);
      setSettlementLock(readSettlementLock(error, `delete:${deleteTarget.kind}:${deleteTarget.id}`));
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  // Undo the simplification (whatever its state: open, paid, bank matched or
  // offset) or the group settle-up that refused a save or delete. The form
  // stays open with the person's change, so saving again applies it to the
  // now open activity.
  async function undoSettlementLock(cardLock = null) {
    const lock = cardLock ?? settlementLock;
    if (!lock || isCheckpointing) return;
    setIsCheckpointing(true);
    try {
      await requestSettlementLockUndo(lock);
      setFormError("");
      setInlineSplitError("");
      setSettlementLock({ ...lock, undone: true });
      // The reopened batch leaves the archive, so the archive behind the
      // editor closes; the activity is back in the group's list.
      if (lock.batchId) setArchiveDialog(null);
      refreshAfterSplitMutation({ broadcast: true });
    } catch (error) {
      setSettlementLock({ ...lock, message: error instanceof Error ? error.message : settlementLockUndoRequest(lock).failure });
    } finally {
      setIsCheckpointing(false);
    }
  }

  // The lock notice belongs to the form that was refused, and only while its
  // error (or the undo confirmation) is still showing.
  function settlementLockFor(recordKey, error) {
    if (!settlementLock || settlementLock.recordKey !== recordKey) return null;
    return settlementLock.undone || error === settlementLock.message ? settlementLock : null;
  }

  // The page head's links (a wide screen): the bank-match review and Simplify
  // settlement. Settle up, History and + Add expense are on the lead card;
  // on a phone the head is hidden and Simplify settlement joins the lead's
  // actions instead.
  function renderSplitActions(className) {
    return (
      <div className={className}>
        {/* Review matches opens from the "Things to check" card in the list;
            the head only offers the way back. */}
        {selectedMode === "matches" ? (
          <button type="button" className="split-matches-link is-active" onClick={openActiveGroupView}>
            {splitsMessages.backToGroup}
          </button>
        ) : null}
        {!isHouseholdView && selectedMode !== "matches" && !activeCheckpoint ? (
          <button type="button" className="subtle-action split-simplify-action" onClick={() => void simplifySettlement()} disabled={isCheckpointing}>
            {isCheckpointing ? "Simplifying..." : "Simplify settlement"}
          </button>
        ) : null}
      </div>
    );
  }

  const splitSearchControl = (
    <SearchFilterInput
      className="splits-search"
      label={messages.common.search}
      value={splitSearchQuery}
      placeholder={activeGroup ? splitsLeadCopy.searchGroup(activeGroup.name) : splitsMessages.searchPlaceholder}
      suggestions={searchSuggestions}
      listId="splits-search-suggestions"
      onChange={updateSplitSearch}
    />
  );
  const leadControls = {
    canSettle: Boolean(activeGroup) && groupBalanceMinor !== 0,
    showSimplify: useMobileSplitSheet && !isHouseholdView && !activeCheckpoint,
    showAddExpense: !useMobileSplitSheet,
    isCheckpointing,
    onSettle: () => openNewSettlementDialog({ activeGroup, groupBalanceMinor, viewId: view.id }),
    onSimplify: () => void simplifySettlement()
  };
  const formatCheckpointMoney = (amountMinor, currency) => formatService.moneyWithCurrency(amountMinor, currency ?? "SGD");
  const selectedCheckpointForMatching = settlementCheckpoints.find((checkpoint) => checkpoint.id === checkpointMatchTargetId);
  const renderCheckpointTransfers = (checkpoint) => checkpoint.matchedTransfers?.length ? (
    <div className="split-checkpoint-transfers" aria-label="Matched transfers">
      {checkpoint.matchedTransfers.map((transfer) => (
        <div className="split-checkpoint-transfer" key={transfer.transactionId}>
          <span>{transfer.description} · {formatCheckpointMoney(transfer.ledgerAmountMinor ?? transfer.amountMinor, transfer.currency)}{transfer.currency !== checkpoint.currency ? ` · ${formatCheckpointMoney(transfer.amountMinor, checkpoint.currency)}` : ""}</span>
          <button type="button" className="subtle-action" onClick={() => void unmatchCheckpoint(checkpoint, transfer.transactionId)} disabled={isCheckpointing}>Remove</button>
        </div>
      ))}
    </div>
  ) : null;
  const renderCheckpointMatchControls = (checkpoint, { collapsed = false } = {}) => {
    const isExpanded = !collapsed || selectedCheckpointForMatching?.id === checkpoint.id;
    const availableTransfers = (view.monthPage?.entries ?? []).filter((entry) => (
      entry.entryType === "transfer" && !(checkpoint.matchedTransfers ?? []).some((transfer) => transfer.transactionId === entry.id)
    ));
    if (!isExpanded) {
      return (
        <button type="button" className={collapsed ? "subtle-action split-settlement-follow-up-match-action" : "subtle-action"} onClick={() => {
          setCheckpointMatchTargetId(checkpoint.id);
          setCheckpointTransferId("");
          setCheckpointFxRateInput("1");
        }} disabled={isCheckpointing}>Match bank transfer</button>
      );
    }
    return (
      <div className="split-checkpoint-actions">
        <select aria-label={`Transfer to match ${checkpoint.fromPersonName} to ${checkpoint.toPersonName}`} value={checkpointTransferId} onChange={(event) => setCheckpointTransferId(event.target.value)}>
          <option value="">Match a transfer...</option>
          {availableTransfers.map((entry) => (
            <option key={entry.id} value={entry.id}>{entry.description} · {formatCheckpointMoney(entry.amountMinor, entry.currency ?? "SGD")}</option>
          ))}
        </select>
        {(view.monthPage?.entries ?? []).find((entry) => entry.id === checkpointTransferId)?.currency !== checkpoint.currency && checkpointTransferId ? (
          <input aria-label={`FX rate from ${(view.monthPage?.entries ?? []).find((entry) => entry.id === checkpointTransferId)?.currency ?? "ledger currency"} to ${checkpoint.currency}`} inputMode="decimal" type="number" min="0.000001" step="0.000001" value={checkpointFxRateInput} onChange={(event) => setCheckpointFxRateInput(event.target.value)} />
        ) : null}
        <button type="button" className="subtle-action" onClick={() => void matchCheckpoint(checkpoint)} disabled={!checkpointTransferId || isCheckpointing}>Match transfer</button>
        {collapsed ? <button type="button" className="subtle-action" onClick={() => setCheckpointMatchTargetId(null)} disabled={isCheckpointing}>Hide</button> : null}
        {!availableTransfers.length ? <small className="split-checkpoint-match-hint">No transfers in this month yet. When the bank posts it, return here with that month selected.</small> : null}
      </div>
    );
  };
  const splitSettlementStatus = activeCheckpoint ? (
    <SplitsCheckpointPanel
      checkpoint={activeCheckpoint}
      hasOverpayment={checkpointHasOverpayment}
      formattedAmount={formatCheckpointMoney(activeCheckpoint.amountMinor, activeCheckpoint.currency)}
      matchedLabel={activeCheckpoint.matchedAmountMinor > 0 ? <><PrivateMoney>{formatCheckpointMoney(activeCheckpoint.matchedAmountMinor, activeCheckpoint.currency)}</PrivateMoney> matched · </> : null}
      transfers={renderCheckpointTransfers(activeCheckpoint)}
      matchControls={renderCheckpointMatchControls(activeCheckpoint)}
      isBusy={isCheckpointing}
      onViewActivity={() => scrollToSettlementActivity(activeCheckpoint)}
      onMarkPaid={() => void markCheckpointPaid(activeCheckpoint)}
      onReopen={() => void reopenSettlement()}
    />
  ) : null;
  const settlementFollowUps = paidCheckpointsAwaitingBankMatch.length ? (
    <section className="split-settlement-follow-ups" aria-live="polite">
      <button
        type="button"
        className="split-settlement-follow-up-trigger"
        aria-expanded={showSettlementFollowUps}
        onClick={() => setShowSettlementFollowUps((current) => !current)}
      >
        <span>Settled, awaiting bank match ({paidCheckpointsAwaitingBankMatch.length})</span>
        <small>{showSettlementFollowUps ? "Hide follow-up" : "Review when the transfer reaches the ledger"}</small>
      </button>
      {showSettlementFollowUps ? (
        <div className="split-settlement-follow-up-list">
          {paidCheckpointsAwaitingBankMatch.map((checkpoint) => (
            <section className="split-settlement-follow-up" key={checkpoint.id}>
              <div>
                <strong>{checkpoint.fromPersonName} paid {checkpoint.toPersonName} <PrivateMoney>{formatCheckpointMoney(checkpoint.amountMinor, checkpoint.currency)}</PrivateMoney></strong>
                <small>Marked paid {checkpoint.settledAt?.slice(0, 10)} · {splitsMessages.includedSplitRecords(checkpoint.includedRecordCount)} · {checkpoint.matchedAmountMinor ? <><PrivateMoney>{formatCheckpointMoney(checkpoint.matchedAmountMinor, checkpoint.currency)}</PrivateMoney> bank-matched so far</> : "No bank transfer matched yet"}</small>
              </div>
              <div className="split-settlement-follow-up-actions">
                <button type="button" className="subtle-action split-settlement-follow-up-view-action" onClick={() => scrollToSettlementActivity(checkpoint)}>View included activity</button>
                <button type="button" className="subtle-action split-settlement-follow-up-undo-action" onClick={() => void undoCheckpointPaid(checkpoint)} disabled={isCheckpointing}>Undo paid</button>
              </div>
              {renderCheckpointTransfers(checkpoint)}
              {renderCheckpointMatchControls(checkpoint, { collapsed: true })}
            </section>
          ))}
        </div>
      ) : null}
    </section>
  ) : null;

  return (
    <article ref={pageFlagRef(PAGE_FLAG.splitsPanel)} className="panel panel-accent panel-splits">
      <SplitsGroupStrip
        groups={groups}
        activeGroup={activeGroup}
        selectedMode={selectedMode}
        isHousehold={isHouseholdView}
        readOnly={isHouseholdView}
        // The new look floats nothing over the list but its add button
        // (owner report, 2026-12-19): the open group stays in the page, in
        // the strip just above its name ("all" opens All groups).
        hideBar={Boolean(inlineSplitDraft) || newLook}
        searchQuery={splitSearchQuery}
        archivedBatchCount={archivedBatches.length}
        onClearSearch={() => updateSplitSearch("")}
        onOpenArchive={openArchiveList}
        onSelectGroup={(groupId) => updateSplitView({ groupId, mode: "entries" })}
        onCreateGroup={openCreateGroupDialog}
      />
      <div className="panel-head">
        <div>
          <h2>{messages.tabs.splits}</h2>
          <p className="panel-context">{splitsMessages.viewing(view.label)}</p>
          {isRefreshingDerived ? (
            <div className="split-refresh-status" role="status" aria-live="polite">
              <span className="app-spinner" aria-hidden="true" />
              <span>{messages.common.loadingLatest}</span>
            </div>
          ) : null}
        </div>
        {useMobileSplitSheet ? null : renderSplitActions("split-head-actions split-header-toolbar")}
      </div>

      <FinancialInsight
        audienceName={isHouseholdView ? "" : view.label}
        checkIn={checkIn}
        actions={financialInsightActions}
        onCheckInAction={handleCheckInAction}
        className="financial-insight-splits"
      />

      <SplitsMainSection
        activeGroup={activeGroup}
        selectedMode={selectedMode}
        pendingMatchCount={pendingMatchCount}
        showBreakdown={showBreakdown}
        // The bank-match review has its own lead, so the group card waits behind it.
        lead={selectedMode === "matches" ? null : lead}
        donutRows={donutRows}
        donutChart={donutChart}
        wholeGroupDonutChart={wholeGroupDonutChart}
        wholeGroupDonutRows={wholeGroupDonutRows}
        categories={categories}
        groupOptions={groupOptions}
        people={people}
        categoryOptions={categoryOptions}
        searchControl={splitSearchControl}
        leadControls={leadControls}
        visibleMatches={visibleMatches}
        groupedCurrentActivity={groupedCurrentActivity}
        settledSections={settledSections}
        openSettlementIds={openSettlementIds}
        onToggleSettlement={toggleSettlementSection}
        settledLoading={settledLoading}
        archivedBatches={archivedBatches}
        searchQuery={splitSearchQuery}
        inlineSplitDraft={inlineSplitDraft}
        inlineSplitError={inlineSplitError}
        inlineSettlementLock={inlineCardLock ?? settlementLockFor(inlineCardKey, inlineSplitError)}
        inlineReadOnly={Boolean(inlineCardLock)}
        isUndoingSettlementLock={isCheckpointing}
        onUndoSettlementLock={inlineCardLock && !inlineCardLock.canUndo ? undefined : () => void undoSettlementLock(inlineCardLock)}
        isSubmitting={isSubmitting}
        onOpenMatches={openMatchesView}
        onOpenHistory={() => {
          setHistoryError("");
          setShowHistory(true);
        }}
        onBackToGroup={openActiveGroupView}
        onToggleBreakdown={() => setShowBreakdown((current) => !current)}
        onAddExpense={() => openNewExpenseDialog({ activeGroup, view })}
        onClearSearch={() => updateSplitSearch("")}
        groupCount={groups.length}
        onCreateGroup={openCreateGroupDialog}
        onDismissMatch={(matchId) => setDismissedMatchIds((current) => [...current, matchId])}
        onConfirmMatch={confirmMatch}
        onOpenArchive={openArchiveList}
        readOnly={isHouseholdView}
        onEditExpense={isHouseholdView || splitEditorInSheet ? openExpenseEditor : openInlineExpenseEditor}
        onEditSettlement={isHouseholdView ? openSettlementEditor : (splitEditorInSheet ? openSettlementEditor : openInlineSettlementEditor)}
        onChangeInlineSplitDraft={setInlineSplitDraft}
        onCancelInlineSplit={() => {
          setInlineSplitDraft(null);
          clearInlineSplitSnapshot();
          setInlineSplitError("");
        }}
        hasInlineSplitChanges={hasInlineSplitChanges}
        onSaveInlineSplit={requestSaveInlineSplit}
        onRequestDeleteSplit={requestDeleteSplitHere}
        onViewLinkedEntry={openLinkedEntry}
        onRefreshActivity={() => onRefresh()}
        onUndoCorrection={correction.undoCorrection}
        undoingCorrectionId={correction.undoingCorrectionId}
        viewId={view.id}
        isRefreshingDerived={isRefreshingDerived}
        settlementStatus={<>{splitSettlementStatus}{settlementFollowUps}</>}
        usuallyShared={(
          <Suspense fallback={null}>
            <SplitsUsuallyShared
              viewId={view.id}
              readOnly={isHouseholdView}
              fetchRequiredQuery={fetchRequiredQuery}
              onChanged={() => refreshAfterSplitMutation({
                broadcast: true,
                invalidateEntries: true,
                invalidateMonth: true,
                invalidateSummary: true
              })}
            />
          </Suspense>
        )}
      />
      {checkpointError ? <p className="form-error" role="alert">{checkpointError}</p> : null}
      {checkpointNotice ? <p className="form-success" role="status">{checkpointNotice}</p> : null}

      <SplitArchiveDialog
        archiveDialog={archiveDialog}
        archivedBatches={archivedBatches}
        settledSections={settledSections}
        settlementCheckpoints={settlementCheckpoints}
        onOpenSettlement={openSettlementFromArchive}
        selectedArchivedBatch={selectedArchivedBatch}
        categories={categories}
        viewId={view.id}
        onClose={() => setArchiveDialog(null)}
        onBackToList={() => setArchiveDialog({ batchId: null })}
        onOpenBatch={openArchivedBatch}
        onEditExpense={openExpenseEditor}
        onEditSettlement={openSettlementEditor}
        onViewLinkedEntry={openLinkedEntry}
        onUndoSettleUp={(batchId) => void undoArchivedSettleUp(batchId)}
        isUndoingSettleUp={isCheckpointing}
        undoSettleUpError={archiveUndoError}
      />

      {correction.dialog}

      <SplitHistoryDialog
        open={showHistory}
        history={splitsPage.activityHistory ?? []}
        error={historyError}
        isSubmitting={isSubmitting}
        onClose={() => setShowHistory(false)}
        onRestore={restoreSplitHistoryItem}
      />

      <SplitDeleteDialog
        target={deleteTarget}
        formError={formError}
        settlementLock={settlementLockFor(`delete:${deleteTarget?.kind}:${deleteTarget?.id}`, formError)}
        isUndoingSettlementLock={isCheckpointing}
        onUndoSettlementLock={() => void undoSettlementLock()}
        isSubmitting={isSubmitting}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDeleteSplit()}
      />

      <SplitGroupDialog
        dialog={groupDialog}
        formError={formError}
        isSubmitting={isSubmitting}
        onChange={setGroupDialog}
        onClose={() => setGroupDialog(null)}
        onSave={saveGroup}
      />

      <SplitExpenseDialog
        dialog={expenseDialog}
        groupOptions={groupOptions}
        people={people}
        categoryOptions={categoryOptions}
        categories={categories}
        formError={formError}
        settlementLock={expenseCardLock ?? settlementLockFor(expenseCardKey, formError)}
        isUndoingSettlementLock={isCheckpointing}
        onUndoSettlementLock={expenseCardLock && !expenseCardLock.canUndo ? undefined : () => void undoSettlementLock(expenseCardLock)}
        isSubmitting={isSubmitting}
        isSaveDisabled={!hasExpenseDialogChanges}
        onChange={setExpenseDialog}
        onClose={closeExpenseDialogAndReturn}
        onCloseAutoFocus={returnFocusToSplitRow}
        onSave={requestSaveExpense}
        onViewLinkedEntry={openLinkedEntry}
        onRequestDelete={requestDeleteSplitHere}
        readOnly={isHouseholdView || Boolean(expenseCardLock)}
        lockedBySettlement={Boolean(expenseCardLock)}
      />

      <SplitSettlementDialog
        dialog={settlementDialog}
        groupOptions={groupOptions}
        people={people}
        formError={formError}
        settlementLock={settlementLockFor(`settlement:${settlementDialog?.id}`, formError)}
        isUndoingSettlementLock={isCheckpointing}
        onUndoSettlementLock={() => void undoSettlementLock()}
        isSubmitting={isSubmitting}
        isSaveDisabled={!hasSettlementDialogChanges}
        onChange={setSettlementDialog}
        onClose={() => {
          closeSettlementDialog();
        }}
        onSave={requestSaveSettlement}
        onViewLinkedEntry={openLinkedEntry}
        onRequestDelete={requestDeleteSplitHere}
        readOnly={isHouseholdView}
      />
      <LinkedNoteSyncDialog
        prompt={splitNoteSyncPrompt}
        isSubmitting={isSyncingSplitNote || isSubmitting}
        onCancel={() => setSplitNoteSyncPrompt(null)}
        onSaveOnly={() => void confirmSplitNoteSync({ updateLinked: false })}
        onUpdateBoth={() => void confirmSplitNoteSync({ updateLinked: true })}
      />
      <LinkedNoteSyncDialog
        prompt={splitCategorySyncPrompt}
        isSubmitting={isSyncingSplitCategory || isSubmitting}
        onCancel={() => setSplitCategorySyncPrompt(null)}
        onSaveOnly={() => void confirmSplitCategorySync({ updateLinked: false })}
        onUpdateBoth={() => void confirmSplitCategorySync({ updateLinked: true })}
      />
    </article>
  );
}
