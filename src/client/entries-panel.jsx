// The Lead · Support · Detail styles come with the blocks
// (ui/lead-support-detail.jsx, in the shared ui-components chunk), so they
// load before this route's overrides.
import "./entries-route.css";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Inbox, SearchX } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { messages } from "./copy/en-SG";
import { entriesMessages } from "./copy/en-SG-entries";
import { bankStateCopy } from "./copy/bank-state-copy";
import { AppLoadingOverlay } from "./app-shell-status";
import { EmptyState, ErrorPanel } from "./ui-states";
import { SettlementLockNotice } from "./settlement-lock-notice";
import { useEntryActions } from "./entry-actions";
import {
  EntryComposerInlineSection,
  EntryComposerMobileSection,
  useEntryComposerSplitOptions
} from "./entry-composer-section";
import { EntryTransferTools } from "./entry-editor";
import { EntryEditCard, EntrySplitsRow, EntryTransferMatchRow } from "./entry-edit-card";
import { BottomActions, DetailRow } from "./ui/lead-support-detail";
import { TotalsVisibilityToggle, useMoneyPrivacy } from "./money-privacy";
import { todayInAppTimeZone } from "./app-dates";
import { getPersonColourVars } from "./person-colour";
import { formatShortMonth } from "./copy/ask-copy";
import { normalizeEntryFilterValues } from "./entry-filter-values";
import { applyEntriesDayRange, clearAskFilterParams, clearEntriesDayRange, hasAskFilterChip, readEntriesFilterParams, readEntriesRangeStart } from "./entry-filter-params";
import { EntriesAskChip, EntriesFigureChip } from "./entries-ask-chip";
import { figureCopy } from "./copy/figure-copy";
import { splitShareCopy } from "./copy/split-share-copy";
import { EntriesDateGroups } from "./entries-list";
import { describeTopShares, EntriesBreakdownPanel, EntriesTotals, useEntriesBreakdownShown } from "./entries-overview";
import { useNewLook, useNewLookDesk } from "./new-look-switch";
import { PAGE_FLAG, pageFlagRef } from "./page-flags";
import { spendingCategoryShare } from "../domain/money-jobs";
import { buildEntriesIslandContext } from "./entries-island-context";
import { buildEntriesTotalsModel, describeEntryFilters } from "./entries-totals-model";
import { EntriesFilterStack, SearchFilterInput } from "./entries-filter-stack";
import { SheetPrimaryButton } from "./sheet-frame";
import { EntryMobileSheet, EntrySplitGroupPickerFooter } from "./entry-mobile-sheet";
import { useAskOriginSheet, useAskReturn } from "./use-ask-origin";
import { applyCheckInAction, isCheckInActionApplied } from "./check-in-action";
import { FinancialInsight } from "./financial-insight";
import { checkInMemoryKey, useCheckInClock } from "./checkin-visit-memory";
import { projectEntriesForView } from "./entry-row-projection";
import {
  createLinkedEntryRequest,
  getPendingLinkedEntryId,
  markLinkedEntryRequestHandled,
  syncLinkedEntryRequest
} from "./linked-entry-request";
import { LinkedNoteSyncDialog } from "./linked-note-sync-dialog";
import {
  getActiveEntryFilterCount,
  getEntryDerivedData,
  getFilteredEntries,
  getEntryFilterOptions,
  getEntryFormOptions,
  getEntrySearchSuggestions,
  getEntryWalletFilterOptions
} from "./entry-selectors";
import { getInvestmentAccountIds } from "./entry-filtering";
import { moniesClient } from "./monies-client-service";
import { queryKeys } from "./query-keys";
import {
  buildEffectiveQuickExpenseParams,
  buildQuickExpenseDraftPatch,
  QUICK_EXPENSE_PARAMS
} from "./quick-entry-url";
import { buildRequestErrorMessage } from "./request-errors";
import { deleteSplitExpense, readEntryLinkedSplit, restoreSplitRecord, updateSplitExpenseCategory, updateSplitExpenseNote } from "./splits-api";
import { undoBarCopy } from "./copy/undo-bar-copy";
import { undoBar } from "./undo-bar-model";
import { splitLinkOf } from "./entry-state";
import { EntriesDeleteConfirmationDialog } from "./entry-delete-dialog";
import { buildEntriesSignals, ENTRIES_CALM_LINES, ENTRIES_TRIVIA_ROTATION } from "../domain/money-signals/entries-signals";
import { useRouteWorkReport } from "./use-route-work-status";
import { fetchQueryWithLease } from "./query-leases";
import { saveRepeatingMark } from "./repeating-charges-api";
import { useRepeatingMonth } from "./use-repeating-charges";
import { repeatsMessages } from "./copy/en-SG-entries";
import { createEntriesDataOwner } from "./entries-data-owner";
import { buildEntriesPageParams } from "./app-routing";
import { useIsMobileLayout } from "./use-viewport";
import { useStableHandler } from "./use-stable-handler";
import { EntryTransferPurposeRow, offersTransferPurpose } from "./entry-transfer-purpose-row";
import { useLiveSearchParams } from "./use-live-search-params";
import { readLastGroupId, writeLastGroupId } from "./splits-group-strip-model";
import { getQuickSplitGroup } from "./split-picker-defaults";
import { useTripEventsOnEntries } from "./use-trip-events-on-entries";
import { tripEventsCopy } from "./copy/trip-events-copy";
import { tripPageLocation } from "./trip-figure-search";
import { changeEntryCategories, deleteTripEvent, forgetTripEvents, putAwayTripEvent, setTripEventEntries, undoPickedAddToSplits } from "./trip-events-api";
import { pickSplitsCopy } from "./copy/pick-splits-copy";
import { addedNotice as addedToSplitsNotice } from "./entry-pick-splits-model";
import {
  addPick,
  isPickKeyIgnored,
  NO_PICK,
  pickDay,
  pickedRows,
  pickRange,
  pickScopeKey,
  rowClickIntent,
  rowOrder,
  startPicking,
  summarizePick,
  togglePick,
  undoCategoryChanges
} from "./entry-pick-model";

// Trips and events (DOMAIN.md "Trip or Event"): the picker and its Undo note
// are a lazy chunk, fetched when a picker first opens.
const TripEventPicker = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventPicker })));
const TripEventNote = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventNote })));
const TripEventLead = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventLead })));
const TripEventsSheet = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventsSheet })));
const TripEventEditSheet = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventEditSheet })));
const TripEventReviewSheet = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventReviewSheet })));
// "Repeats" (DOMAIN.md "Repeating Charge", "said by hand"): the details
// sheet of Subscriptions and bills, from the chunk that holds the card.
const RepeatsSheet = lazy(() => import("./spending-mix-section").then((module) => ({ default: module.RepeatsSheet })));
const TripEventsEmptyActions = lazy(() => import("./entries-trip-events").then((module) => ({ default: module.TripEventsEmptyActions })));
// Picking many rows: the floating bar is its own lazy chunk, fetched when
// picking starts.
const EntriesPickBar = lazy(() => import("./entries-pick-bar").then((module) => ({ default: module.EntriesPickBar })));
// Apple Pay taps waiting for their amount (DOMAIN.md "Waiting Tap"): only
// fetched when one is waiting.
// The new look's strip (Settings' "Try the new look"): loads only while it is on.
// The strip as the category filter and the filters row's words for it
// (new-look-strip-filter.jsx), with the new look only.
const NewLookStripFilter = lazy(() => import("./new-look.jsx").then((module) => ({ default: module.NewLookStripFilter })));
const NewLookFilterWords = lazy(() => import("./new-look.jsx").then((module) => ({ default: module.NewLookFilterWords })));
const WaitingTapCards = lazy(() => import("./waiting-tap-card").then((module) => ({ default: module.WaitingTapCards })));

const QUICK_EXPENSE_DRAFT_STORAGE_KEY = "monies.quickExpenseDraft";
const QUICK_EXPENSE_DRAFT_STORAGE_TTL_MS = 15 * 60 * 1000;
const NON_GROUP_SPLIT_VALUE = "__split_group_none__";
const { entries: entryService, format: formatService } = moniesClient;

// Without the shell's notice (isolated renders), a failed refresh is dropped.
function runQuietly(task) {
  return Promise.resolve().then(task).catch(() => null);
}

// Entries page glossary:
// - "entries source view": the person/household view that owns the server payload for this page.
// - "entry view": the active view after local optimistic edits are merged into the server payload.
// - "scope": which ownership slice of the view is visible (direct, shared, or both).
// - "quick expense": a draft launched from an external shortcut/URL that should open the composer.
// - "split group": the shared-expense bucket an expense can be attached to from the Entries page.
// - "linked entry": an entry id carried in the URL so mobile edit state survives route changes.
export function EntriesPanel({
  view,
  entriesSourceView = view,
  selectedMonth,
  mobileContextOpen = false,
  onOpenMobileContext,
  onCloseMobileContext,
  onMobileFilterStateChange,
  externalRefreshToken = 0,
  accounts,
  categories,
  people,
  shortcutSettings,
  onCategoryAppearanceChange,
  onInvalidateAppShellCache,
  onInvalidateEntryMutation,
  onBroadcastSplitMutation,
  runBackgroundRefresh = runQuietly,
  onRetryPageLoad
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Filter setters build on the URL as it is now (use-live-search-params.js).
  const [searchParams, setSearchParams] = useLiveSearchParams();
  const [showExpenseBreakdown, toggleExpenseBreakdown] = useEntriesBreakdownShown();
  const newLook = useNewLook();
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const useMobileEntrySheet = useIsMobileLayout();
  // The entry's editor and Add entry open as the sheet on a phone, and on
  // the new look's desk as its right column beside the list (design.md "New
  // Look", "Desktop"); elsewhere the editor opens in place in the list.
  const entryEditorInDeskColumn = useNewLookDesk();
  const entryEditorInSheet = useMobileEntrySheet || entryEditorInDeskColumn;
  // The filters too: on the desk they are View and scope's, in the right
  // column, reached from the Filters row as on a phone (the mock's desk
  // "show only" panel).
  const filtersInSheet = entryEditorInSheet;
  const [isQuickExpenseSaving, setIsQuickExpenseSaving] = useState(false);
  const [quickExpensePendingKey, setQuickExpensePendingKey] = useState("");
  const [quickExpenseWarning, setQuickExpenseWarning] = useState("");
  // The `editing_entry` param is the only source of the linked entry. The
  // request records whether this page already acted on the param's current
  // value, so closing the editor before the param clear lands (a save waits
  // for its refresh first) can never reopen it.
  const linkedEntryId = searchParams.get("editing_entry") ?? "";
  const [storedLinkedEntryRequest, setLinkedEntryRequest] = useState(() => createLinkedEntryRequest(linkedEntryId));
  const linkedEntryRequest = syncLinkedEntryRequest(storedLinkedEntryRequest, linkedEntryId);
  if (linkedEntryRequest !== storedLinkedEntryRequest) {
    // A new param value is a new request. Adjusting state while rendering
    // keeps it in step with the URL without an effect.
    setLinkedEntryRequest(linkedEntryRequest);
  }
  const pendingLinkedEntryId = getPendingLinkedEntryId(linkedEntryRequest);
  const [createdSplitAction, setCreatedSplitAction] = useState(null);
  const [deletingCreatedSplitId, setDeletingCreatedSplitId] = useState("");
  const [createdSplitActionError, setCreatedSplitActionError] = useState("");
  const [deleteConfirmation, setDeleteConfirmation] = useState(null);
  const [deleteEntryError, setDeleteEntryError] = useState("");
  const checkingDeleteEntryIdRef = useRef("");
  const [entryNoteSyncPrompt, setEntryNoteSyncPrompt] = useState(null);
  const [isSyncingEntryNote, setIsSyncingEntryNote] = useState(false);
  const [entryCategorySyncPrompt, setEntryCategorySyncPrompt] = useState(null);
  const [isSyncingEntryCategory, setIsSyncingEntryCategory] = useState(false);
  const [isMobileSplitPickerOpen, setIsMobileSplitPickerOpen] = useState(false);
  const [isMobileSplitSelectorOpen, setIsMobileSplitSelectorOpen] = useState(false);
  const [mobileSplitGroupId, setMobileSplitGroupId] = useState("");
  const [mobileSplitBasisPoints, setMobileSplitBasisPoints] = useState(5000);
  const [isRetryingPageLoad, setIsRetryingPageLoad] = useState(false);
  const [tripPicker, setTripPicker] = useState({ mounted: false, open: false, entries: [] });
  const [tripNote, setTripNote] = useState(null);
  const [tripsSheet, setTripsSheet] = useState({ mounted: false, open: false });
  // The New sheet (also Change) and the review list (design 2d).
  const [tripEditSheet, setTripEditSheet] = useState({ mounted: false, open: false, tripEvent: null, entries: [], startGroupId: "" });
  const [tripReviewSheet, setTripReviewSheet] = useState({ mounted: false, open: false, tripEvent: null });
  const tripPickerAnchorRef = useRef(null);
  // Picking many rows (entry-pick-model.js): kept here, not in the URL, and
  // ended when the month, view, scope or a filter changes.
  const currentPickScope = pickScopeKey(searchParams);
  const [pickStore, setPickStore] = useState(() => ({ scope: currentPickScope, pick: NO_PICK }));
  let pick = pickStore.pick;
  if (pickStore.scope !== currentPickScope) {
    pick = NO_PICK;
    setPickStore({ scope: currentPickScope, pick: NO_PICK });
  }
  const updatePick = useCallback((update) => {
    setPickStore((current) => ({ scope: current.scope, pick: update(current.pick) }));
  }, []);
  const stopPicking = useCallback(() => updatePick(() => NO_PICK), [updatePick]);
  const handledQuickExpenseKeyRef = useRef("");
  const pendingQuickExpenseDraftRef = useRef(null);
  // A period of months (entry_from, entry_to) from a Summary range's figure.
  const rangeStartMonth = readEntriesRangeStart(searchParams, selectedMonth);
  // The trip view (entry_trip): every entry on one trip, across its months.
  const tripViewId = searchParams.get("entry_trip") ?? "";
  const {
    entriesPage,
    isEntriesPageLoading,
    entriesLoadError,
    refreshEntriesPage
  } = useEntriesPageData({
    queryClient,
    view,
    entriesSourceView,
    selectedMonth,
    rangeStartMonth,
    tripEventId: tripViewId,
    externalRefreshToken,
    onInvalidateAppShellCache,
    runBackgroundRefresh
  });
  const entryView = useMemo(
    () => ({
      ...view,
      monthPage: {
        ...view.monthPage,
        month: entriesPage.monthPage.month,
        entries: entriesPage.monthPage.entries
      }
    }),
    [entriesPage, view]
  );

  const {
    entries,
    editingEntryId,
    entrySnapshot,
    hasEditingEntryChanges,
    showEntryComposer,
    entryDraft,
    entrySubmitError,
    entrySettlementLock,
    isUndoingEntrySettlementLock,
    undoEntrySettlementLock,
    isSavingEntryDraft,
    savingEntryId,
    deletingEntryId,
    linkingTransferEntryId,
    settlingTransferEntryId,
    transferSettlementDrafts,
    transferDialogEntryId,
    refreshingTransferCandidatesEntryId,
    transferCandidateErrors,
    addingToSplitsEntryId,
    setTransferDialogEntryId,
    openEntryComposer,
    closeEntryComposer,
    updateEntryDraft,
    updateEntryDraftOwner,
    updateEntryDraftSplit,
    saveEntryDraft,
    beginEntryEdit,
    resumeEntryEdit,
    finishEntryEdit,
    changeEntryCategory,
    setTransferPurpose,
    cancelEntryEdit,
    linkTransferCandidate,
    refreshTransferCandidates,
    getTransferCandidatesForEntry,
    ensureTransferSettlementDraft,
    updateTransferSettlementDraft,
    settleTransfer,
    refreshEntriesFromServerTruth,
    addEntryToSplits,
    clearEntrySplitLink,
    restoreEntrySplitLink,
    deleteEntry,
    updateEntry,
    updateEntryAmount,
    updateEntrySplit
  } = useEntryActions({
    view: entryView,
    accounts,
    categories,
    people,
    // The server already accepted the edit; a failed refresh afterwards keeps
    // it on screen and raises the refresh notice instead of failing the save.
    onRefresh: () => runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true })),
    onEntryMutation: onInvalidateEntryMutation,
    onSplitMutation: onBroadcastSplitMutation
  });
  const tripEvents = useTripEventsOnEntries(entriesPage);
  // Entries owns its page DTO, so it reports readiness for the requested
  // month and view as well as every open editor or in-flight write.
  useRouteWorkReport({
    ready: !isEntriesPageLoading
      && entriesPage.monthPage.month === selectedMonth
      && entriesPage.viewId === entriesSourceView.id,
    busy: showMobileFilters
      || tripPicker.open
      || tripsSheet.open
      || tripEditSheet.open
      || tripReviewSheet.open
      || isQuickExpenseSaving
      || quickExpensePendingKey !== ""
      || pendingLinkedEntryId !== ""
      || deletingCreatedSplitId !== ""
      || Boolean(deleteConfirmation)
      || Boolean(entryNoteSyncPrompt)
      || isSyncingEntryNote
      || Boolean(entryCategorySyncPrompt)
      || isSyncingEntryCategory
      || isMobileSplitPickerOpen
      || isMobileSplitSelectorOpen
      || Boolean(editingEntryId)
      || showEntryComposer
      || isSavingEntryDraft
      || Boolean(savingEntryId)
      || Boolean(deletingEntryId)
      || Boolean(linkingTransferEntryId)
      || Boolean(settlingTransferEntryId)
      || Boolean(transferDialogEntryId)
      || Boolean(refreshingTransferCandidatesEntryId)
      || Boolean(addingToSplitsEntryId)
  });
  // Ask's way back (docs/flows/ask-flow.md "Back to where you were"): an
  // open edit or add sheet, with its draft, is part of the place the + keeps,
  // and comes back with the scroll once this month's list is here.
  useAskOriginSheet(() => {
    const editing = editingEntryId ? entries.find((entry) => entry.id === editingEntryId) : null;
    if (editing) {
      return { kind: "edit", entry: editing };
    }
    return showEntryComposer ? { kind: "add", draft: entryDraft } : null;
  });
  useAskReturn({
    from: "entries",
    ready: !isEntriesPageLoading && entriesPage.monthPage.month === selectedMonth,
    onSheet: (sheet) => (sheet.kind === "edit" ? resumeEntryEdit(sheet.entry) : openEntryComposer(sheet.draft))
  });
  const openEntryComposerRef = useRef(openEntryComposer);
  const entryComposerEditorRef = useRef(null);
  const defaultEntryPerson = entryView.id !== "household" ? entryView.label : "";
  const {
    selectedScope,
    walletFilters,
    walletFilterKey,
    searchQuery,
    entryFilters
  } = useEntriesSearchFilters(searchParams, entryView.monthPage.selectedScope);

  useEffect(() => {
    openEntryComposerRef.current = openEntryComposer;
  }, [openEntryComposer]);

  useEffect(() => {
    if (!showEntryComposer) {
      return undefined;
    }

    const frame = window.requestAnimationFrame(() => {
      entryComposerEditorRef.current?.scrollTo({ top: 0, behavior: "auto" });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [showEntryComposer]);

  useEffect(() => {
    setShowMobileFilters(false);
  }, [entryView]);

  useLayoutEffect(() => {
    if (!filtersInSheet) {
      return;
    }
    setShowMobileFilters(mobileContextOpen);
  }, [mobileContextOpen, filtersInSheet]);

  const wallets = useMemo(
    () => getEntryWalletFilterOptions(accounts),
    [accounts]
  );
  const { entryCategoryOptions } = useMemo(
    () => getEntryFilterOptions(entries),
    [entries]
  );
  useEffect(() => {
    const person = searchParams.get("entry_person");
    const walletValues = wallets.map((option) => option.value);
    const staleWalletFilters = walletFilters.filter((wallet) => (
      !walletValues.includes(wallet) && !entries.some((entry) => entry.accountName === wallet)
    ));

    if (!staleWalletFilters.length && !person) {
      return;
    }

    // Filters live in the URL, so this effect prunes values that stopped
    // making sense after the month/view payload changed. Category filters are
    // allowed to have zero matches so reclassification workflows do not clear
    // the user's active filter after save.
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (staleWalletFilters.length) {
        next.delete("entry_wallet");
        walletFilters
          .filter((wallet) => !staleWalletFilters.includes(wallet))
          .forEach((wallet) => next.append("entry_wallet", wallet));
      }
      if (person) {
        next.delete("entry_person");
      }
      return next;
    }, { replace: true });
  }, [entries, searchParams, setSearchParams, walletFilterKey, wallets]);
  const { categoryOptions, accountOptions, ownerOptions } = useMemo(
    () => getEntryFormOptions({ accounts, categories, people }),
    [accounts, categories, people]
  );
  useEffect(() => {
    const quickAction = searchParams.get("action");
    if (quickAction !== "add-expense" && quickAction !== "quick-expense") {
      return;
    }
    const effectiveQuickExpenseParams = buildEffectiveQuickExpenseParams(searchParams, shortcutSettings);
    const quickExpenseKey = buildQuickExpenseKey(effectiveQuickExpenseParams);
    if (handledQuickExpenseKeyRef.current === quickExpenseKey) {
      return;
    }
    handledQuickExpenseKeyRef.current = quickExpenseKey;

    // Shortcut URLs are translated once into a normal entry draft, then the
    // special query params are cleared so refreshes do not reopen the composer.
    const quickExpenseDraft = buildQuickExpenseDraftPatch({
      searchParams: effectiveQuickExpenseParams,
      accountOptions,
      categoryOptions,
      ownerOptions,
      defaultAccountPriorityIds: shortcutSettings?.defaultAccountPriorityIds ?? [],
      fallbackOwnerName: defaultEntryPerson || people[0]?.name
    });
    pendingQuickExpenseDraftRef.current = quickExpenseDraft.draft;
    setQuickExpenseWarning(quickExpenseDraft.warning);
    storeQuickExpenseDraft(quickExpenseKey, quickExpenseDraft.draft, quickExpenseDraft.warning);
    setQuickExpensePendingKey(quickExpenseKey);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      QUICK_EXPENSE_PARAMS.forEach((key) => next.delete(key));
      return next;
    }, { replace: true });
  }, [accountOptions, categoryOptions, defaultEntryPerson, ownerOptions, people, searchParams, setSearchParams, shortcutSettings]);

  useEffect(() => {
    if (
      quickExpensePendingKey
      || pendingQuickExpenseDraftRef.current
      || showEntryComposer
      || isQuickExpenseSaving
      || editingEntryId
      || searchParams.get("editing_entry")
    ) {
      return;
    }

    const storedDraft = readStoredQuickExpenseDraft();
    if (!storedDraft) {
      return;
    }

    // Session storage is only a safety net for reloads in the middle of a
    // quick-expense flow. Normal entry creation does not depend on it.
    pendingQuickExpenseDraftRef.current = storedDraft.draft;
    setQuickExpenseWarning(storedDraft.warning ?? "");
    setQuickExpensePendingKey(storedDraft.key);
  }, [editingEntryId, isQuickExpenseSaving, quickExpensePendingKey, searchParams, showEntryComposer]);

  useEffect(() => {
    if (
      !quickExpensePendingKey
      || !pendingQuickExpenseDraftRef.current
      || isEntriesPageLoading
      || entriesPage.monthPage.month !== selectedMonth
    ) {
      return undefined;
    }

    // Wait until the correct month payload is loaded before opening the
    // composer so account/category options match the visible page context.
    const draftPatch = pendingQuickExpenseDraftRef.current;
    pendingQuickExpenseDraftRef.current = null;
    setQuickExpensePendingKey("");
    openEntryComposerRef.current(draftPatch);
    // The form now holds the draft, so the reload safety net has done its
    // job: keeping it would reopen the form on every reload.
    clearStoredQuickExpenseDraft();
    return undefined;
  }, [entriesPage.monthPage.month, isEntriesPageLoading, quickExpensePendingKey, selectedMonth]);

  // Opens the linked entry once per request. Links carry their target row in
  // the URL so a deep link, or a route change back to Entries, opens the same
  // entry. Handling the request is what stops a later render from reopening
  // an editor the person has since saved or closed.
  useEffect(() => {
    if (!pendingLinkedEntryId) {
      return;
    }

    const markHandled = () => setLinkedEntryRequest((current) => (
      markLinkedEntryRequestHandled(current, pendingLinkedEntryId)
    ));
    // The editor is already open on this entry, for example after adding it
    // to splits wrote its id into the URL.
    if (editingEntryId === pendingLinkedEntryId) {
      markHandled();
      return;
    }
    if (isEntriesPageLoading) {
      return;
    }

    const linkedEntry = entries.find((entry) => entry.id === pendingLinkedEntryId);
    if (!linkedEntry) {
      return;
    }

    // Opening a linked entry overrides any pending quick-expense draft because
    // the user explicitly navigated to an existing row to edit it.
    markHandled();
    pendingQuickExpenseDraftRef.current = null;
    setQuickExpensePendingKey("");
    setQuickExpenseWarning("");
    clearStoredQuickExpenseDraft();
    beginEntryEdit(linkedEntry);
  }, [beginEntryEdit, editingEntryId, entries, isEntriesPageLoading, pendingLinkedEntryId]);

  // Closing the editor ends the link: the request is handled at once, and
  // the param is removed so a reload does not reopen it either.
  function clearEditingEntrySearchParam() {
    setLinkedEntryRequest((current) => markLinkedEntryRequestHandled(current));
    setSearchParams((current) => {
      if (!current.get("editing_entry")) {
        return current;
      }
      const next = new URLSearchParams(current);
      next.delete("editing_entry");
      return next;
    }, { replace: true });
  }

  async function saveEntryDraftAndClearQuickExpense() {
    if (isSavingEntryDraft || isQuickExpenseSaving) {
      return;
    }

    setIsQuickExpenseSaving(true);
    try {
      const result = await saveEntryDraft();
      if (result && result.saved) {
        pendingQuickExpenseDraftRef.current = null;
        setQuickExpensePendingKey("");
        clearStoredQuickExpenseDraft();
        setQuickExpenseWarning(result.splitAddError ?? "");
      }
    } finally {
      setIsQuickExpenseSaving(false);
    }
  }

  function closeEntryComposerAndClearQuickExpense() {
    pendingQuickExpenseDraftRef.current = null;
    setQuickExpensePendingKey("");
    setQuickExpenseWarning("");
    clearStoredQuickExpenseDraft();
    closeEntryComposer();
  }
  const activeEntryFilterCount = useMemo(
    () => getActiveEntryFilterCount(entryFilters),
    [entryFilters]
  );
  // The investment accounts, for the invested part's View entries
  // (entry_invest_moves lists the transfers into them too).
  const investmentAccountIds = useMemo(() => getInvestmentAccountIds(accounts), [accounts]);
  const {
    filteredEntries,
    groupedEntries,
    entryTotals,
    figureMinor,
    entryOutflowMinor,
    entryGrossOutflowMinor,
    entryNetMinor,
    expenseBreakdown
  } = useMemo(
    () => getEntryDerivedData({
      entries,
      entryFilters,
      selectedScope,
      viewId: entryView.id,
      pinnedEntryIds: editingEntryId ? [editingEntryId] : [],
      investmentAccountIds
    }),
    [editingEntryId, entries, entryFilters, selectedScope, entryView.id, investmentAccountIds]
  );
  const breakdownSummary = useMemo(() => describeTopShares(expenseBreakdown), [expenseBreakdown]);
  // The new look's strip keeps every category in view while one is picked
  // (the rest fade), so it reads the list without its category filter.
  // Spending only, the same set Home's strip shows (spendingCategoryShare).
  const stripBreakdown = useMemo(
    () => spendingCategoryShare(newLook && entryFilters.categories.length
      ? getEntryDerivedData({
        entries,
        entryFilters: { ...entryFilters, categories: [] },
        selectedScope,
        viewId: entryView.id,
        pinnedEntryIds: [],
        investmentAccountIds
      }).expenseBreakdown
      : expenseBreakdown),
    [entries, entryFilters, entryView.id, expenseBreakdown, investmentAccountIds, newLook, selectedScope]
  );
  // The trip view's rows at the view's amounts (the same rows the totals
  // count), for its lead.
  const tripAggregateEntries = useMemo(
    () => (tripViewId ? projectEntriesForView(filteredEntries, entryView.id).aggregateEntries : []),
    [entryView.id, filteredEntries, tripViewId]
  );
  const totalsModel = useMemo(
    () => buildEntriesTotalsModel({
      entryTotals,
      entryOutflowMinor,
      entryGrossOutflowMinor,
      entryNetMinor,
      month: entryView.monthPage.month,
      rangeStartMonth: entriesPage.monthPage.rangeStartMonth ?? "",
      dayFrom: entryFilters.dayFrom,
      dayTo: entryFilters.dayTo,
      personLabel: entryView.label,
      figure: entryFilters.figure,
      figureMinor
    }),
    [entriesPage.monthPage.rangeStartMonth, entryFilters.dayFrom, entryFilters.dayTo, entryFilters.figure, entryGrossOutflowMinor, entryNetMinor, entryOutflowMinor, entryTotals, entryView.label, entryView.monthPage.month, figureMinor]
  );
  // The check-in reads the whole month's list for the view and scope, not
  // the current search or filter, so it says the same whatever is shown.
  // While a period of months is listed (entry_from), it still reads the
  // page's own month only.
  const checkInEntries = useMemo(
    () => projectEntriesForView(getFilteredEntries({
      entries: rangeStartMonth ? entries.filter((entry) => entry.date?.startsWith(entryView.monthPage.month)) : entries,
      entryFilters: {},
      selectedScope,
      viewId: entryView.id
    }), entryView.id).aggregateEntries,
    [entries, entryView.id, entryView.monthPage.month, rangeStartMonth, selectedScope]
  );
  const checkInClock = useCheckInClock();
  const checkIn = useMemo(() => ({
    memoryKey: checkInMemoryKey("entries", entryView.id),
    contextKey: `${entryView.monthPage.month}|${selectedScope}`,
    signals: buildEntriesSignals({
      audience: entryView.id === "household" ? "household" : "person",
      month: entryView.monthPage.month,
      today: checkInClock.today,
      entries: checkInEntries.map((entry) => ({ ...entry, amountMinor: entry.visibleAmountMinor ?? entry.amountMinor })),
      formatMoney: formatService.unmaskedMoney
    }),
    page: "entries",
    period: entryView.monthPage.month,
    triviaRotation: ENTRIES_TRIVIA_ROTATION,
    calmLines: ENTRIES_CALM_LINES,
    alsoLabel: "Also this month",
    clock: checkInClock
  }), [checkInClock, checkInEntries, entryView.id, entryView.monthPage.month, selectedScope]);
  const handleCheckInAction = useCallback((action) => {
    setSearchParams((current) => applyCheckInAction(current, action));
  }, [setSearchParams]);
  // A link that would show what the list already shows is hidden.
  const isCheckInActionShown = useCallback(
    (action) => !isCheckInActionApplied(searchParams, action),
    [searchParams]
  );
  const entriesEmptyStateSuggestion = useMemo(
    () => getEntriesEmptyStateSuggestion({
      accounts,
      people,
      walletFilters,
      filteredEntries,
      viewId: entryView.id,
      searchParams
    }),
    [accounts, filteredEntries, people, searchParams, walletFilterKey, entryView.id]
  );
  const canPortalEntryComposer = typeof document !== "undefined";
  const activeEditingEntry = useMemo(
    () => editingEntryId ? entries.find((entry) => entry.id === editingEntryId) ?? null : null,
    [editingEntryId, entries]
  );
  // A purchase another app sent stays "not checked" until the person saves
  // it (DOMAIN.md "Assistant Intake"): Save is open even with nothing
  // changed, as saving it as it is is the check.
  const editingEntryCanSave = hasEditingEntryChanges
    || (activeEditingEntry?.addedBy === "receipt" && activeEditingEntry?.bankCertificationStatus !== "statement_certified");
  // A settlement lock belongs to the entry whose save it refused, and shows
  // only while that error (or the undo confirmation) is still up.
  const activeEntrySettlementLock = entrySettlementLock
    && entrySettlementLock.recordKey === activeEditingEntry?.id
    && (entrySettlementLock.undone || entrySettlementLock.message === entrySubmitError)
    ? entrySettlementLock
    : null;
  const activeEditingEntryBankState = useMemo(
    () => activeEditingEntry ? getEntryBankState(activeEditingEntry) : null,
    [activeEditingEntry]
  );
  const {
    entrySplitGroupOptions,
    splitGroupOptions,
    singleSplitGroupValue,
    shouldShowComposerSplitOptions,
    isComposerSaveDisabled,
    composerSplitOptionsProps
  } = useEntryComposerSplitOptions({
    showEntryComposer,
    entryDraft,
    splitGroups: entriesPage.splitGroups,
    isSavingEntryDraft,
    isQuickExpenseSaving,
    updateEntryDraft
  });
  const activeLinkedSplitExpenseId = createdSplitAction && createdSplitAction.entryId === activeEditingEntry?.id
    ? createdSplitAction.splitExpenseId
    : activeEditingEntry?.linkedSplitExpenseId;
  const quickSplitGroup = useMemo(
    () => getQuickSplitGroup(entriesPage.splitGroups, readLastGroupId(entryView.id)),
    [entriesPage.splitGroups, entryView.id]
  );
  const mobileEditExpenseFooterMode = activeLinkedSplitExpenseId
    ? "linked"
    : isMobileSplitPickerOpen
      ? "picker"
      : "default";
  const entrySearchSuggestions = useMemo(
    () => getEntrySearchSuggestions(entries, searchQuery),
    [entries, searchQuery]
  );

  useEffect(() => {
    if (!shouldShowComposerSplitOptions || !entryDraft.addToSplits) {
      return;
    }

    // When there is exactly one eligible split group we pick it automatically.
    // Otherwise we keep the draft selection aligned with the latest group list.
    if (singleSplitGroupValue && entryDraft.splitGroupId !== singleSplitGroupValue) {
      updateEntryDraft({ splitGroupId: singleSplitGroupValue });
      return;
    }

    if (!singleSplitGroupValue && entryDraft.splitGroupId && !entrySplitGroupOptions.some((option) => option.value === entryDraft.splitGroupId)) {
      updateEntryDraft({ splitGroupId: "" });
    }
  }, [
    entryDraft.addToSplits,
    entryDraft.splitGroupId,
    entryDraft.entryType,
    entrySplitGroupOptions,
    shouldShowComposerSplitOptions,
    singleSplitGroupValue,
    updateEntryDraft
  ]);

  useEffect(() => {
    resetMobileSplitPickerState();
  }, [activeEditingEntry?.id]);

  useEffect(() => {
    if (!createdSplitAction) {
      return;
    }

    if (activeEditingEntry && activeEditingEntry.id !== createdSplitAction.entryId) {
      setCreatedSplitAction(null);
      setDeletingCreatedSplitId("");
      setCreatedSplitActionError("");
    }
  }, [activeEditingEntry, createdSplitAction]);

  function closeEntryEditSheet() {
    setCreatedSplitAction(null);
    setDeletingCreatedSplitId("");
    setCreatedSplitActionError("");
    resetMobileSplitPickerState();
    clearEditingEntrySearchParam();
    cancelEntryEdit();
  }

  async function finishEntryEditAndClearLink(patch, options) {
    const saved = await finishEntryEdit(patch, options);
    if (saved) {
      clearEditingEntrySearchParam();
    }
    return saved;
  }

  function buildEntryNoteSyncPrompt() {
    if (!activeEditingEntry?.linkedSplitExpenseId || !entrySnapshot) {
      return null;
    }

    const previousNote = entrySnapshot.note ?? "";
    const nextNote = activeEditingEntry.note ?? "";
    const linkedNote = activeEditingEntry.linkedSplitNote ?? "";
    if (previousNote === nextNote || linkedNote === nextNote) {
      return null;
    }

    return {
      splitExpenseId: activeEditingEntry.linkedSplitExpenseId,
      editedValue: nextNote,
      connectedValue: linkedNote,
      editedLabel: "Entry note being saved",
      connectedLabel: "Connected split current note",
      description: "This ledger entry is connected to a split expense. Apply the same note to the split too?"
    };
  }

  function buildEntryCategorySyncPrompt() {
    if (!activeEditingEntry?.linkedSplitExpenseId || !entrySnapshot) {
      return null;
    }

    const previousCategory = entrySnapshot.categoryName ?? "";
    const nextCategory = activeEditingEntry.categoryName ?? "";
    const linkedCategory = activeEditingEntry.linkedSplitCategoryName ?? "";
    if (!nextCategory || previousCategory === nextCategory || linkedCategory === nextCategory) {
      return null;
    }

    return {
      splitExpenseId: activeEditingEntry.linkedSplitExpenseId,
      categoryName: nextCategory,
      editedValue: nextCategory,
      connectedValue: linkedCategory || previousCategory,
      title: "Update connected split category?",
      editedLabel: "Entry category being saved",
      connectedLabel: "Connected split current category",
      description: `This ledger entry changed category from ${previousCategory || "Unassigned"} to ${nextCategory}. Apply the same category to the connected split too?`,
      helpText: "Choose \"Update both\" when the ledger entry and split expense describe the same real-world item. Choose \"Save only this\" when the split should keep a different category.",
      valueFormatter: (value) => value || "Unassigned"
    };
  }

  function requestFinishEntryEdit() {
    const categoryPrompt = buildEntryCategorySyncPrompt();
    if (categoryPrompt) {
      setEntryCategorySyncPrompt(categoryPrompt);
      return;
    }

    const prompt = buildEntryNoteSyncPrompt();
    if (prompt) {
      setEntryNoteSyncPrompt(prompt);
      return;
    }

    void finishEntryEditAndClearLink();
  }

  async function confirmEntryNoteSync({ updateLinked }) {
    const prompt = entryNoteSyncPrompt;
    if (!prompt) {
      return;
    }

    setIsSyncingEntryNote(true);
    setEntryNoteSyncPrompt((current) => current ? { ...current, error: "" } : current);
    try {
      const saved = await finishEntryEditAndClearLink();
      if (!saved) {
        return;
      }

      if (updateLinked) {
        await updateSplitExpenseNote({
          splitExpenseId: prompt.splitExpenseId,
          note: prompt.editedValue
        });
        await refreshEntriesPage({ bypassCache: true });
        onBroadcastSplitMutation?.({
          month: entryView.monthPage.month,
          invalidateEntries: true,
          invalidateMonth: false,
          invalidateSummary: false
        });
      }

      setEntryNoteSyncPrompt(null);
    } catch (error) {
      setEntryNoteSyncPrompt((current) => current
        ? { ...current, error: error instanceof Error ? error.message : "Failed to update connected note." }
        : current);
    } finally {
      setIsSyncingEntryNote(false);
    }
  }

  async function confirmEntryCategorySync({ updateLinked }) {
    const prompt = entryCategorySyncPrompt;
    if (!prompt) {
      return;
    }

    setIsSyncingEntryCategory(true);
    setEntryCategorySyncPrompt((current) => current ? { ...current, error: "" } : current);
    try {
      // The server carries a new category over to a split that still has
      // the old one; "Save only this" is the person's explicit choice and
      // wins, so the split keeps its category.
      const saved = await finishEntryEditAndClearLink(undefined, { keepLinkedSplitCategory: !updateLinked });
      if (!saved) {
        return;
      }

      if (updateLinked) {
        await updateSplitExpenseCategory({
          splitExpenseId: prompt.splitExpenseId,
          categoryName: prompt.categoryName
        });
        await refreshEntriesPage({ bypassCache: true });
        onBroadcastSplitMutation?.({
          month: entryView.monthPage.month,
          invalidateEntries: true,
          invalidateMonth: false,
          invalidateSummary: false
        });
      }

      setEntryCategorySyncPrompt(null);
    } catch (error) {
      setEntryCategorySyncPrompt((current) => current
        ? { ...current, error: error instanceof Error ? error.message : "Failed to update connected split category." }
        : current);
    } finally {
      setIsSyncingEntryCategory(false);
    }
  }

  function preserveEntryEditorInUrl(entryId) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("editing_entry", entryId);
      return next;
    }, { replace: true });
  }

  async function handleAddEntryToSplits(entry, splitGroupId = null, splitBasisPoints = 5000) {
    setCreatedSplitActionError("");
    preserveEntryEditorInUrl(entry.id);
    if (splitGroupId) {
      writeLastGroupId(entryView.id, splitGroupId);
    }
    const result = await addEntryToSplits(entry, splitGroupId, splitBasisPoints);
    if (result?.alreadyLinked) {
      await refreshEntriesPage({ bypassCache: true });
      return;
    }

    if (!result?.splitExpenseId) {
      return;
    }

    // A trip linked to this split group follows it (owner decision 3 = A):
    // the server put the entry on the trip too; say so, with Undo.
    if (result.tripEventFollow?.undoId) {
      const follow = result.tripEventFollow;
      tripEvents.applyChanges(follow.changes, follow.tripEvent);
      forgetTripEvents(queryClient);
      setTripNote({ key: follow.undoId, undoId: follow.undoId, message: tripEventsCopy.alsoPutOn(follow.tripEvent.name), changes: follow.changes });
    }

    setCreatedSplitAction({
      entryId: entry.id,
      splitExpenseId: result.splitExpenseId,
      splitGroupId: result.splitGroupId ?? splitGroupId ?? "split-group-none",
      splitExpenseMonth: result.splitExpenseMonth ?? entry.date?.slice(0, 7) ?? selectedMonth
    });
    resetMobileSplitPickerState();
  }

  async function refreshLatestSplitGroups() {
    const latestEntriesPage = await refreshEntriesPage({ bypassCache: true });
    return latestEntriesPage?.splitGroups ?? entriesPage.splitGroups;
  }

  function resetMobileSplitPickerState() {
    setIsMobileSplitPickerOpen(false);
    setIsMobileSplitSelectorOpen(false);
    setMobileSplitGroupId("");
    setMobileSplitBasisPoints(5000);
  }

  // Trips and events: the picker for one entry or the picked rows, saving
  // at once; the note's Undo puts back what the change moved.
  const openTripPicker = useCallback((pickedEntries, element) => {
    tripPickerAnchorRef.current = element ?? null;
    setTripPicker({
      mounted: true,
      open: true,
      entries: pickedEntries.map((entry) => ({ id: entry.id, date: entry.date, tripEventId: tripEvents.tripEventIdOf(entry) }))
    });
  }, [tripEvents]);
  const getTripChip = useCallback((entry) => tripEvents.rowChipOf(entry), [tripEvents]);
  const handleTripEventSaved = useCallback((result) => {
    stopPicking();
    tripEvents.applyChanges(result.changes, result.tripEvent);
    setTripNote(result.undoId ? { key: result.undoId, undoId: result.undoId, message: result.message, changes: result.changes } : { key: `same-${Date.now()}`, undoId: "", message: result.message, changes: [] });
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [refreshEntriesPage, runBackgroundRefresh, stopPicking, tripEvents]);
  const handleTripEventUndone = useCallback((note) => {
    tripEvents.applyChanges((note.changes ?? []).map((change) => ({ entryId: change.entryId, to: change.from })));
    forgetTripEvents(queryClient);
    if (note.restoreTripId) {
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.set("entry_trip", note.restoreTripId);
        return next;
      });
    }
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [queryClient, refreshEntriesPage, runBackgroundRefresh, setSearchParams, tripEvents]);
  const dismissTripNote = useCallback(() => setTripNote(null), []);
  // The dashed "Seoul trip?" chip's one tap (design 2f): this entry on the
  // suggested trip, as a suggestion the person accepted, with Undo.
  const acceptTripSuggestion = useCallback(async (entry, chip) => {
    const result = await setTripEventEntries({ entryIds: [entry.id], tripEventId: chip.tripEventId, addedBy: "suggestion" }, tripEventsCopy.saveFailed);
    if (!result.ok) {
      setTripNote({ key: `suggestion-${Date.now()}`, undoId: "", message: result.error, changes: [] });
      return;
    }
    forgetTripEvents(queryClient);
    handleTripEventSaved({ ...result, message: tripEventsCopy.putOn(1, chip.name) });
  }, [handleTripEventSaved, queryClient]);
  // The New sheet: from the picker's "New trip or event" (with its entries),
  // the Trips & events sheet's empty state, or a split group.
  const openNewTrip = useCallback((pickedEntries = [], startGroupId = "") => {
    setTripsSheet((current) => ({ ...current, open: false }));
    setTripEditSheet({ mounted: true, open: true, tripEvent: null, entries: pickedEntries, startGroupId });
  }, []);
  const openChangeTrip = useCallback((trip) => {
    setTripEditSheet({ mounted: true, open: true, tripEvent: trip, entries: [], startGroupId: "" });
  }, []);
  const openTripReview = useCallback((trip) => {
    setTripReviewSheet({ mounted: true, open: true, tripEvent: trip });
  }, []);
  const handleTripEditSaved = useCallback((/** @type {{ tripEvent: any, check: boolean, setResult?: any }} */ { tripEvent, check, setResult = null }) => {
    if (setResult) {
      handleTripEventSaved({ ...setResult, message: tripEventsCopy.putOn(setResult.changed ?? 0, tripEvent.name) });
    } else {
      forgetTripEvents(queryClient);
      void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
    }
    if (check) {
      setTripReviewSheet({ mounted: true, open: true, tripEvent });
    }
  }, [handleTripEventSaved, queryClient, refreshEntriesPage, runBackgroundRefresh]);
  const handleTripReviewAdded = useCallback((result) => {
    tripEvents.applyChanges(result.changes, result.tripEvent);
    setTripNote(result.undoId
      ? { key: result.undoId, undoId: result.undoId, message: result.message, changes: result.changes }
      : { key: `same-${Date.now()}`, undoId: "", message: tripEventsCopy.nothingChanged, changes: [] });
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [refreshEntriesPage, runBackgroundRefresh, tripEvents]);
  const tripName = entriesPage.tripView?.tripEvent?.name
    ?? (tripViewId ? entriesPage.tripEvents?.[tripViewId]?.name ?? "" : "");
  const openTripsSheet = useCallback(() => setTripsSheet({ mounted: true, open: true }), []);
  const chooseTripView = useCallback((trip) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("entry_trip", trip.id);
      for (const key of ["entry_from", "entry_to", "entry_figure", "entry_id"]) next.delete(key);
      return next;
    });
  }, [setSearchParams]);
  // The trip's own page (DOMAIN.md "Trip page"), keeping the view and month.
  const openTripPage = useCallback((trip) => {
    navigate(tripPageLocation(searchParams.toString(), trip.id));
  }, [navigate, searchParams]);
  const clearTripView = useCallback(() => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("entry_trip");
      return next;
    });
  }, [setSearchParams]);
  const handlePutAwayTrip = useCallback(async (trip, putAway) => {
    const result = await putAwayTripEvent(trip.id, putAway, tripEventsCopy.saveFailed);
    setTripNote({ key: `away-${Date.now()}`, undoId: "", message: result.ok ? (putAway ? tripEventsCopy.putAwayDone(trip.name) : tripEventsCopy.broughtBack(trip.name)) : result.error, changes: [] });
    forgetTripEvents(queryClient);
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [queryClient, refreshEntriesPage, runBackgroundRefresh]);
  const handleDeleteTrip = useCallback(async (trip) => {
    const result = await deleteTripEvent(trip.id, tripEventsCopy.saveFailed);
    if (!result.ok) {
      setTripNote({ key: `delete-${Date.now()}`, undoId: "", message: result.error, changes: [] });
      return;
    }
    setTripNote({ key: result.undoId, undoId: result.undoId, message: tripEventsCopy.deleted(trip.name), changes: [], restoreTripId: trip.id });
    forgetTripEvents(queryClient);
    clearTripView();
  }, [clearTripView, queryClient]);
  const renderTripEventRow = useCallback((entry) => {
    const chip = getTripChip(entry);
    return (
      <DetailRow
        key="tripEvent"
        label={tripEventsCopy.rowLabel}
        value={chip?.name ?? ""}
        emptyLabel={tripEventsCopy.none}
        state="action"
        data-row="tripEvent"
        onClick={(event) => openTripPicker([entry], event.currentTarget)}
      />
    );
  }, [getTripChip, openTripPicker]);

  // Repeats (owner decision, 2026-12-02): the listed series behind this
  // month's rows, read once the list is on screen. A row in one gets the
  // quiet repeat mark; an expense's card gets the "Repeats" row. Both open
  // the Subscriptions and bills details sheet for that entry.
  // The read goes through the same lease as the page (query-leases.js).
  const fetchRepeatingQuery = useCallback((options) => fetchQueryWithLease(queryClient, options), [queryClient]);
  const repeating = useRepeatingMonth({
    queryClient,
    month: entryView.monthPage.month,
    viewId: entryView.id,
    scope: selectedScope,
    enabled: !isEntriesPageLoading && Boolean(entryView.monthPage.month),
    fetchRequiredQuery: fetchRepeatingQuery
  });
  // seriesOf changes only when the answer does; the hook's own object is new
  // every render and would redraw every row.
  const seriesOf = repeating.seriesOf;
  const [repeatSheet, setRepeatSheet] = useState(null);
  const openRepeatSheet = useCallback((entry) => {
    setRepeatSheet({ entry, series: seriesOf(entry.id), saving: false, error: "" });
  }, [seriesOf]);
  const getRepeatSeries = useCallback((entry) => seriesOf(entry.id), [seriesOf]);
  const afterRepeatSave = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["repeating-charges"] });
    void queryClient.invalidateQueries({ queryKey: ["repeating-charges-month"] });
    void queryClient.invalidateQueries({ queryKey: ["reminders"] });
  }, [queryClient]);
  const saveRepeatMark = useCallback(async (action, mark) => {
    const sheet = repeatSheet;
    if (!sheet) return;
    setRepeatSheet({ ...sheet, saving: true, error: "" });
    const entryId = sheet.entry.id;
    const result = await saveRepeatingMark({ entryId, action, ...(mark ?? {}) });
    if (!result.ok) {
      setRepeatSheet({ ...sheet, saving: false, error: result.error || repeatsMessages.saveFailed });
      return;
    }
    setRepeatSheet(null);
    afterRepeatSave();
    setTripNote({
      key: `repeat-${Date.now()}`,
      undoId: "",
      message: repeatsMessages.done(result.current),
      changes: [],
      undo: async () => {
        const undone = await saveRepeatingMark({ entryId, action: "restore", previous: result.previous });
        if (undone.ok) afterRepeatSave();
        return undone;
      }
    });
  }, [afterRepeatSave, repeatSheet]);
  const renderRepeatsRow = useCallback((entry) => {
    if (entry.entryType !== "expense") return null;
    const series = seriesOf(entry.id);
    return (
      <DetailRow
        key="repeats"
        label={repeatsMessages.label}
        value={series ? repeatsMessages.value(series) : repeatsMessages.no}
        state="action"
        data-row="repeats"
        onClick={() => openRepeatSheet(entry)}
      />
    );
  }, [openRepeatSheet, seriesOf]);

  // Picking many rows: Shift-click a run, Ctrl or Cmd-click one, press and
  // hold on a phone, or a day at once; the bar acts on them in screen order.
  const screenOrder = useMemo(() => rowOrder(groupedEntries), [groupedEntries]);
  const pickedEntries = useMemo(() => pickedRows(groupedEntries, pick.ids), [groupedEntries, pick.ids]);
  const pickSummary = useMemo(() => summarizePick(pickedEntries, entryView.id), [entryView.id, pickedEntries]);
  const handlePickRow = useCallback((entry, event) => {
    updatePick((current) => {
      if (event?.hold) return addPick(current, entry.id);
      const intent = rowClickIntent(current, event);
      if (intent === "range") return pickRange(current, screenOrder, entry.id);
      return intent === "toggle" ? togglePick(current, entry.id) : current;
    });
  }, [screenOrder, updatePick]);
  const handlePickDay = useCallback((dayIds) => updatePick((current) => pickDay(current, dayIds)), [updatePick]);
  const togglePicking = useCallback(() => updatePick((current) => (current.picking ? NO_PICK : startPicking(current))), [updatePick]);
  const putPickedOnTrip = useCallback((element) => openTripPicker(pickedEntries, element), [openTripPicker, pickedEntries]);
  const handlePickedAddedToSplits = useCallback(({ result, plan }) => {
    stopPicking();
    const announce = () => onBroadcastSplitMutation?.({
      month: selectedMonth,
      invalidateEntries: true,
      invalidateMonth: true,
      invalidateSummary: true
    });
    announce();
    setTripNote({
      key: `splits-${Date.now()}`,
      undoId: "",
      message: addedToSplitsNotice(result, plan),
      changes: [],
      // Undo takes those splits back off in one write.
      undo: async () => {
        const undone = await undoPickedAddToSplits(result.undoSplitExpenseIds, pickSplitsCopy.undoFailed);
        if (undone.ok) announce();
        return undone;
      }
    });
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [onBroadcastSplitMutation, refreshEntriesPage, runBackgroundRefresh, selectedMonth, stopPicking]);
  // A waiting tap saved (a new Apple Pay entry, maybe in another month) or
  // removed: the list, the month and the Summary read it again.
  const { areTotalsVisible } = useMoneyPrivacy();
  const waitingTaps = entriesPage.waitingTaps ?? [];
  const focusTapId = searchParams.get("waiting_tap") ?? "";
  const [waitingTapDoneLines, setWaitingTapDoneLines] = useState([]);
  const handleWaitingTapSaved = useCallback((tap, text) => {
    setWaitingTapDoneLines((lines) => [...lines, { key: tap.id, text, personName: tap.personName }]);
    onInvalidateEntryMutation?.({ month: tap.date.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [onInvalidateEntryMutation, refreshEntriesPage, runBackgroundRefresh]);
  const handleWaitingTapRemoved = useCallback((tap, text) => {
    setWaitingTapDoneLines((lines) => [...lines, { key: tap.id, text, personName: tap.personName }]);
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [refreshEntriesPage, runBackgroundRefresh]);
  const handlePickedCategoryChanged = useCallback(({ changes, categoryName, confirmedCount }) => {
    stopPicking();
    const invalidate = () => onInvalidateEntryMutation?.({ month: selectedMonth, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
    invalidate();
    setTripNote({
      key: `category-${Date.now()}`,
      undoId: "",
      message: tripEventsCopy.categoryMoved(changes.length, categoryName),
      changes: [],
      // Undo moves each row back to its own category through the same command.
      undo: async () => {
        const result = await changeEntryCategories(undoCategoryChanges(changes), { confirmedCount }, tripEventsCopy.saveFailed);
        if (result.ok) invalidate();
        return result;
      }
    });
    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [onInvalidateEntryMutation, refreshEntriesPage, runBackgroundRefresh, selectedMonth, stopPicking]);
  // Keys: Esc stops picking; T opens the trip picker for the focused row
  // (the bar's own T covers the picked rows). Typing and open dialogs keep
  // their keys.
  const focusedRowEntry = useStableHandler((element) => {
    const id = element?.closest?.(".entry-row")?.id;
    return id ? pickedRows(groupedEntries, new Set([id]))[0] ?? null : null;
  });
  useEffect(() => {
    function handleKey(event) {
      if (isPickKeyIgnored(event)) return;
      if (event.key === "Escape" && pick.picking) {
        event.preventDefault();
        stopPicking();
        return;
      }
      if ((event.key === "t" || event.key === "T") && !event.shiftKey && !pick.picking) {
        const active = document.activeElement;
        if (!active?.classList?.contains("entry-row-main")) return;
        const entry = focusedRowEntry(active);
        if (!entry) return;
        event.preventDefault();
        openTripPicker([entry], active);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [focusedRowEntry, openTripPicker, pick.picking, stopPicking]);

  function handleMobileSplitGroupSelection(nextGroupId) {
    setMobileSplitGroupId(nextGroupId);
  }

  async function confirmMobileSplit() {
    if (!activeEditingEntry || !mobileSplitGroupId) return;
    await handleAddEntryToSplits(
      activeEditingEntry,
      mobileSplitGroupId === NON_GROUP_SPLIT_VALUE || mobileSplitGroupId === "split-group-none"
        ? null
        : mobileSplitGroupId,
      mobileSplitBasisPoints
    );
  }

  // `refreshInBackground` (the new look's remove with Undo): once the split
  // is deleted it is done, so a failed refresh after it keeps the result and
  // shows the refresh notice instead of failing the remove.
  async function handleDeleteCreatedSplit(entryId, splitExpenseId, { refreshInBackground = false } = {}) {
    if (!splitExpenseId) {
      return false;
    }

    preserveEntryEditorInUrl(entryId);
    setDeletingCreatedSplitId(splitExpenseId);
    setCreatedSplitActionError("");
    try {
      await deleteSplitExpense(splitExpenseId);
      setCreatedSplitAction((current) => (
        current?.splitExpenseId === splitExpenseId ? null : current
      ));
      clearEntrySplitLink(entryId);
      // The entry counts in full again, so person-view totals change too.
      onBroadcastSplitMutation?.({
        month: selectedMonth,
        invalidateEntries: true,
        invalidateMonth: true,
        invalidateSummary: true
      });
      if (refreshInBackground) {
        void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
      } else {
        await refreshEntriesPage({ bypassCache: true });
      }
      return true;
    } catch (error) {
      setCreatedSplitActionError(error instanceof Error ? error.message : "Failed to delete split expense.");
      return false;
    } finally {
      setDeletingCreatedSplitId("");
    }
  }

  async function handleDeleteEntry(entry, options) {
    const result = await deleteEntry(entry, options);
    if (result?.ok) {
      clearEditingEntrySearchParam();
      setCreatedSplitAction(null);
      setDeletingCreatedSplitId("");
      setCreatedSplitActionError("");
      resetMobileSplitPickerState();
    }
    return result;
  }

  async function requestDeleteEntry(entry) {
    if (!entry?.id || deletingEntryId === entry.id || savingEntryId === entry.id || checkingDeleteEntryIdRef.current === entry.id) {
      return;
    }
    // An entry that is also in Splits asks about its split (owner,
    // 2026-12-02): the dialog reads the split first, so it can name the
    // group and share and know whether a settlement holds it. If that read
    // fails, it words the split from the entry's own fields and the delete
    // itself still refuses to remove a settled split.
    const isLinked = Boolean(entry.linkedSplitExpenseId)
      || (createdSplitAction?.entryId === entry.id && Boolean(createdSplitAction.splitExpenseId));
    if (!isLinked) {
      setDeleteConfirmation({ kind: "entry", entry });
      return;
    }
    checkingDeleteEntryIdRef.current = entry.id;
    setDeleteEntryError("");
    try {
      const linkedSplit = await readEntryLinkedSplit(entry.id).catch(() => ({
        groupName: entry.linkedSplitGroupName ?? null,
        payerShareBasisPoints: null,
        settled: false
      }));
      setDeleteConfirmation({ kind: "entry", entry, linkedSplit });
    } finally {
      checkingDeleteEntryIdRef.current = "";
    }
  }

  function requestDeleteCreatedSplit(entryId, splitExpenseId) {
    if (!entryId || !splitExpenseId || deletingCreatedSplitId === splitExpenseId) {
      return;
    }
    const entry = entries.find((item) => item.id === entryId) ?? activeEditingEntry ?? null;
    setCreatedSplitActionError("");
    // The new look takes it off at once and offers Undo (owner-approved
    // mock, "no confirm · undo instead"): the split is archived on Splits,
    // and Undo restores that same record, link, shares and group included.
    // A refusal (a settle-up holds the split) opens the dialog with it.
    if (newLook) {
      void removeFromSplitsWithUndo(entryId, splitExpenseId, entry);
      return;
    }
    setDeleteConfirmation({ kind: "created-split", entryId, splitExpenseId, entry });
  }

  async function removeFromSplitsWithUndo(entryId, splitExpenseId, entry) {
    const link = splitLinkOf(entry);
    const removed = await handleDeleteCreatedSplit(entryId, splitExpenseId, { refreshInBackground: true });
    if (!removed) {
      setDeleteConfirmation({ kind: "created-split", entryId, splitExpenseId, entry });
      return;
    }
    const name = entry?.description || undoBarCopy.thisEntry;
    undoBar.show({
      key: `off-splits:${splitExpenseId}`,
      message: undoBarCopy.tookOffSplits(name),
      actionLabel: undoBarCopy.undo,
      doneMessage: undoBarCopy.backOnSplits(name),
      action: async () => {
        try {
          await restoreSplitRecord({ recordKind: "expense", recordId: splitExpenseId });
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        restoreEntrySplitLink(entryId, link);
        onBroadcastSplitMutation?.({ month: selectedMonth, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
        void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
        return { ok: true };
      }
    });
  }

  // `withLinkedSplit`: "Remove from both". A refusal (a split settled since
  // the dialog opened) shows inside the dialog.
  async function confirmDeleteAction({ withLinkedSplit = false } = {}) {
    const pending = deleteConfirmation;
    if (!pending) {
      return;
    }

    if (pending.kind === "entry") {
      setDeleteEntryError("");
      const removeSplit = withLinkedSplit && Boolean(pending.linkedSplit) && !pending.linkedSplit.settled;
      const result = await handleDeleteEntry(pending.entry, { withLinkedSplit: removeSplit });
      if (result?.ok) {
        setDeleteConfirmation(null);
      } else if (pending.linkedSplit && result?.error) {
        setDeleteEntryError(result.error);
      }
      return;
    }

    const deleted = await handleDeleteCreatedSplit(pending.entryId, pending.splitExpenseId);
    if (deleted) {
      setDeleteConfirmation(null);
    }
  }

  function openCreatedSplit(entryId, splitExpenseId) {
    const activeCreatedSplitAction = createdSplitAction && createdSplitAction.entryId === entryId
      ? createdSplitAction
      : null;
    const splitGroupId = activeCreatedSplitAction?.splitGroupId
      ?? searchParams.get("split_group")
      ?? "";
    setCreatedSplitAction(null);
    navigate({
      pathname: "/splits",
      search: (() => {
        const next = new URLSearchParams(searchParams);
        next.delete("editing_entry");
        next.set("month", activeCreatedSplitAction?.splitExpenseMonth ?? selectedMonth);
        next.set("scope", selectedScope);
        next.set("editing_split_expense", splitExpenseId);
        next.set("split_mode", "entries");
        if (splitGroupId) {
          next.set("split_group", splitGroupId);
        }
        return next.toString();
      })()
    });
  }

  const updateEntryFilter = useCallback((key, value) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      const paramKey = `entry_${key}`;
      if (key === "wallet") {
        next.delete(paramKey);
        normalizeEntryFilterValues(value).forEach((wallet) => next.append(paramKey, wallet));
        return next;
      }
      if (key === "category") {
        next.delete(paramKey);
        // The transfers into investment accounts go with the Investments
        // category the invested link set, not with a category picked here.
        next.delete("entry_invest_moves");
        normalizeEntryFilterValues(value).forEach((category) => next.append(paramKey, category));
        return next;
      }
      if (!value) {
        next.delete(paramKey);
      } else {
        next.set(paramKey, value);
      }
      return next;
    });
  }, [setSearchParams]);

  // From and To: a run of days in place of the month (the header month moves
  // to the last day's; entry-filter-params.js applyEntriesDayRange).
  const updateEntryDays = useCallback((change) => {
    setSearchParams((current) => applyEntriesDayRange(current, change));
  }, [setSearchParams]);

  const updateEntrySearch = useCallback((value) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      const normalizedValue = String(value ?? "").trim();
      if (normalizedValue) {
        next.set("entry_search", normalizedValue);
      } else {
        next.delete("entry_search");
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const resetEntryFilters = useCallback((clearPeriod = false) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("entry_id");
      next.delete("entry_invest_moves");
      next.delete("entry_wallet");
      next.delete("entry_category");
      next.delete("entry_type");
      next.delete("entry_search");
      next.delete("entry_min");
      next.delete("entry_max");
      next.delete("entry_figure");
      next.delete("entry_trip");
      next.delete("entry_day_from");
      next.delete("entry_day_to");
      // Only the phone island's Clear resets the period too. Existing Reset
      // callers pass an event (or nothing) and keep their desktop behavior.
      if (clearPeriod === true) {
        next.delete("entry_from");
        next.delete("entry_to");
      }
      next.delete("from_ask");
      return next;
    });
  }, [setSearchParams]);

  // The From Ask chip: back to Ask (its conversation is kept), or ✕ to
  // clear the filters an Ask answer set.
  const showAskChip = hasAskFilterChip(searchParams);
  const clearAskFilters = useCallback(() => {
    setSearchParams((current) => clearAskFilterParams(current));
  }, [setSearchParams]);
  // The figure chip's ✕: the month's whole list again, other filters kept.
  const clearFigureFilters = useCallback(() => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      ["entry_figure", "entry_from", "entry_to"].forEach((key) => next.delete(key));
      return clearEntriesDayRange(next);
    });
  }, [setSearchParams]);
  const returnToAsk = useCallback(() => {
    const next = new URLSearchParams();
    for (const key of ["view", "month", "scope"]) {
      const value = searchParams.get(key);
      if (value) next.set(key, value);
    }
    navigate({ pathname: "/ask", search: `?${next.toString()}` });
  }, [navigate, searchParams]);

  function applySuggestedView(viewId) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("view", viewId);
      next.delete("entry_person");
      return next;
    });
  }

  const toggleMobileFilters = useCallback(() => {
    setShowMobileFilters((current) => !current);
  }, []);

  const refreshEntriesFilters = useCallback(() => (
    refreshEntriesPage({ bypassCache: true })
  ), [refreshEntriesPage]);

  // The shell's page retry reloads this route and hands the page back through
  // the owner's warm start, so the shell and the list recover together. If it
  // fails again, the shell's own page error takes over.
  const retryEntriesPageLoad = async () => {
    setIsRetryingPageLoad(true);
    try {
      await onRetryPageLoad();
    } finally {
      setIsRetryingPageLoad(false);
    }
  };

  // The phone island's second line: what narrows the list, in words
  // (entries-island-context.js); null while nothing does.
  const islandContext = useMemo(
    () => buildEntriesIslandContext({
      entryFilters,
      entryCount: filteredEntries.length,
      wallets,
      hasPeriod: Boolean(entriesPage.monthPage.rangeStartMonth),
      tripName
    }),
    [entriesPage.monthPage.rangeStartMonth, entryFilters, filteredEntries.length, tripName, wallets]
  );
  // Arriving from Ask, the From Ask chip names the filters and clears them,
  // so the island does not say the same again (one place for one filter),
  // but only when the chip names every filter: it does not name a trip, a
  // figure, a period of months or investment moves, which an Ask answer can
  // also set; then the island keeps its line. Covered, the chip carries the
  // row count and the island still announces it (App.jsx).
  const askChipNamesAll = showAskChip
    && !entryFilters.tripEventId
    && !entryFilters.figure
    && !entryFilters.investmentMovesIn
    && (!entriesPage.monthPage.rangeStartMonth || Boolean(entryFilters.dayFrom));
  const askChipCount = askChipNamesAll && islandContext ? filteredEntries.length : null;
  const filterStackProps = useMemo(() => ({
    island: islandContext && askChipNamesAll ? { ...islandContext, covered: true } : islandContext,
    tripName,
    onOpenTrips: openTripsSheet,
    showMobileFilters,
    activeEntryFilterCount,
    entryFilters,
    wallets,
    entryCategoryOptions,
    searchSuggestions: entrySearchSuggestions,
    hideSearch: true,
    hideToggle: filtersInSheet,
    hideRefresh: filtersInSheet,
    onToggleMobileFilters: toggleMobileFilters,
    onChangeFilter: updateEntryFilter,
    onChangeDays: updateEntryDays,
    onChangeSearch: updateEntrySearch,
    onResetFilters: resetEntryFilters,
    onRefresh: refreshEntriesFilters,
    onDone: filtersInSheet ? onCloseMobileContext : undefined
  }), [
    openTripsSheet,
    tripName,
    activeEntryFilterCount,
    entryCategoryOptions,
    entryFilters,
    islandContext,
    askChipNamesAll,
    onCloseMobileContext,
    refreshEntriesFilters,
    resetEntryFilters,
    entrySearchSuggestions,
    showMobileFilters,
    toggleMobileFilters,
    updateEntryDays,
    updateEntryFilter,
    updateEntrySearch,
    filtersInSheet,
    wallets
  ]);

  useEffect(() => {
    if (!onMobileFilterStateChange) {
      return undefined;
    }

    if (!filtersInSheet) {
      onMobileFilterStateChange(null);
      return undefined;
    }

    // On mobile the parent context owns the filter controls, so this effect
    // exports the current filter-stack props upward.
    onMobileFilterStateChange(filterStackProps);
  }, [filterStackProps, onMobileFilterStateChange, filtersInSheet]);

  useEffect(() => {
    if (!onMobileFilterStateChange) {
      return undefined;
    }
    return () => onMobileFilterStateChange(null);
  }, [onMobileFilterStateChange]);

  return (
    <article ref={newLook ? pageFlagRef(PAGE_FLAG.entriesPage) : undefined} className={`panel entries-panel-root${showAskChip && useMobileEntrySheet ? " has-ask-chip" : ""}`}>
      <div className="panel-head">
        <div>
          <h2>{messages.tabs.entries}</h2>
          <span className="panel-context">{entriesMessages.viewing(entryView.label)}</span>
        </div>
        {/* The one search, always in view (design.md "Entries search"): in
              the title row on a wide screen, the full width under the title on
              a phone, above the totals and filters, so finding an entry never
              starts with a scroll or a sheet. */}
        <div className="entries-search-row">
          <SearchFilterInput
            className="entries-search-top"
            label={messages.common.search}
            value={entryFilters.search}
            placeholder={entriesMessages.searchPlaceholder}
            suggestions={entrySearchSuggestions}
            listId="entries-search-suggestions"
            onChange={updateEntrySearch}
          />
        </div>
        <div className="scope-toggle pill-row scope-toggle-row desktop-scope-toggle">
          {entryView.monthPage.scopes.map((scope) => (
              <button
                key={scope.key}
                className={`pill scope-button ${scope.key === selectedScope ? "is-active" : ""}`}
                type="button"
                onClick={() => {
                  setSearchParams((current) => {
                    const next = new URLSearchParams(current);
                    next.set("entries_scope", scope.key);
                    return next;
                  });
                }}
              >
                {scope.label}
              </button>
          ))}
        </div>
      </div>

      {!showAskChip && (entryFilters.figure || entriesPage.monthPage.rangeStartMonth || entryFilters.dayFrom) ? (
        <EntriesFigureChip
          label={figureCopy.chipLabel([entryFilters.figure ? figureCopy.names[entryFilters.figure] : "", totalsModel.month].filter(Boolean))}
          clearLabel={figureCopy.clear}
          onClear={clearFigureFilters}
        />
      ) : null}

      {showAskChip ? (
        <EntriesAskChip
          searchParams={searchParams}
          accounts={accounts}
          people={people}
          floating={useMobileEntrySheet}
          count={useMobileEntrySheet ? askChipCount : null}
          onReturn={returnToAsk}
          onClear={clearAskFilters}
        />
      ) : null}

      {entriesLoadError ? (
        // The page on screen belongs to another month or view, so none of
        // its figures or rows may show here. Drafts and open sheets stay.
        <ErrorPanel
          className="entries-load-error"
          title={messages.common.pageLoadErrorTitleFor(messages.tabs.entries)}
          detail={messages.common.loadFailedDetail}
          technical={entriesLoadError.message}
          actions={[{
            label: isRetryingPageLoad ? messages.common.working : messages.common.retryPageLoad,
            onClick: () => void retryEntriesPageLoad(),
            disabled: isRetryingPageLoad,
            primary: true
          }]}
        />
      ) : (
        <>
          {(waitingTaps.length || waitingTapDoneLines.length) && !tripViewId ? (
            <Suspense fallback={null}>
              <WaitingTapCards
                taps={waitingTaps}
                doneLines={waitingTapDoneLines}
                today={todayInAppTimeZone()}
                moneyHidden={!areTotalsVisible}
                focusTapId={focusTapId}
                personStyle={getPersonColourVars}
                onSaved={handleWaitingTapSaved}
                onRemoved={handleWaitingTapRemoved}
              />
            </Suspense>
          ) : null}
          {tripViewId ? (
            <Suspense fallback={<div className="trip-lead" aria-busy="true" />}>
              <TripEventLead
                tripView={entriesPage.tripView}
                aggregateEntries={tripAggregateEntries}
                pageEntries={entriesPage.monthPage.entries}
                entryFilters={entryFilters}
                viewId={entryView.id}
                people={people}
                investmentAccountIds={investmentAccountIds}
                entryCount={filteredEntries.length}
                isMobile={useMobileEntrySheet}
                onClear={clearTripView}
                onPutAway={handlePutAwayTrip}
                onDelete={handleDeleteTrip}
                onChange={openChangeTrip}
                onCheckDates={openTripReview}
                onOpen={openTripPage}
              />
            </Suspense>
          ) : null}
          {tripViewId ? null : (
          <>
          <EntriesTotals
            model={totalsModel}
            showExpenseBreakdown={showExpenseBreakdown}
            onToggleExpenseBreakdown={toggleExpenseBreakdown}
            breakdownSummary={breakdownSummary}
            // The phone's filters live in the View and scope sheet; a wide
            // screen has the filter bar on the page.
            filtersValue={newLook ? (
              <Suspense fallback={describeEntryFilters(activeEntryFilterCount)}>
                <NewLookFilterWords share={stripBreakdown} filter={entryFilters.categories} activeFilterCount={activeEntryFilterCount} fallback={describeEntryFilters(activeEntryFilterCount)} />
              </Suspense>
            ) : describeEntryFilters(activeEntryFilterCount)}
            onOpenFilters={filtersInSheet ? onOpenMobileContext : undefined}
            onClearCategory={newLook && entryFilters.categories.length ? () => updateEntryFilter("category", []) : undefined}
            hideBreakdownRow={newLook}
          />

          {/* With money hidden the block could only say "Reveal money totals"
              above the entries the person came for (2026-12-18): Entries
              leaves it out; Summary keeps it. */}
          {areTotalsVisible ? (
            <FinancialInsight
              audienceName={entryView.id === "household" ? "" : entryView.label}
              checkIn={checkIn}
              onCheckInAction={handleCheckInAction}
              isCheckInActionShown={isCheckInActionShown}
              className="financial-insight-entries"
            />
          ) : null}
          </>
          )}
        </>
      )}

      <button
        type="button"
        data-entries-fab-trigger="true"
        className="entries-fab-trigger"
        onClick={openEntryComposer}
        aria-hidden="true"
        tabIndex={-1}
      />

      {newLook && !entriesLoadError && !tripViewId ? (
        <div className="entries-panel-new-look-strip">
          <Suspense fallback={null}>
            <NewLookStripFilter
              share={stripBreakdown}
              categories={categories}
              filter={entryFilters.categories}
              areTotalsVisible={areTotalsVisible}
              onFilter={(categoryNames) => updateEntryFilter("category", categoryNames)}
            />
          </Suspense>
        </div>
      ) : showExpenseBreakdown && !entriesLoadError ? (
        <EntriesBreakdownPanel
          expenseBreakdown={expenseBreakdown}
          categories={categories}
          selectedCategoryNames={entryFilters.categories}
          onChangeCategories={(categoryNames) => updateEntryFilter("category", categoryNames)}
        />
      ) : null}

      {!filtersInSheet && !entriesLoadError ? (
        <EntriesFilterStack {...filterStackProps} isPicking={pick.picking} onTogglePicking={togglePicking} />
      ) : null}

      {/* Beside the shell's pill, not in the card: the card's backdrop blur makes
          it the containing block of a fixed child, which put this pill over the
          card's own buttons. Hidden while the shell's pill shows
          (entries-route.css). */}
      {isEntriesPageLoading ? createPortal(
        <AppLoadingOverlay className="entries-page-loading" />,
        document.querySelector(".app-route-grid") ?? document.body
      ) : null}

      {showEntryComposer && !entryEditorInSheet ? (
        <EntryComposerInlineSection
          warningMessage={quickExpenseWarning}
          errorMessage={entrySubmitError}
          isSaveDisabled={isComposerSaveDisabled}
          isSaving={isSavingEntryDraft || isQuickExpenseSaving}
          entry={entryDraft}
          categories={categories}
          categoryOptions={categoryOptions}
          accountOptions={accountOptions}
          ownerOptions={ownerOptions}
          viewId={entryView.id}
          showSplitOptions={shouldShowComposerSplitOptions}
          splitOptionsProps={composerSplitOptionsProps}
          onChange={updateEntryDraft}
          onCategoryAppearanceChange={onCategoryAppearanceChange}
          onOwnerChange={updateEntryDraftOwner}
          onSplitPercentChange={updateEntryDraftSplit}
          onSave={() => void saveEntryDraftAndClearQuickExpense()}
          onCancel={closeEntryComposerAndClearQuickExpense}
        />
      ) : null}

      {showEntryComposer && canPortalEntryComposer && entryEditorInSheet ? createPortal(
        <EntryComposerMobileSection
          errorMessage={entrySubmitError || quickExpenseWarning}
          saveLabel={isSavingEntryDraft || isQuickExpenseSaving ? "Saving..." : "Save"}
          isSaveDisabled={isComposerSaveDisabled}
          isSubmitting={isSavingEntryDraft || isQuickExpenseSaving}
          entry={entryDraft}
          categories={categories}
          categoryOptions={categoryOptions}
          accountOptions={accountOptions}
          ownerOptions={ownerOptions}
          viewId={entryView.id}
          showSplitOptions={shouldShowComposerSplitOptions}
          splitOptionsProps={composerSplitOptionsProps}
          onChange={updateEntryDraft}
          onCategoryAppearanceChange={onCategoryAppearanceChange}
          onOwnerChange={updateEntryDraftOwner}
          onSplitPercentChange={updateEntryDraftSplit}
          onClose={closeEntryComposerAndClearQuickExpense}
          onSave={() => void saveEntryDraftAndClearQuickExpense()}
        />,
        document.body
      ) : null}

      {activeEditingEntry && canPortalEntryComposer && entryEditorInSheet ? createPortal(
        <EntryMobileSheet
          title="Edit entry"
          description={entriesMessages.editCard.sheetContext(
            activeEditingEntry.ownershipType === "shared" ? entriesMessages.shared : activeEditingEntry.ownerName,
            formatShortMonth(activeEditingEntry.date?.slice(0, 7))
          )}
          className="is-lead-sheet"
          headerAction={<TotalsVisibilityToggle className="totals-visibility-toggle--form" />}
          errorMessage={entrySubmitError || createdSplitActionError}
          errorContent={activeEntrySettlementLock
            ? <SettlementLockNotice lock={activeEntrySettlementLock} isUndoing={isUndoingEntrySettlementLock} onUndo={() => void undoEntrySettlementLock()} />
            : null}
          saveLabel={savingEntryId === activeEditingEntry.id ? messages.common.saving : "Save"}
          cancelLabel={hasEditingEntryChanges ? entriesMessages.cancelEdit : messages.common.close}
          isSaveDisabled={Boolean(savingEntryId) || Boolean(deletingEntryId) || !editingEntryCanSave}
          isSubmitting={Boolean(savingEntryId) || Boolean(deletingEntryId) || Boolean(addingToSplitsEntryId)}
          isDirty={hasEditingEntryChanges}
          // Its bar's Close (Cancel once changed) is the one way out; the
          // split chooser's bar steps back to it.
          closeInBar
          footerContent={mobileEditExpenseFooterMode === "picker" && activeEditingEntry.entryType === "expense"
            ? (
                <EntrySplitGroupPickerFooter
                  splitGroupId={mobileSplitGroupId}
                  splitGroupOptions={splitGroupOptions}
                  splitBasisPoints={mobileSplitBasisPoints}
                  sharePersonName={people[0]?.name ?? "First person"}
                  otherPersonName={people[1]?.name}
                  isWorking={addingToSplitsEntryId === activeEditingEntry.id}
                  isSplitSelectorOpen={isMobileSplitSelectorOpen}
                  onSplitSelectorOpenChange={setIsMobileSplitSelectorOpen}
                  onSelectSplitGroup={handleMobileSplitGroupSelection}
                  onSplitBasisPointsChange={setMobileSplitBasisPoints}
                  onConfirmSplit={() => void confirmMobileSplit()}
                  onCancelSplitPicker={resetMobileSplitPickerState}
                />
              )
            : (
                <div className="entry-edit-sheet-actions">
                  <BottomActions
                    destructive={(
                      <button
                        type="button"
                        className="lsd-quiet is-danger"
                        disabled={deletingEntryId === activeEditingEntry.id || savingEntryId === activeEditingEntry.id}
                        onClick={() => requestDeleteEntry(activeEditingEntry)}
                      >
                        {deletingEntryId === activeEditingEntry.id ? messages.common.working : entriesMessages.editCard.deleteEntry}
                      </button>
                    )}
                    secondary={(
                      <button type="button" className="lsd-quiet" onClick={closeEntryEditSheet}>
                        {hasEditingEntryChanges ? entriesMessages.cancelEdit : messages.common.close}
                      </button>
                    )}
                    primary={(
                      // The new look: Done (closes, no request) until something changes.
                      <SheetPrimaryButton
                        className="lsd-primary"
                        label={savingEntryId === activeEditingEntry.id ? messages.common.saving : "Save"}
                        disabled={Boolean(deletingEntryId) || !editingEntryCanSave}
                        busy={Boolean(savingEntryId)}
                        isDirty={hasEditingEntryChanges}
                        onDone={closeEntryEditSheet}
                      />
                    )}
                  />
                </div>
              )}
          onClose={closeEntryEditSheet}
          onSave={requestFinishEntryEdit}
        >
          <EntryEditCard
            layout="sheet"
            entry={activeEditingEntry}
            categories={categories}
            categoryOptions={categoryOptions}
            accountOptions={accountOptions}
            ownerOptions={ownerOptions}
            amountMinorValue={entryService.getTotalAmountMinor(activeEditingEntry)}
            amountInputValue={activeEditingEntry.amountInput}
            bankFactsLocked={activeEditingEntry.bankCertificationStatus === "statement_certified"}
            bankState={activeEditingEntryBankState}
            onChange={(patch) => updateEntry(activeEditingEntry.id, patch)}
            onAmountChange={(patch) => updateEntryAmount(activeEditingEntry.id, patch)}
            onCategoryAppearanceChange={onCategoryAppearanceChange}
            tripEventRow={renderTripEventRow(activeEditingEntry)}
            repeatsRow={renderRepeatsRow(activeEditingEntry)}
            onOwnerChange={(nextValue) => {
              if (nextValue === "Shared") {
                updateEntry(activeEditingEntry.id, { ownershipType: "shared", ownerName: undefined });
                return;
              }

              updateEntry(activeEditingEntry.id, { ownershipType: "direct", ownerName: nextValue });
            }}
            splitsRow={activeEditingEntry.entryType === "expense" ? (
              <EntrySplitsRow
                isLinked={Boolean(activeLinkedSplitExpenseId)}
                isWorking={addingToSplitsEntryId === activeEditingEntry.id || savingEntryId === activeEditingEntry.id}
                isRemoving={Boolean(activeLinkedSplitExpenseId) && deletingCreatedSplitId === activeLinkedSplitExpenseId}
                onViewSplit={() => openCreatedSplit(activeEditingEntry.id, activeLinkedSplitExpenseId)}
                onRemoveFromSplits={() => requestDeleteCreatedSplit(activeEditingEntry.id, activeLinkedSplitExpenseId)}
                onAddToSplits={() => {
                  setMobileSplitGroupId("");
                  setIsMobileSplitPickerOpen(true);
                  setIsMobileSplitSelectorOpen(true);
                }}
                quickAddLabel={quickSplitGroup ? splitShareCopy.quickAdd(quickSplitGroup.name) : ""}
                quickAddTitle={quickSplitGroup ? splitShareCopy.quickAddTitle(quickSplitGroup.name) : ""}
                onQuickAddToSplits={quickSplitGroup
                  ? () => void handleAddEntryToSplits(activeEditingEntry, quickSplitGroup.id, 5000)
                  : undefined}
              />
            ) : null}
            transferTools={(
              <EntryTransferTools
                entry={activeEditingEntry}
                categoryOptions={categoryOptions}
                transferCandidates={activeEditingEntry.entryType === "transfer" ? getTransferCandidatesForEntry(activeEditingEntry) : []}
                transferDialogEntryId={transferDialogEntryId}
                transferSettlementDrafts={transferSettlementDrafts}
                linkingTransferEntryId={linkingTransferEntryId}
                settlingTransferEntryId={settlingTransferEntryId}
                refreshingTransferCandidatesEntryId={refreshingTransferCandidatesEntryId}
                transferCandidatesError={transferCandidateErrors[activeEditingEntry.id] ?? ""}
                onEnsureSettlementDraft={ensureTransferSettlementDraft}
                onTransferDialogEntryChange={setTransferDialogEntryId}
                onSettlementDraftChange={updateTransferSettlementDraft}
                onRefreshCandidates={refreshTransferCandidates}
                onLinkCandidate={linkTransferCandidate}
                onSettleTransfer={settleTransfer}
                showLabel={false}
                trigger={<EntryTransferMatchRow />}
              />
            )}
            transferPurposeRow={offersTransferPurpose(activeEditingEntry) ? (
              <EntryTransferPurposeRow
                entry={activeEditingEntry}
                categories={categories}
                isSheet
                onChange={setTransferPurpose}
              />
            ) : null}
          />
        </EntryMobileSheet>,
        document.body
      ) : null}

      {entriesLoadError ? null : groupedEntries.length ? (
        <EntriesDateGroups
          groupedEntries={groupedEntries}
          categories={categories}
          categoryOptions={categoryOptions}
          accountOptions={accountOptions}
          ownerOptions={ownerOptions}
          people={people}
          splitGroups={entriesPage.splitGroups}
          quickSplitGroup={quickSplitGroup}
          viewId={entryView.id}
          editingEntryId={editingEntryId}
          addingToSplitsEntryId={addingToSplitsEntryId}
          savingEntryId={savingEntryId}
          deletingEntryId={deletingEntryId}
          transferDialogEntryId={transferDialogEntryId}
          transferSettlementDrafts={transferSettlementDrafts}
          linkingTransferEntryId={linkingTransferEntryId}
          settlingTransferEntryId={settlingTransferEntryId}
          refreshingTransferCandidatesEntryId={refreshingTransferCandidatesEntryId}
          transferCandidateErrors={transferCandidateErrors}
          onBeginEntryEdit={beginEntryEdit}
          onChangeEntryCategory={changeEntryCategory}
          onCategoryAppearanceChange={onCategoryAppearanceChange}
          onUpdateEntry={updateEntry}
          onUpdateEntryAmount={updateEntryAmount}
          onUpdateEntrySplit={updateEntrySplit}
          onEnsureTransferSettlementDraft={ensureTransferSettlementDraft}
          onTransferDialogEntryChange={setTransferDialogEntryId}
          onUpdateTransferSettlementDraft={updateTransferSettlementDraft}
          onRefreshTransferCandidates={refreshTransferCandidates}
          getTransferCandidatesForEntry={getTransferCandidatesForEntry}
          onLinkTransferCandidate={linkTransferCandidate}
          onSettleTransfer={settleTransfer}
          onSetTransferPurpose={setTransferPurpose}
          createdSplitAction={createdSplitAction}
          deletingCreatedSplitId={deletingCreatedSplitId}
          onAddEntryToSplits={handleAddEntryToSplits}
          onRefreshSplitGroups={refreshLatestSplitGroups}
          onViewCreatedSplit={openCreatedSplit}
          onDeleteCreatedSplit={requestDeleteCreatedSplit}
          onDeleteEntry={requestDeleteEntry}
          onFinishEntryEdit={requestFinishEntryEdit}
          onCancelEntryEdit={closeEntryEditSheet}
          onRefreshEntries={refreshEntriesFromServerTruth}
          entrySubmitError={entrySubmitError}
          entrySettlementLock={activeEntrySettlementLock}
          isUndoingEntrySettlementLock={isUndoingEntrySettlementLock}
          onUndoEntrySettlementLock={() => void undoEntrySettlementLock()}
          hasEditingChanges={editingEntryCanSave}
          renderInlineEditor={!entryEditorInSheet}
          getTripChip={getTripChip}
          onOpenTripPicker={(entry, element) => openTripPicker([entry], element)}
          onAcceptTripSuggestion={acceptTripSuggestion}
          renderTripEventRow={renderTripEventRow}
          getRepeatSeries={getRepeatSeries}
          onOpenRepeat={openRepeatSheet}
          renderRepeatsRow={renderRepeatsRow}
          isPicking={pick.picking}
          pickedIds={pick.ids}
          onPickRow={handlePickRow}
          onPickDay={handlePickDay}
          pickDayLabel={useMobileEntrySheet ? tripEventsCopy.pickDay : tripEventsCopy.pickWholeDay}
        />
      ) : (
        <EntriesEmptyState
          suggestion={entriesEmptyStateSuggestion}
          hasFilters={activeEntryFilterCount > 0}
          onSwitchView={applySuggestedView}
          onAddEntry={openEntryComposer}
          onResetFilters={resetEntryFilters}
        />
      )}
      <LinkedNoteSyncDialog
        prompt={entryNoteSyncPrompt}
        isSubmitting={isSyncingEntryNote || Boolean(savingEntryId)}
        onCancel={() => setEntryNoteSyncPrompt(null)}
        onSaveOnly={() => void confirmEntryNoteSync({ updateLinked: false })}
        onUpdateBoth={() => void confirmEntryNoteSync({ updateLinked: true })}
      />
      <LinkedNoteSyncDialog
        prompt={entryCategorySyncPrompt}
        isSubmitting={isSyncingEntryCategory || Boolean(savingEntryId)}
        onCancel={() => setEntryCategorySyncPrompt(null)}
        onSaveOnly={() => void confirmEntryCategorySync({ updateLinked: false })}
        onUpdateBoth={() => void confirmEntryCategorySync({ updateLinked: true })}
      />
      {tripPicker.mounted ? (
        <Suspense fallback={null}>
          <TripEventPicker
            open={tripPicker.open}
            onOpenChange={(open) => setTripPicker((current) => ({ ...current, open }))}
            anchorRef={tripPickerAnchorRef}
            entries={tripPicker.entries}
            onSaved={handleTripEventSaved}
            onNew={openNewTrip}
            isMobile={useMobileEntrySheet}
          />
        </Suspense>
      ) : null}
      {tripsSheet.mounted ? (
        <Suspense fallback={null}>
          <TripEventsSheet
            open={tripsSheet.open}
            onOpenChange={(open) => setTripsSheet((current) => ({ ...current, open }))}
            viewId={entryView.id}
            month={selectedMonth}
            selectedScope={selectedScope}
            currentTripEventId={tripViewId}
            onChoose={chooseTripView}
            onOpen={openTripPage}
            footer={<button type="button" className="lsd-quiet" data-trip-new="" onClick={() => openNewTrip([])}>{tripEventsCopy.newRow}</button>}
            emptyActions={(
              <TripEventsEmptyActions
                onMakeFirst={() => openNewTrip([])}
                onStartFrom={(groupId) => openNewTrip([], groupId)}
              />
            )}
          />
        </Suspense>
      ) : null}
      {tripEditSheet.mounted ? (
        <Suspense fallback={null}>
          <TripEventEditSheet
            key={`${tripEditSheet.tripEvent?.id ?? "new"}-${tripEditSheet.startGroupId}-${tripEditSheet.entries.length}`}
            open={tripEditSheet.open}
            onOpenChange={(open) => setTripEditSheet((current) => ({ ...current, open }))}
            tripEvent={tripEditSheet.tripEvent}
            entries={tripEditSheet.entries}
            startGroupId={tripEditSheet.startGroupId}
            onSaved={handleTripEditSaved}
          />
        </Suspense>
      ) : null}
      {tripReviewSheet.mounted ? (
        <Suspense fallback={null}>
          <TripEventReviewSheet
            open={tripReviewSheet.open}
            onOpenChange={(open) => setTripReviewSheet((current) => ({ ...current, open }))}
            tripEvent={tripReviewSheet.tripEvent}
            onAdded={handleTripReviewAdded}
          />
        </Suspense>
      ) : null}
      {pick.picking && !entriesLoadError && canPortalEntryComposer ? createPortal(
        <Suspense fallback={null}>
          <EntriesPickBar
            rows={pickedEntries}
            summary={pickSummary}
            categories={categories}
            splitGroups={entriesPage.splitGroups}
            people={people}
            viewId={entryView.id}
            onAddedToSplits={handlePickedAddedToSplits}
            onPutOnTrip={putPickedOnTrip}
            onCategoryChanged={handlePickedCategoryChanged}
            onCancel={stopPicking}
          />
        </Suspense>,
        document.body
      ) : null}
      {tripNote ? (
        <Suspense fallback={null}>
          <TripEventNote key={tripNote.key} note={tripNote} onUndone={handleTripEventUndone} onDismiss={dismissTripNote} />
        </Suspense>
      ) : null}
      {repeatSheet ? (
        <Suspense fallback={null}>
          <RepeatsSheet
            series={repeatSheet.series}
            entry={repeatSheet.entry}
            today={todayInAppTimeZone()}
            saving={repeatSheet.saving}
            errorMessage={repeatSheet.error}
            onMark={(action, mark) => void saveRepeatMark(action, mark)}
            onClose={() => setRepeatSheet(null)}
          />
        </Suspense>
      ) : null}
      <EntriesDeleteConfirmationDialog
        confirmation={deleteConfirmation}
        isSubmitting={
          deleteConfirmation?.kind === "entry"
            ? deletingEntryId === deleteConfirmation.entry?.id
            : deletingCreatedSplitId === deleteConfirmation?.splitExpenseId
        }
        errorMessage={deleteConfirmation?.kind === "created-split" ? createdSplitActionError : deleteEntryError}
        onCancel={() => {
          setDeleteConfirmation(null);
          setDeleteEntryError("");
        }}
        onConfirm={() => void confirmDeleteAction({ withLinkedSplit: true })}
        onKeepSplit={() => void confirmDeleteAction({ withLinkedSplit: false })}
      />
    </article>
  );
}

// Nothing to list. With filters on, the way forward is to reset them; with
// none, it is to add an entry (or import a file, which the line says).
function EntriesEmptyState({ suggestion, hasFilters, onSwitchView, onAddEntry, onResetFilters }) {
  if (!suggestion) {
    return hasFilters ? (
      <EmptyState
        className="entries-empty-state"
        icon={<SearchX />}
        title={entriesMessages.noEntries}
        action={{ label: entriesMessages.resetFilters, onClick: onResetFilters }}
      >
        {entriesMessages.noEntriesFilteredDetail}
      </EmptyState>
    ) : (
      <EmptyState
        className="entries-empty-state"
        icon={<Inbox />}
        title={entriesMessages.noEntriesYet}
        action={{ label: entriesMessages.addEntry, onClick: onAddEntry }}
      >
        {entriesMessages.noEntriesYetDetail}
      </EmptyState>
    );
  }

  return (
    <EmptyState
      className="entries-empty-state"
      icon={<Inbox />}
      title={entriesMessages.walletViewMismatchTitle}
      action={{ label: entriesMessages.walletViewMismatchOwnerAction(suggestion.ownerLabel), onClick: () => onSwitchView(suggestion.ownerPersonId) }}
      secondary={{ label: entriesMessages.walletViewMismatchHouseholdAction, onClick: () => onSwitchView("household") }}
    >
      {entriesMessages.walletViewMismatchDetail(suggestion.walletLabel, suggestion.ownerLabel, suggestion.viewLabel)}
    </EmptyState>
  );
}

function useEntriesPageData({
  queryClient,
  view,
  entriesSourceView,
  selectedMonth,
  rangeStartMonth = "",
  tripEventId = "",
  externalRefreshToken,
  onInvalidateAppShellCache,
  runBackgroundRefresh
}) {
  const [owner] = useState(() => createEntriesDataOwner({
    initialPage: buildInitialEntriesPage(view),
    initialParams: buildEntriesPageParams({ viewId: view.id, month: view.monthPage.month })
  }));
  const { page: entriesPage, isLoading: isEntriesPageLoading, loadError: entriesLoadError } = useSyncExternalStore(
    owner.subscribe,
    owner.getSnapshot,
    owner.getSnapshot
  );
  const entriesPageParams = useMemo(
    () => {
      const params = buildEntriesPageParams({
        viewId: entriesSourceView.id,
        month: selectedMonth
      });
      // A period of months is its own request (and cache entry).
      if (rangeStartMonth) {
        params.set("from", rangeStartMonth);
      }
      // A trip view is its own request too (every entry on the trip).
      if (tripEventId) {
        params.set("trip", tripEventId);
      }
      return params;
    },
    [entriesSourceView.id, rangeStartMonth, selectedMonth, tripEventId]
  );
  const entriesPageCacheKey = entriesPageParams.toString();

  const clearEntriesPageCache = useCallback(() => {
    queryClient.cancelQueries({ queryKey: ["entries-page"] });
    queryClient.removeQueries({ queryKey: ["entries-page"] });
  }, [queryClient]);

  // This is the single network boundary for the panel. Everything else reads
  // from the owner or the react-query cache.
  const fetchEntriesPage = useCallback((params, { bypassCache = false, signal = undefined } = {}) => (
    fetchQueryWithLease(queryClient, {
      queryKey: queryKeys.entriesPage(params),
      bypassCache,
      signal,
      abortMessage: "Entries page request aborted.",
      // This panel has always used the client's default retry policy.
      retry: queryClient.getDefaultOptions().queries?.retry,
      fetcher: async ({ signal: requestSignal }) => {
        const response = await fetch(`/api/entries-page?${params.toString()}`, { cache: "no-store", signal: requestSignal });
        if (!response.ok) {
          throw new Error(await buildRequestErrorMessage(response, "Entries page failed."));
        }
        return response.json();
      }
    })
  ), [queryClient]);

  // Refreshes the month and view this callback was made for. The owner drops
  // it when the person has since moved on, so it cannot replace the newer
  // month's entries.
  const refreshEntriesPage = useCallback(async ({ bypassCache = false, invalidateAppShell = false } = {}) => {
    // A stale callback must not clear the new month's cache mid-load.
    if (!owner.isActive(entriesPageParams)) {
      return null;
    }
    if (bypassCache) {
      clearEntriesPageCache();
    }
    if (invalidateAppShell) {
      onInvalidateAppShellCache?.();
    }
    return owner.refresh({ params: entriesPageParams, fetchPage: fetchEntriesPage, bypassCache });
  }, [clearEntriesPageCache, entriesPageParams, fetchEntriesPage, onInvalidateAppShellCache, owner]);

  useEffect(() => {
    const initialPage = buildInitialEntriesPage(entriesSourceView);
    // The shell's warm start is one month; a period waits for its own load.
    if (initialPage.monthPage.month !== selectedMonth || rangeStartMonth || tripEventId) {
      return;
    }

    owner.seed(initialPage, entriesPageParams);
  }, [entriesPageCacheKey, entriesPageParams, entriesSourceView, owner, rangeStartMonth, selectedMonth, tripEventId]);

  // A failed load over rows that already belong to this month and view is a
  // background failure: the rows stay and the refresh notice offers a retry.
  const reportBackgroundLoadFailure = useStableHandler((error) => {
    void runBackgroundRefresh(
      () => Promise.reject(error),
      () => refreshEntriesPage({ bypassCache: true })
    );
  });

  useEffect(() => {
    const controller = new AbortController();
    const hasCachedPage = Boolean(queryClient.getQueryData(queryKeys.entriesPage(entriesPageParams)));
    owner.load({
      params: entriesPageParams,
      fetchPage: fetchEntriesPage,
      signal: controller.signal,
      showLoading: !hasCachedPage
    }).catch(reportBackgroundLoadFailure);

    return () => {
      controller.abort();
    };
  }, [entriesPageCacheKey, entriesPageParams, fetchEntriesPage, owner, queryClient, reportBackgroundLoadFailure]);

  // Another tab changed this month's entries: refresh in the background and
  // raise the refresh notice if that fails.
  useEffect(() => {
    if (!externalRefreshToken) {
      return;
    }

    void runBackgroundRefresh(() => refreshEntriesPage({ bypassCache: true }));
  }, [externalRefreshToken, refreshEntriesPage, runBackgroundRefresh]);

  return {
    entriesPage,
    isEntriesPageLoading,
    entriesLoadError,
    refreshEntriesPage
  };
}

// The URL is the filter's one source (entry-filter-params.js, shared with
// the Ask page's answers). Each value keeps its identity while the URL
// says the same, so the derived rows are not recomputed on unrelated
// param changes.
function useEntriesSearchFilters(searchParams, defaultScope) {
  const searchParamsKey = searchParams.toString();
  const read = readEntriesFilterParams(searchParams, defaultScope);
  const { selectedScope } = read;
  const walletFilterKey = read.entryFilters.wallets.join("\u0000");
  const categoryFilterKey = read.entryFilters.categories.join("\u0000");
  const entryIdFilterKey = read.entryFilters.entryIds.join("\u0000");
  const { type, search: searchQuery, minAmountMinor, maxAmountMinor, investmentMovesIn, figure, tripEventId, dayFrom, dayTo } = read.entryFilters;
  const entryFilters = useMemo(
    () => read.entryFilters,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [categoryFilterKey, dayFrom, dayTo, entryIdFilterKey, figure, investmentMovesIn, maxAmountMinor, minAmountMinor, searchQuery, tripEventId, type, walletFilterKey]
  );

  return {
    searchParamsKey,
    selectedScope,
    walletFilters: entryFilters.wallets,
    walletFilterKey,
    searchQuery,
    entryFilters
  };
}

function getEntriesEmptyStateSuggestion({ accounts, people, walletFilters, filteredEntries, viewId, searchParams }) {
  if (
    viewId === "household"
    || filteredEntries.length
    || walletFilters.length !== 1
    || searchParams.getAll("entry_category").length
    || searchParams.get("entry_type")
  ) {
    return null;
  }

  const currentPerson = people.find((person) => person.id === viewId);
  const explicitPersonFilter = searchParams.get("entry_person");
  if (explicitPersonFilter && explicitPersonFilter !== currentPerson?.name) {
    return null;
  }

  const selectedWallet = walletFilters[0];
  const account = accounts.find((item) => (
    item.id === selectedWallet
    || item.accountId === selectedWallet
    || item.name === selectedWallet
    || item.accountName === selectedWallet
  ));
  if (!account || account.isJoint || !account.ownerPersonId || account.ownerPersonId === viewId) {
    return null;
  }

  const owner = people.find((person) => person.id === account.ownerPersonId);
  if (!owner) {
    return null;
  }

  return {
    ownerPersonId: owner.id,
    ownerLabel: owner.name,
    viewLabel: currentPerson?.name ?? "this view",
    walletLabel: account.name ?? account.accountName ?? owner.name
  };
}

function buildQuickExpenseKey(searchParams) {
  return QUICK_EXPENSE_PARAMS.map((key) => `${key}=${searchParams.get(key) ?? ""}`).join("&");
}

function storeQuickExpenseDraft(key, draft, warning = "") {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.sessionStorage.setItem(QUICK_EXPENSE_DRAFT_STORAGE_KEY, JSON.stringify({
      key,
      draft,
      warning,
      createdAt: Date.now()
    }));
  } catch {
    // The URL flow still works without storage; storage only protects against a reload.
  }
}

function readStoredQuickExpenseDraft() {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const storedValue = window.sessionStorage.getItem(QUICK_EXPENSE_DRAFT_STORAGE_KEY);
    if (!storedValue) {
      return null;
    }

    const parsed = JSON.parse(storedValue);
    if (
      !parsed?.draft
      || typeof parsed.key !== "string"
      || Date.now() - Number(parsed.createdAt ?? 0) > QUICK_EXPENSE_DRAFT_STORAGE_TTL_MS
    ) {
      clearStoredQuickExpenseDraft();
      return null;
    }
    return parsed;
  } catch {
    clearStoredQuickExpenseDraft();
    return null;
  }
}

function clearStoredQuickExpenseDraft() {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.sessionStorage.removeItem(QUICK_EXPENSE_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage failures; this should not block entry editing.
  }
}

function getEntryBankState(entry) {
  if (entry.bankCertificationStatus === "statement_certified") {
    return {
      label: entry.bankCertificationLabel ?? "Statement certified",
      title: entry.statementCertifiedAt
        ? `Bank facts certified ${formatService.formatDateOnly(entry.statementCertifiedAt.slice(0, 10))}`
        : "Bank facts are locked by a saved statement.",
      className: "is-statement-certified"
    };
  }

  if (entry.bankCertificationStatus === "import_provisional") {
    return {
      // Plain words, whatever older label the server sends (bank-state-copy.js).
      label: bankStateCopy.imported,
      title: entry.importedSourceLabel
        ? `Imported from ${entry.importedSourceLabel}; final statement can still certify it.`
        : "Imported working row; final statement can still certify it.",
      className: "is-import-provisional"
    };
  }

  return {
    label: bankStateCopy.manual,
    title: "Manual row; a later bank import or statement should match or certify it.",
    className: "is-manual-provisional"
  };
}

function buildInitialEntriesPage(view) {
  return {
    viewId: view.id,
    label: view.label,
    splitGroups: view.splitsPage.groups.map((group) => ({
      id: group.id,
      name: group.name,
      isDefault: group.isDefault
    })),
    monthPage: {
      month: view.monthPage.month,
      selectedPersonId: view.monthPage.selectedPersonId,
      selectedScope: view.monthPage.selectedScope,
      scopes: view.monthPage.scopes,
      entries: view.monthPage.entries
    },
    ...(view.tripEvents ? { tripEvents: view.tripEvents } : {})
  };
}

