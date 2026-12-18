import * as Popover from "@radix-ui/react-popover";
import { ArrowUp, Camera, ClipboardPaste, Image, Maximize2, Mic, Plus, SquarePen } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import {
  addSavedEntryToSplits,
  applyPlanChanges,
  requestEntryDraft,
  requestInsightExplanation,
  requestMoneyAnswer,
  requestPlanDraft,
  linkSavedTransfer,
  requestReceiptRead,
  resolveSkewCandidate,
  rememberCashWallet,
  saveCardEntry,
  undoSavedEntry,
  updateSavedEntryCard,
  updateSavedEntryCategory
} from "./ask-api";
import {
  acceptCardSuggestion,
  acceptSplitSuggestion,
  answerCardQuestion,
  applyEntryDraft,
  applyReceiptRead,
  buildCardCreateDraft,
  cardFromSavedEntry,
  chooseTransferMatch,
  createAskCard,
  declineCardSuggestion,
  declineSplitSuggestion,
  isCardEmpty,
  isUnchangedSinceUndo,
  markCardSaved,
  markCardSaveFailed,
  markCardSaving,
  markCardUndone,
  resolveShareGroupId,
  setCardField,
  setCardVariant,
  setShare,
  swapTransferDirection,
  validateCard
} from "./ask-card-model";
import { AskAnswerCard } from "./ask-answer-card";
import { ASK_SPLIT_DRAFT_STATE_KEY, buildAskSplitFormDraft } from "./ask-split-form-handoff";
import { buildTurnFocus, buildTurnHistory, effectiveChange, linkTurnMatch, removeSplitExpense, requestAskTurn, runChangeSteps, saveChangeRule, saveSettlementDraft, saveSplitProposal, selectedChoiceId, withSettlementRequestId } from "./ask-turn-api";
import { AskChangeCard, AskMatchesCard, AskSettlementDraftCard, AskSplitProposalCard, openPageOf } from "./ask-turn-cards";
import { AskMoneyAnswerCard, AskSkewCheckCard } from "./ask-money-answer-card";
import { AskInsightAnswerCard } from "./ask-insight-answer-card";
import { buildInsightAnswer, insightExplainBody, readInsightHandoff } from "./ask-insight-answer";
import { skewCheckLabels } from "./ask-skew-check";
import { readAnswerIntent } from "../domain/ask-answer-intent";
import { readCommandIntent } from "../domain/ask-rules-intent";
import { mentionsPlanOrMonth, readPlanRequest } from "../domain/plan-draft-reader";
import { AskPlanDraftCard } from "./ask-plan-draft-card";
import { useMoneyPrivacy } from "./money-privacy";
import { moneyWithCurrency } from "./formatters";
import { AskBriefCard } from "./ask-brief-card";
import { RemindersBlock } from "./reminders-block";
import { AskClaudeCreditNotice } from "./claude-credit-notice";
import { askConversationKey, getAskConversationStore } from "./ask-conversation-store";
import { useAskThreadRecorder } from "./ask-thread-recorder";
import { getAskDockStore } from "./ask-dock-state";
import { planAskBack, readAskOrigin, rememberAskOrigin } from "./ask-origin";
import { applyFilterOption, readFilterRequest } from "./ask-filter-reader";
import { buildEntriesFilterSearch } from "./entry-filter-params";
import { formatFilterView } from "./copy/entry-filter-copy";
import { onlyEntryOfAnswer, readCachedSplitGroups, useAskEntriesPage } from "./ask-data";
import { AskCardRows, AskEntryCard, partnerName } from "./ask-entry-card";
import { buildChipRow, findActiveItem, pendingAfterCardChange, withReceiptChips } from "./ask-chips";
import { findThreadFocus, rememberThreadChildren, scrollThreadToNews, watchReadingBack } from "./ask-thread-scroll";
import { dropReceiptPhoto, fingerprintPhoto, hasReceiptPhoto, holdReceiptPhoto, requestReceiptMatch, runReceiptQueue } from "./ask-receipt-batch";
import {
  addReceiptPhotos,
  allowAutoNext,
  findReceipt,
  finishReceipt,
  newReceiptId,
  nextReadyReceipt,
  noteReceipt,
  openReceipt,
  openReceiptItem,
  receiptProgress,
  reopenReceipt,
  retryReceipt,
  reviewSkippedReceipts
} from "./ask-receipt-queue";
import { AskReceiptQueueList } from "./ask-receipt-queue-list";
import { AskReceiptItems } from "./ask-receipt-items";
import { setReceiptItemOwner } from "./ask-receipt-items-card";
import { RECEIPT_BATCH_MAX } from "../domain/receipt-batch-config";
import { RECEIPT_IMAGE_MAX_BYTES } from "../domain/request-limits";
import { BottomActions } from "./ui/lead-support-detail";
import { LimitHint } from "./limit-hint";
import { ASK_MESSAGE_MAX, askMessageLength, limitState, receiptSizePlan } from "./input-limits";
import { limitsCopy } from "./copy/limits-copy";
import { createPressGesture, createVoiceController, joinSpokenText } from "./ask-voice";
import { askCopy, formatShortMonth } from "./copy/ask-copy";
import { askPlanCopy, formatMonthYear } from "./copy/ask-plan-copy";
import { EmptyState } from "./ui-states";
import { messages } from "./copy/en-SG";
import { todayInAppTimeZone } from "./app-dates";
import { useRouteWorkReport } from "./use-route-work-status";
import { useAskCardSuggestion } from "./use-ask-card-suggestion";
import { useAskSplitSuggestion } from "./use-ask-split-suggestion";
import { useAskHabits } from "./use-ask-habits";
import { rememberAlias } from "./ask-habits-api";
import { AskDoneForYou, AskDoneInline, AskSuggestionRow } from "./ask-habits-ui";
import { patchCardAfterAuto, patchCardAfterUndo } from "./ask-habits-card";
import { useAskTransferMatch } from "./use-ask-transfer-match";
import { CategoryPickerHost } from "./category-picker-host";
import { AskTransferMatchRows } from "./ask-transfer-choices";
import { NO_OTHER_SIDE, transferLinkBody } from "./ask-transfer-match";
import { buildTripAnswer, tripAnswerPageParams } from "./ask-trip-answer";
import { forgetTripEvents } from "./trip-events-api";
import { useAskKeyboardFit } from "./use-ask-keyboard-fit";
// The Ask page's styles ship with its route, never with the first screen.
import "./ask-route.css";

// The cash pad (design.md "Cash pad") ships in Ask's lazy chunk: a chunk of
// its own split the first screen's shared code into one more file.
import { amountOpensPad, emptyEntrySitsLow, PAD_SHOWN_STATE, justPaidLeads, newEntryPadConfig, shouldOpenPadOnArrival } from "./new-entry-pad";
import { isMobileLayout, useIsMobileLayout } from "./use-viewport";
import { keepWaitingCash, readCashQueue, subscribeCashSent, wasCashSent } from "./cash-queue";
import { savedWhat } from "./cash-pad-model";
import { cashPadCopy } from "./copy/cash-pad-copy";
import { canCardWait, waitingItemForCard } from "./ask-waiting";
import { AskWaitingList } from "./ask-waiting-list";
import { useNewLook, useNewLookSettingsStyles } from "./new-look-switch";

// Just paid is its own lazy chunk (design.md "Cash pad"): the new look's +
// opens it straight over Entries without Ask (App.jsx). Ask starts it with
// its own chunk, so the pad is ready when Ask opens it on arrival.
const loadCashPad = () => import("./cash-pad-sheet");
const CashPadSheet = lazy(loadCashPad);
void loadCashPad().catch(() => undefined);

// Waiting cash payments are sent from App.jsx through this chunk.
export { flushCashQueue } from "./cash-queue";

// The desktop dock around this conversation loads in this chunk (ask-dock.jsx).
export { default as AskDockPanel } from "./ask-dock-panel";
// Ask threads for the new-look shell (ask-threads.js), in the Ask chunk only.
export { AskArchivedThreads, AskThreadsList } from "./ask-threads-list";
export { askThreadChipLabel, askThreadPageKey } from "./ask-threads";
export { askThreadPageFrom, getAskThreads, resumeAskThread, startAskFromInsights } from "./ask-thread-recorder";
// The new look's Ask layer rests on the phone keyboard with it
// (new-look-shell.jsx): it comes with Ask's files, not the shell's.
export { attachKeyboardInset } from "./use-keyboard-inset";

// The Ask page (design.md "Ask page"; docs/flows/ask-flow.md). One page,
// three ways in:
// - the Ask tab: a "since you last looked" card from the Money insights
//   already loaded, then the conversation (chat mode);
// - the Entries + button (?mode=add&from=entries) and the Splits receipt
//   button (?mode=expense&from=splits): a new entry card (add mode);
// - the Apple Pay Shortcut (?saved_entry=<id>): that saved entry's card.
// A typed sentence or a receipt photo fills the card through the optional
// readers in ask-api.js; the card always works by hand. The composer's mic
// (ask-voice.js) only fills the message box: the person checks and sends. Saving goes through
// the Entries composer's create path.
// On a desktop the same page also renders beside another page, in the Ask
// dock (ask-dock.jsx): `placement` "docked" or "popup", with the way in
// (`intent`) held by the dock instead of the URL, so a chip that would open
// /ask changes the dock's conversation and the page beside it stays.
export function AskPanel(props) {
  useNewLookSettingsStyles();
  const [searchParams] = useSearchParams();
  const intent = props.intent ?? readAskIntent(searchParams);
  const conversationKey = askConversationKey(intent);
  // New chat remounts the conversation over a cleared store entry.
  const [chatRound, setChatRound] = useState(0);
  // An unsaved card is never lost to New chat (Ask audit A10): it is put
  // aside with the new conversation, which offers Bring it back.
  const [asideCard, setAsideCard] = useState(null);
  const startNewChat = useCallback(() => {
    const store = getAskConversationStore();
    const before = store.read(conversationKey);
    const unsaved = before?.card && before.card.status === "draft" && !isCardEmpty(before.card) ? before.card : before?.asideCard ?? null;
    store.clear(conversationKey);
    setAsideCard(unsaved);
    setChatRound((round) => round + 1);
  }, [conversationKey]);
  // Each way in has its own conversation, kept in the Ask conversation
  // store (ask-conversation-store.js), so leaving Ask and coming back, or
  // reloading the tab, picks it up where it was.
  return <AskConversation key={`${conversationKey}|${chatRound}`} {...props} intent={intent} conversationKey={conversationKey} onNewChat={startNewChat} asideCard={chatRound ? asideCard : null} />;
}

export { askConversationKey };

export function readAskIntent(searchParams) {
  const mode = searchParams.get("mode");
  return {
    mode: mode === "add" || mode === "expense" ? mode : "chat",
    from: ["entries", "splits", "ask", "shortcut"].includes(searchParams.get("from")) ? searchParams.get("from") : "",
    savedEntryId: searchParams.get("saved_entry") ?? "",
    splitGroupId: searchParams.get("split_group") ?? ""
  };
}

// Ids stay unique across reloads: a conversation restored from the tab's
// sessionStorage keeps the ids it had.
const THREAD_ID_PREFIX = Math.random().toString(36).slice(2, 8);
let nextThreadId = 0;
function threadItem(kind, fields = {}) {
  nextThreadId += 1;
  return { id: `ask-${THREAD_ID_PREFIX}-${nextThreadId}`, kind, ...fields };
}

// The page's conversation, read from and written to the Ask conversation
// store. `restored` says the store already had it (the person came back);
// one this page itself just made is not "restored", even when React runs
// the initializer twice (StrictMode).
const conversationsMadeHere = new WeakSet();
function useAskConversation(store, key, create) {
  const [initial] = useState(() => {
    const before = store.read(key);
    const conversation = store.begin(key, create);
    if (conversation !== before) {
      conversationsMadeHere.add(conversation);
    }
    return { conversation, restored: conversation === before && !conversationsMadeHere.has(conversation) };
  });
  const read = useCallback(() => store.read(key) ?? initial.conversation, [initial, key, store]);
  const conversation = useSyncExternalStore(store.subscribe, read, read);
  return { conversation, restored: initial.restored };
}

// Insight questions already asked from history state (a phone's "Ask about
// this"): StrictMode runs the effect twice before the state is replaced.
// The same for a lead's question (askQuestion in history state).
const askedInsightHandoffs = new WeakSet();

// A typed line that reads as a question rather than something to add.
function looksLikeQuestion(text) {
  return /\?\s*$/.test(text) || /^(how|what|when|where|why|which|who|did|do|does|is|are|can|show)\b/i.test(text.trim());
}

function sessionStore() {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function AskConversation({
  intent,
  conversationKey,
  onNewChat,
  asideCard: newChatAsideCard = null,
  view,
  selectedMonth,
  selectedScope,
  accounts,
  categories,
  people,
  trackedMonths = undefined,
  shortcutSettings,
  fetchEntriesPage,
  onEntryMutation,
  onSplitMutation,
  onSettingsMutation = undefined,
  runBackgroundRefresh,
  fetchRequiredQuery,
  routeUsable = false,
  placement = "page",
  canExpand = false
}) {
  const queryClient = useQueryClient();
  const { areTotalsVisible } = useMoneyPrivacy();
  // Beside another page (the desktop dock) rather than at /ask.
  const inDock = placement !== "page";
  const location = useLocation();
  // The Claude credit status is read once Ask is first usable, never while
  // it loads; later busy moments (a card being edited) do not hide it.
  const [creditStatusEnabled, setCreditStatusEnabled] = useState(routeUsable);
  if (routeUsable && !creditStatusEnabled) {
    setCreditStatusEnabled(true);
  }
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // The Imports done card's "See them": Done for you opens on that file.
  const doneGroupId = searchParams.get("done") ?? "";
  const [today] = useState(() => todayInAppTimeZone());
  const context = useMemo(() => ({
    accounts,
    categories,
    people,
    viewId: view.id,
    today,
    defaultAccountPriorityIds: shortcutSettings?.defaultAccountPriorityIds ?? []
  }), [accounts, categories, people, shortcutSettings, today, view.id]);
  const isShortcut = Boolean(intent.savedEntryId);
  const isAddMode = intent.mode !== "chat";
  // The conversation lives in the store, so a reader result or a save that
  // lands after the person has left still lands in it.
  const store = getAskConversationStore();
  const { conversation, restored } = useAskConversation(store, conversationKey, () => ({
    intent,
    thread: isShortcut
      ? [threadItem("status", { text: askCopy.notes.shortcutLoading })]
      : newChatAsideCard ? [threadItem("note", { text: askCopy.notes.cardSetAside, tone: "calm" })] : [],
    card: isAddMode ? createAskCard(context, { mode: intent.mode, splitGroupId: intent.splitGroupId }) : null,
    cardSlot: 0,
    composerText: "",
    pending: null,
    ...(newChatAsideCard ? { asideCard: newChatAsideCard } : {}),
    scrollFromBottom: 0
  }));
  const { card, thread, composerText } = conversation;
  // Where the card sits in the conversation: after the messages that made
  // it, before what happened to it since (saved, undone).
  const cardSlot = conversation.cardSlot;
  const pending = conversation.pending;
  const updateConversation = useCallback((updater) => store.update(conversationKey, updater), [conversationKey, store]);
  // With the new look, a chat is also kept as an Ask thread on this device,
  // tied to the page it started on (ask-threads.js).
  useAskThreadRecorder({
    enabled: intent.mode === "chat" && !isShortcut,
    conversation,
    updateConversation,
    pathname: location.pathname,
    search: location.search,
    month: selectedMonth,
    viewId: view.id
  });
  const setCard = useCallback((value) => updateConversation((current) => ({
    ...current,
    card: typeof value === "function" ? value(current.card) : value
  })), [updateConversation]);
  const setCardSlot = useCallback((value) => updateConversation((current) => ({ ...current, cardSlot: value })), [updateConversation]);
  const setComposerText = useCallback((value) => updateConversation((current) => ({ ...current, composerText: value })), [updateConversation]);
  const setPending = useCallback((value) => updateConversation((current) => ({ ...current, pending: value })), [updateConversation]);
  // Receipts sent in one go (ask-receipt-queue.js): kept in the conversation,
  // so a read that lands after the page has gone still lands here.
  const receipts = conversation.receipts ?? null;
  const setReceipts = useCallback((change) => updateConversation((current) => ({ ...current, receipts: change(current.receipts) })), [updateConversation]);
  // A "Waiting to send" line says "Sent" once its payment has gone (from
  // this page's send, now or before Ask opened), so the conversation never
  // says it is still waiting.
  const totalsVisibleRef = useRef(areTotalsVisible);
  totalsVisibleRef.current = areTotalsVisible;
  useEffect(() => {
    const markSent = (isSent) => updateConversation((current) => (current.thread.some((item) => item.waitingRequestId && isSent(item.waitingRequestId))
      ? {
        ...current,
        thread: current.thread.map((item) => (item.waitingRequestId && isSent(item.waitingRequestId)
          ? { ...item, text: cashPadCopy.waitingSent(savedWhat(item.waitingLabel, totalsVisibleRef.current)), waitingRequestId: undefined }
          : item))
      }
      : current));
    markSent(wasCashSent);
    return subscribeCashSent((requestId) => markSent((id) => id === requestId));
  }, [updateConversation]);
  const [working, setWorking] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  // Amount first (new-entry-pad.js): the Entries + on a phone opens the new
  // entry with Just paid already open, from the first paint.
  const padConfig = useMemo(() => newEntryPadConfig(), []);
  const isPhone = useIsMobileLayout();
  const arrivalOpensPad = !inDock && shouldOpenPadOnArrival({ intent, state: location.state, card, isPhone: isMobileLayout(), config: padConfig });
  const [cashPadOpen, setCashPadOpen] = useState(arrivalOpensPad);
  // How the quick pad opens: on the number pad, or (from the "need a few
  // words" reminder) on that person's list of payments to describe.
  const [cashPadStart, setCashPadStart] = useState({ startWith: "pad", personId: "" });
  // The + opens the pad once: this history entry is marked, so a reload or
  // coming back to it shows the entry, not the pad again.
  useEffect(() => {
    if (!arrivalOpensPad) return;
    setCashPadStart({ startWith: "pad", personId: "" });
    setCashPadOpen(true);
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: { ...location.state, [PAD_SHOWN_STATE]: true } });
  }, [arrivalOpensPad, location, navigate]);
  const [openPicker, setOpenPicker] = useState("");
  const [savedPicker, setSavedPicker] = useState(false);
  const [savedWalletPicker, setSavedWalletPicker] = useState(false);
  const [splitGroupsFromCache, setSplitGroupsFromCache] = useState(() => readCachedSplitGroups(queryClient, view.id));
  const objectUrlsRef = useRef([]);
  const chipsRef = useRef(null);
  const threadBoxRef = useRef(null);
  const threadEndRef = useRef(null);
  const descriptionRef = useRef(null);
  const amountRef = useRef(null);
  const noteRef = useRef(null);
  const savedWalletAnchorRef = useRef(null);
  const composerRef = useRef(null);
  const cameraInputRef = useRef(null);
  const attachInputRef = useRef(null);

  // Voice input: the controller is created once and reports through refs,
  // so its callbacks always reach this render's handlers.
  /** @type {import("react").MutableRefObject<{ onChange?: (state: any) => void, onTranscript?: (text: string, meta: { final: boolean }) => void, onNote?: (key: string) => void }>} */
  const voiceHandlersRef = useRef({});
  const voiceBaseRef = useRef("");
  const micPointerRef = useRef(false);
  const micRetryRef = useRef(false);
  const [voice] = useState(() => createVoiceController({
    onChange: (next) => voiceHandlersRef.current.onChange?.(next),
    onTranscript: (text, meta) => voiceHandlersRef.current.onTranscript?.(text, meta),
    onNote: (key) => voiceHandlersRef.current.onNote?.(key)
  }));
  const [micGesture] = useState(() => createPressGesture());
  const [voiceState, setVoiceState] = useState(() => voice.getState());
  const [voiceAnnouncement, setVoiceAnnouncement] = useState("");
  const voiceActive = ["starting", "listening", "transcribing"].includes(voiceState.status);

  // The month the card's entry lands in: the Entries page DTO of that month
  // holds the split groups and, after a save, the saved row.
  const cardMonth = (card?.fields.date || today).slice(0, 7);
  // The Shortcut's entry month as the link gave it: the shell may later
  // move the URL to a month it tracks, but the entry stays in its own.
  const [shortcutMonth] = useState(() => searchParams.get("month") ?? selectedMonth);
  const entriesMonth = isShortcut ? shortcutMonth : cardMonth;
  const needsEntriesPage = isShortcut || (card?.variant === "expense" && card.status === "draft" && !splitGroupsFromCache);
  const entriesPage = useAskEntriesPage({ queryClient, fetchEntriesPage, viewId: view.id, month: entriesMonth, enabled: needsEntriesPage });
  const splitGroups = useMemo(
    () => entriesPage.page?.splitGroups?.map((group) => ({ id: group.id, name: group.name, lastAddedAt: group.lastAddedAt })) ?? splitGroupsFromCache ?? [],
    [entriesPage.page, splitGroupsFromCache]
  );
  // "You usually split this with …": from the household's own split
  // history, read-only (DOMAIN.md "Split Suggestion").
  const historySplitSuggestion = useAskSplitSuggestion({ card, context, splitGroups });
  // "Past Grab entries were on Citi Rewards. Was this on that card too?":
  // the card the household usually pays this shop with, read-only (DOMAIN.md
  // "Card Suggestion"). It only asks; the card changes on the person's Yes.
  const cardSuggestion = useAskCardSuggestion({ card, context });
  // Ask's habits for the saved card: the one quiet suggestion row, and what
  // Ask did by itself with its Undo (docs/flows/ask-flow.md "Hands-off").
  const habits = useAskHabits({
    entryId: card?.status === "saved" ? card.saved?.entryId ?? "" : "",
    applyCategory: (categoryName) => changeSavedCategory(categoryName),
    applyShare: (splitGroupId, splitBasisPoints) => shareSavedEntry(splitGroupId, splitBasisPoints),
    onChanged: () => {
      const month = (card?.fields.date ?? today).slice(0, 7);
      onEntryMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      onSplitMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      void runBackgroundRefresh(entriesPage.refresh);
    },
    onApplied: (applied) => setCard((current) => applied.reduce(patchCardAfterAuto, current)),
    onUndone: (item) => setCard((current) => patchCardAfterUndo(current, item))
  });
  // One suggestion about splitting: the habit's, when there is one.
  const splitSuggestion = habits.suggestion?.split ? null : historySplitSuggestion;
  // The other side of a draft transfer, from the Entries transfer dialog's
  // own search (docs/flows/ask-flow.md "Transfers: the other side").
  const transferMatch = useAskTransferMatch({ card });

  useRouteWorkReport({
    ready: true,
    busy: Boolean(working) || voiceActive || card?.status === "saving" || Boolean(card?.touched && card.status === "draft")
  });

  // The place the + kept rides on this history entry; it is also kept for
  // the tab's session, for a way back after the entry has lost it (the Ask
  // tab reopening the card).
  useEffect(() => {
    if (!inDock) {
      rememberAskOrigin(sessionStore(), location.state?.askOrigin);
    }
  }, [inDock, location.state]);

  // Leaving the page keeps the conversation in the store, with how far up
  // the person had scrolled. Photos live in memory only while the page
  // shows them: their thumbnails leave the conversation with the page.
  useEffect(() => () => {
    const box = threadBoxRef.current;
    const scrollFromBottom = box && box.scrollHeight > box.clientHeight ? box.scrollHeight - box.scrollTop - box.clientHeight : 0;
    store.leave(conversationKey, { scrollFromBottom });
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current = [];
  }, [conversationKey, store]);

  // Coming back: the conversation opens where it was, near the bottom. The
  // "since you last looked" card can arrive a moment later and push the
  // bottom down, so the place is kept for a second unless the person
  // scrolls first.
  const [restoredScroll] = useState(() => (restored ? conversation.scrollFromBottom ?? 0 : null));
  // What was already there when the person came back shows at once, with
  // no arrival motion; only what is new arrives.
  const [settledIds] = useState(() => new Set(restored ? thread.map((item) => item.id) : []));
  const [cardWasSettled] = useState(() => restored && Boolean(card));
  useLayoutEffect(() => {
    const box = threadBoxRef.current;
    if (restoredScroll === null || !box) {
      return undefined;
    }
    const place = () => {
      if (box.scrollHeight > box.clientHeight + 1) {
        box.scrollTop = box.scrollHeight - box.clientHeight - restoredScroll;
      } else {
        threadEndRef.current?.scrollIntoView?.({ block: "end" });
      }
    };
    place();
    let stopped = false;
    let frames = 0;
    let lastHeight = box.scrollHeight;
    let frame = 0;
    const stop = () => { stopped = true; };
    const follow = () => {
      if (stopped || frames > 60) return;
      frames += 1;
      if (box.scrollHeight !== lastHeight) {
        lastHeight = box.scrollHeight;
        place();
      }
      frame = window.requestAnimationFrame(follow);
    };
    frame = window.requestAnimationFrame(follow);
    box.addEventListener("wheel", stop, { passive: true });
    box.addEventListener("touchstart", stop, { passive: true });
    window.addEventListener("keydown", stop);
    return () => {
      window.cancelAnimationFrame(frame);
      box.removeEventListener("wheel", stop);
      box.removeEventListener("touchstart", stop);
      window.removeEventListener("keydown", stop);
    };
  }, [restoredScroll]);

  useEffect(() => {
    if (!splitGroupsFromCache && entriesPage.page?.splitGroups) {
      setSplitGroupsFromCache(entriesPage.page.splitGroups.map((group) => ({ id: group.id, name: group.name, lastAddedAt: group.lastAddedAt })));
    }
  }, [entriesPage.page, splitGroupsFromCache]);

  // The Shortcut's saved entry becomes a saved card once its month loads
  // (once: a restored conversation already has it).
  const shortcutHandledRef = useRef(restored && thread.some((item) => item.kind !== "status"));
  useEffect(() => {
    if (!isShortcut || shortcutHandledRef.current || entriesPage.status === "loading" || entriesPage.status === "idle") {
      return;
    }
    shortcutHandledRef.current = true;
    const entry = entriesPage.page?.monthPage?.entries?.find((item) => item.id === intent.savedEntryId);
    const next = [threadItem("note", { text: entry ? askCopy.notes.shortcutSaved : askCopy.notes.shortcutMissing })];
    const savedCard = entry ? cardFromSavedEntry(entry, context) : null;
    updateConversation((current) => ({
      ...current,
      thread: next,
      cardSlot: 1,
      card: savedCard ? { ...savedCard, saved: { ...savedCard.saved, splitGroupName: entry.linkedSplitGroupName ?? "" } } : current.card
    }));
  }, [context, entriesPage.page, entriesPage.status, intent.savedEntryId, isShortcut, updateConversation]);

  // The page opens at the top. Later, the person's newest message scrolls
  // to the top of the conversation (so the card it filled sits under it),
  // and any other news to the bottom; motion only when the person allows it.
  // A status line ("Reading your receipt…") coming or going moves nothing.
  const settledLength = thread.filter((item) => item.kind !== "status").length;
  const scrolledThreadRef = useRef({ length: settledLength, status: card?.status ?? "", card, children: /** @type {WeakSet<Element> | null} */ (null) });
  // What the page opened with is not news.
  useLayoutEffect(() => {
    scrolledThreadRef.current.children ??= rememberThreadChildren(threadBoxRef.current);
  }, []);
  // Scrolled up to read back: a reply that arrives then stays where it lands
  // and the conversation does not move (design.md "Ask conversation scroll").
  const readingBackRef = useRef(/** @type {ReturnType<typeof watchReadingBack> | null} */ (null));
  useEffect(() => {
    const watcher = watchReadingBack(threadBoxRef.current);
    readingBackRef.current = watcher;
    return () => {
      watcher.detach();
      readingBackRef.current = null;
    };
  }, []);
  useEffect(() => {
    const previous = scrolledThreadRef.current;
    const settled = thread.filter((item) => item.kind !== "status");
    const box = threadBoxRef.current;
    const justSaved = card?.status === "saved" && previous.status !== "saved";
    if (settled.length <= previous.length && !justSaved) {
      // The card a reply changes may land a moment before the reply's
      // words: it still counts as changed when they arrive.
      scrolledThreadRef.current = { ...previous, length: settled.length, status: card?.status ?? "" };
      return;
    }
    scrolledThreadRef.current = { length: settled.length, status: card?.status ?? "", card, children: rememberThreadChildren(box) };
    const behavior = prefersReducedMotion() ? "auto" : "smooth";
    const newItems = settled.slice(previous.length);
    const lastMine = [...newItems].reverse().find((item) => item.kind === "me");
    if (lastMine) {
      readingBackRef.current?.reset();
    } else if (readingBackRef.current?.readingBack()) {
      return;
    }
    // A money answer or the check before it arrives after its question, and
    // is often taller than the screen: the question right above it (else
    // the card itself, after a check) goes to the top, so its lead shows.
    // A plan draft too: the question, its intro note, then the card.
    const money = [...newItems].reverse().find((item) => item.kind === "money-answer" || item.kind === "money-check" || item.kind === "insight-answer" || (item.kind === "plan-draft" && item.status === "draft"));
    if (money) {
      const index = settled.indexOf(money);
      const asked = settled.slice(Math.max(0, index - 2), index).reverse().find((item) => item.kind === "me");
      document.getElementById(asked ? asked.id : money.id)?.scrollIntoView?.({ block: "start", behavior });
      return;
    }
    if (lastMine) {
      document.getElementById(lastMine.id)?.scrollIntoView?.({ block: "start", behavior });
      return;
    }
    // Other news goes to the bottom, but never cuts the top of the card that
    // was just made or changed (its name and amount), or of a tall answer.
    if (!box) {
      threadEndRef.current?.scrollIntoView?.({ block: "end", behavior });
      return;
    }
    const focus = findThreadFocus({
      box,
      previous: previous.children ?? new WeakSet(),
      card: box.querySelector(":scope > .ask-card"),
      cardChanged: Boolean(card) && card !== previous.card
    });
    scrollThreadToNews({ box, end: threadEndRef.current, focus, behavior });
  }, [card?.status, thread]); // eslint-disable-line react-hooks/exhaustive-deps -- the card is compared only when the thread grows

  const validation = useMemo(() => (card ? validateCard(card, { splitGroups }) : null), [card, splitGroups]);
  const appendThread = useCallback((...items) => updateConversation((current) => ({
    ...current,
    thread: [...current.thread.filter((item) => item.kind !== "status"), ...items]
  })), [updateConversation]);
  const setStatus = useCallback((text) => updateConversation((current) => ({
    ...current,
    thread: [...current.thread.filter((item) => item.kind !== "status"), ...(text ? [threadItem("status", { text })] : [])]
  })), [updateConversation]);

  useEffect(() => {
    voiceHandlersRef.current = {
      onChange: (next) => {
        setVoiceState(next);
        setVoiceAnnouncement((current) => {
          if (next.status === "listening") return askCopy.voice.listening;
          if (next.status === "transcribing") return askCopy.voice.transcribing;
          return current === askCopy.voice.done ? current : "";
        });
      },
      // The words go in the message box after what was typed; never sent.
      onTranscript: (text, { final }) => {
        setComposerText(joinSpokenText(voiceBaseRef.current, text));
        if (final) {
          setVoiceAnnouncement(askCopy.voice.done);
        }
      },
      onNote: (key) => appendThread(threadItem("note", { text: askCopy.voice.notes[key] ?? askCopy.voice.notes.failed, tone: "calm" }))
    };
  }, [appendThread, setComposerText]);
  // Leaving the page stops listening and drops a clip in progress.
  useEffect(() => () => voice.dispose(), [voice]);

  // A wallet picked on the card answers a pending wallet question, so Save
  // comes back (pendingAfterCardChange): the card becomes the newest thing
  // again, below the question's own messages.
  const updateCard = useCallback((patch) => updateConversation((current) => {
    if (!current.card) return current;
    const next = { ...current, card: setCardField(current.card, patch, context) };
    const pendingNow = pendingAfterCardChange(current.pending, patch);
    return pendingNow === current.pending
      ? next
      : { ...next, pending: pendingNow, cardSlot: current.thread.filter((item) => item.kind !== "status").length };
  }), [context, updateConversation]);
  const changeVariant = useCallback((variant) => setCard((current) => (current ? setCardVariant(current, variant, context) : current)), [context, setCard]);
  const changeShare = useCallback((share) => setCard((current) => (current ? setShare(current, share, context) : current)), [context, setCard]);

  // A new card for a new message once the last one is saved.
  // The card a message or receipt fills (a new one once the last is saved).
  // It moves below the message that filled it, as the newest thing said.
  function workingCard() {
    const current = store.read(conversationKey) ?? conversation;
    setCardSlot(current.thread.filter((item) => item.kind !== "status").length);
    if (!current.card || current.card.status === "saved") {
      return createAskCard(context, { mode: intent.mode === "expense" ? "expense" : "add", splitGroupId: intent.splitGroupId });
    }
    return current.card;
  }

  // What the filter reader knows: the people, wallets and categories on
  // screen, and the view, scope and month Ask is looking at.
  const filterContext = useMemo(() => ({
    today,
    month: selectedMonth,
    viewId: view.id,
    scope: view.id === "household" ? "direct_plus_shared" : selectedScope,
    people,
    accounts,
    categories
  }), [accounts, categories, people, selectedMonth, selectedScope, today, view.id]);

  // What the money-question reader knows (ask-answer-intent.ts, shared with
  // the answer route): today, the month in view, the people, and the
  // category and wallet names a filter request would name.
  const answerContext = useMemo(() => ({
    today,
    month: selectedMonth,
    people,
    vocabulary: [...categories.map((category) => category.name), ...accounts.map((account) => account.name)]
  }), [accounts, categories, people, selectedMonth, today]);

  function isTrackedMonth(month) {
    return !trackedMonths?.length || trackedMonths.includes(month);
  }

  function viewLabel(viewId, scope) {
    return formatFilterView({ viewId, scope }, people) || view.label;
  }

  // A search or filter request: an answer card, a follow-up question, a
  // view change waiting for its chip, or a note. Never a guess.
  function answerFilterRequest(reading) {
    if (reading.kind === "filter") {
      appendThread(threadItem("answer", { filter: reading.filter }));
    } else if (reading.kind === "question") {
      setPending({ kind: "question", filter: reading.filter, questions: reading.questions });
    } else if (reading.kind === "view") {
      if (reading.viewId === view.id && reading.scope === filterContext.scope) {
        appendThread(threadItem("note", { text: askCopy.filter.alreadyShowing(viewLabel(reading.viewId, reading.scope)) }));
      } else {
        setPending({ kind: "view", viewId: reading.viewId, scope: reading.scope });
      }
    } else if (reading.kind === "unknown") {
      appendThread(threadItem("note", { text: askCopy.filter.unknownCategory(reading.word) }));
    }
  }

  function chooseFilterOption(option) {
    if (pending?.kind !== "question") {
      return;
    }
    const filter = applyFilterOption(pending.filter, option);
    const questions = pending.questions.slice(1);
    if (questions.length) {
      setPending({ ...pending, filter, questions });
      return;
    }
    setPending(null);
    appendThread(threadItem("answer", { filter }));
  }

  // The same change the View and scope bar makes: the route's view and
  // scope, which every page then follows.
  function switchView() {
    if (pending?.kind !== "view") {
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.set("view", pending.viewId);
    next.set("scope", pending.viewId === "household" ? "direct_plus_shared" : pending.scope);
    setPending(null);
    appendThread(threadItem("note", { text: askCopy.filter.nowShowing(viewLabel(pending.viewId, pending.scope)) }));
    // In the dock, the page beside it changes view, as the header pills do.
    navigate({ pathname: inDock ? location.pathname : "/ask", search: `?${next.toString()}` });
  }

  // Every message (typed, spoken, a chip's question, the money jobs menu,
  // the Splits and Entries ways in): AI understands, the app validates,
  // rules are the offline backup (docs/flows/ask-flow.md "AI first"). The
  // turn route reads it with the conversation and what is in focus (the
  // saved entry, the card being filled, the split group). AI off, over its
  // allowance or failing: the rules read it as before, with a one-line note
  // once per conversation.
  // `options.focus`: a chip answering Ask's question keeps the list that
  // question was about ("put these on…", then "Put them on Seoul trip").
  async function readSentence(text, options = {}) {
    const before = store.read(conversationKey) ?? conversation;
    const mine = threadItem("me", { text });
    // A "No connection" line is about the message now being sent again.
    updateConversation((current) => ({
      ...current,
      thread: [...current.thread.filter((item) => item.kind !== "status" && !(item.kind === "note" && item.text === askCopy.notes.offline)), mine]
    }));
    if (pending) {
      setPending(null);
    }
    setWorking("turn");
    setStatus(askCopy.notes.readingSentence);
    let turn;
    let focus = null;
    try {
      // A message right after an Entries answer ("make these Transport")
      // is about that list; one that showed a single entry names it.
      const last = before.thread.filter((item) => item.kind !== "status" && item.kind !== "source").at(-1);
      focus = options.focus ?? buildTurnFocus({
        card: before.card,
        intent,
        insightTopic: last?.kind === "insight-answer" ? String(last.answer?.kind ?? "") : "",
        list: last?.kind === "answer" ? { ...last.filter, entryId: onlyEntryOfAnswer(queryClient, last.filter, accounts) } : null
      });
      turn = await requestAskTurn({
        text,
        history: buildTurnHistory(before.thread),
        viewId: view.id,
        scope: filterContext.scope,
        month: selectedMonth,
        page: inDock ? pageOf(location.pathname) : "ask",
        // A follow-up to "Ask about this" on a Money insights line names
        // that insight's kind (never its figures).
        focus
      });
    } finally {
      setStatus("");
      setWorking("");
    }
    // No connection: nothing was read, so nothing is guessed. The words go
    // back in the message box, with Try again (docs/flows/ask-flow.md "No
    // connection"); no AI note and no "Reply from" line for a turn that
    // never reached the server.
    if (!turn.ok && "network" in turn && turn.network) {
      updateConversation((current) => ({
        ...current,
        thread: [
          ...current.thread.filter((item) => item.kind !== "status" && item.id !== mine.id && !(item.kind === "note" && item.text === askCopy.notes.offline)),
          threadItem("note", { text: askCopy.notes.offline })
        ],
        composerText: current.composerText.trim() ? current.composerText : text,
        pending: { kind: "retry", text, focus: options.focus ?? null }
      }));
      return;
    }
    if (turn.ok && turn.mode === "ai") {
      await applyTurnReply(text, turn.reply, turn.provider ?? "claude", focus);
      return;
    }
    if (!before.rulesNoted) {
      updateConversation((current) => ({ ...current, rulesNoted: true }));
      const notice = turn.ok && turn.mode === "rules" ? turn.notice : undefined;
      appendThread(threadItem("note", { text: notice === "demo_allowance" ? askCopy.turn.demoAllowanceNote : notice === "allowance_used" ? askCopy.turn.allowanceUsedNote : askCopy.turn.rulesNote, tone: "calm" }));
    }
    // A share on the saved entry ("Joyce's share 1.6") the server's rules
    // already read and checked: shown like the model's draft.
    if (turn.ok && turn.mode === "rules" && turn.reply) {
      await applyTurnReply(text, turn.reply, "rules", focus);
      return;
    }
    await readSentenceByRules(text);
    appendThread(threadItem("source", { source: "rules" }));
  }

  // What the turn route sent back, shown with the cards the page already
  // has. Nothing here writes: every draft waits for its Save.
  async function applyTurnReply(text, reply, source, focus = null) {
    await showTurnReply(text, reply, focus);
    if (reply.kind !== "open_page") appendThread(threadItem("source", { source }));
    showAssumptions(reply.assumptions, reply.kind);
  }

  // What the app assumed while drafting, in plain words, with the other
  // readings as chips that send them as the next message (docs/flows/
  // ask-flow.md, "Three principles"). The draft is already on screen, and
  // Save is not behind these chips. A page that has gone elsewhere says
  // nothing.
  function showAssumptions(assumptions, kind) {
    if (!assumptions?.length || kind === "open_page" || kind === "clarify") {
      return;
    }
    const lines = assumptions.map((line) => line.text).join(" ");
    const chips = [...new Set(assumptions.flatMap((line) => line.chips))].slice(0, 4);
    if (chips.length) {
      // Only the wallet was left off: picking it on the card answers it.
      const about = assumptions.filter((line) => line.chips.length).every((line) => line.about === "wallet") ? { about: "wallet" } : {};
      setPending({ kind: "turn-question", question: lines, options: chips, ...about });
    } else {
      appendThread(threadItem("note", { text: lines, tone: "calm" }));
    }
  }

  // An amount worked out from a figure in another currency says so, in the
  // words the saved note uses ("Paid IDR 35,000 cash. Saved as about ...").
  function sayEstimate(card) {
    if (card.foreign?.note) {
      appendThread(threadItem("note", { text: card.foreign.note, tone: "calm" }));
    }
  }

  async function showTurnReply(text, reply, focus = null) {
    if (reply.kind === "entry_draft") {
      let next = applyEntryDraft(workingCard(), reply.draft, context);
      if (reply.share?.on) {
        next = setShare(next, { on: true, splitGroupId: reply.share.groupId }, context);
      }
      setCard(next);
      sayEstimate(next);
    } else if (reply.kind === "draft_patch") {
      let next = workingCard();
      const { variant, ...fields } = reply.patch;
      if (variant) {
        next = setCardVariant(next, variant, context);
      }
      if (Object.keys(fields).length) {
        next = setCardField(next, fields, context);
      }
      // "Not shared, just mine": Splits goes off (Ask audit B6).
      if (reply.share) {
        next = setShare(next, reply.share.on ? { on: true, splitGroupId: reply.share.groupId } : { on: false, splitGroupId: "" }, context);
      }
      setCard(next);
    } else if (reply.kind === "split_proposal") {
      appendThread(threadItem("split-proposal", { proposal: reply.proposal, status: "draft" }));
    } else if (reply.kind === "settlement_draft") {
      appendThread(threadItem("settlement-draft", { settlement: withSettlementRequestId(reply.settlement), status: "draft" }));
    } else if (reply.kind === "plan") {
      showPlanReading(reply.text, reply.request, reply.reading);
    } else if (reply.kind === "question") {
      await askMoneyQuestion(reply.text, reply.request);
    } else if (reply.kind === "trip_answer") {
      await askTripQuestion(text, reply);
    } else if (reply.kind === "search") {
      answerFilterRequest({ kind: "filter", filter: reply.filter });
    } else if (reply.kind === "change") {
      appendThread(threadItem("change-draft", { change: reply.change, status: "draft", confirmed: false }));
    } else if (reply.kind === "matches") {
      appendThread(threadItem("matches", { month: reply.month, matches: reply.matches, handled: {} }));
    } else if (reply.kind === "open_page") {
      // Never from Ask (a delete, an import, accounts): why, then the page.
      if (reply.why) {
        appendThread(threadItem("note", { text: reply.why }));
      }
      if (reply.page === "trip") {
        // A trip or event's own page (DOMAIN.md "Trip page"): /trips/<id>,
        // named by the trip; its id and name are not URL parameters.
        const { trip = "", name = "", ...rest } = reply.params;
        appendThread(threadItem("note", { text: askCopy.turn.opened(name || askCopy.turn.pages.trip) }));
        goTo(`/trips/${encodeURIComponent(trip)}`, {}, new URLSearchParams(rest));
        return;
      }
      appendThread(threadItem("note", { text: askCopy.turn.opened(askCopy.turn.pages[reply.page]) }));
      goTo(reply.page === "help" ? "/faq" : `/${reply.page}`, {}, new URLSearchParams(reply.params));
    } else if (reply.kind === "clarify") {
      if (reply.options.length) {
        // Only a list is kept for the answer; a card in focus is read afresh.
        setPending({ kind: "turn-question", question: reply.question, options: reply.options, nickname: reply.nickname ?? "", ...(reply.about ? { about: reply.about } : {}), ...(focus?.kind === "entry_list" ? { focus } : {}) });
      } else {
        appendThread(threadItem("note", { text: reply.question }));
      }
    } else {
      appendThread(threadItem("note", { text: reply.text }));
      // Ask added a note by itself: Done for you has a new line.
      if (reply.autoDone) habits.reload();
    }
  }

  function answerTurnQuestion(option) {
    if (pending?.kind !== "turn-question" || working) {
      return;
    }
    // "Who is J?" answered with a person: keep the nickname (a confirmed
    // clarification, never message text).
    const chosen = pending.nickname ? (context.people ?? []).find((person) => person.name === option) : null;
    if (chosen?.id) {
      void rememberAlias(pending.nickname, chosen.id);
    }
    void readSentence(option, pending.focus ? { focus: pending.focus } : {});
  }

  function turnItem(itemId, kind) {
    return (store.read(conversationKey) ?? conversation).thread.find((item) => item.id === itemId && item.kind === kind) ?? null;
  }

  // Add to Splits: the existing command with the proposal's share. The saved
  // card for that entry (the Apple Pay card) shows it is on Splits too.
  async function saveTurnSplit(itemId) {
    const item = turnItem(itemId, "split-proposal");
    if (!item || item.status !== "draft" || working) {
      return;
    }
    updateThreadItem(itemId, { status: "saving" });
    setWorking("split-save");
    try {
      const result = await saveSplitProposal(item.proposal);
      if (!result.ok) {
        updateThreadItem(itemId, { status: "draft" });
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      const { proposal } = item;
      updateThreadItem(itemId, { status: "saved", splitExpenseId: result.splitExpenseId ?? null, splitExpenseMonth: result.splitExpenseMonth ?? proposal.date.slice(0, 7) });
      setCard((current) => (current?.saved?.entryId === proposal.entryId
        ? {
          ...current,
          share: { on: true, splitGroupId: proposal.groupId ?? "" },
          saved: { ...current.saved, splitExpenseId: result.splitExpenseId ?? null, splitExpenseMonth: result.splitExpenseMonth ?? null, splitGroupId: proposal.groupId ?? "", splitGroupName: proposal.groupName }
        }
        : current));
      const month = result.splitExpenseMonth ?? proposal.date.slice(0, 7);
      onSplitMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askCopy.turn.split.saved(proposal.groupName) }));
      void runBackgroundRefresh(entriesPage.refresh);
    } finally {
      setWorking("");
    }
  }

  async function undoTurnSplit(itemId) {
    const item = turnItem(itemId, "split-proposal");
    if (!item || item.status !== "saved" || !item.splitExpenseId || working) {
      return;
    }
    updateThreadItem(itemId, { status: "undoing" });
    setWorking("split-undo");
    try {
      const result = await removeSplitExpense(item.splitExpenseId);
      if (!result.ok) {
        updateThreadItem(itemId, { status: "saved" });
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      updateThreadItem(itemId, { status: "draft", splitExpenseId: null });
      setCard((current) => (current?.saved?.entryId === item.proposal.entryId
        ? { ...current, share: { on: false, splitGroupId: "" }, saved: { ...current.saved, splitExpenseId: null, splitGroupId: "", splitGroupName: "" } }
        : current));
      onSplitMutation?.({ month: item.splitExpenseMonth ?? item.proposal.date.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askCopy.turn.split.undone }));
      void runBackgroundRefresh(entriesPage.refresh);
    } finally {
      setWorking("");
    }
  }

  function openTurnSplit(itemId) {
    const item = turnItem(itemId, "split-proposal");
    if (item) {
      goTo("/splits", {
        month: item.splitExpenseMonth ?? item.proposal.date.slice(0, 7),
        split_group: item.proposal.groupId || undefined,
        editing_split_expense: item.splitExpenseId || undefined
      });
    }
  }

  function discardTurnItem(itemId, kind, note) {
    const item = turnItem(itemId, kind);
    if (!item || item.status !== "draft" || working) {
      return;
    }
    updateThreadItem(itemId, { status: "discarded" });
    // Not now on a receipt's change card: left for later, on to the next.
    if (item.receiptId) {
      putReceiptOff(item.receiptId);
      return;
    }
    appendThread(threadItem("note", { text: note }));
  }

  // "Is that a percentage instead?": the bare number was read as dollars.
  // The draft is replaced by one for the same message read as a percentage;
  // nothing is saved either way.
  function splitAsPercent(itemId) {
    const item = turnItem(itemId, "split-proposal");
    const retry = item?.proposal?.percentGuess?.retryText;
    if (!item || item.status !== "draft" || working || typeof retry !== "string" || !retry) {
      return;
    }
    updateThreadItem(itemId, { status: "discarded" });
    void readSentence(retry);
  }

  // Record payment: the existing settlement command.
  async function saveTurnSettlement(itemId) {
    const item = turnItem(itemId, "settlement-draft");
    if (!item || item.status !== "draft" || working) {
      return;
    }
    updateThreadItem(itemId, { status: "saving" });
    setWorking("settlement-save");
    try {
      const result = await saveSettlementDraft(item.settlement);
      if (!result.ok) {
        updateThreadItem(itemId, { status: "draft" });
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      updateThreadItem(itemId, { status: "saved" });
      onSplitMutation?.({ month: item.settlement.date.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askCopy.turn.settlement.saved }));
    } finally {
      setWorking("");
    }
  }

  function openTurnSettlement(itemId) {
    const item = turnItem(itemId, "settlement-draft");
    if (item) {
      goTo("/splits", { month: item.settlement.date.slice(0, 7), split_group: item.settlement.groupId || undefined });
    }
  }

  // A saved change: the pages it touched refresh through their owners, and
  // the saved card in focus shows the change too.
  function afterChange(change, direction) {
    const refresh = new Set(change.refresh);
    const month = change.month;
    if (refresh.has("splits")) {
      onSplitMutation?.({ month, invalidateEntries: refresh.has("entries"), invalidateMonth: refresh.has("month"), invalidateSummary: refresh.has("summary") });
    } else if (refresh.has("entries") || refresh.has("month") || refresh.has("summary")) {
      onEntryMutation?.({ month, invalidateEntries: refresh.has("entries"), invalidateMonth: refresh.has("month"), invalidateSummary: refresh.has("summary") });
    }
    if (refresh.has("settings")) {
      onSettingsMutation?.({ refreshReferenceData: true, invalidateEntries: refresh.has("entries"), invalidateMonth: refresh.has("month"), invalidateSummary: refresh.has("summary") });
    }
    const steps = direction === "undo" ? change.undo ?? [] : change.save;
    const body = steps.find((step) => step.path === "/api/entries/update")?.body;
    const category = change.type === "recategorise" ? change.rows.find((row) => row.field === "category") : null;
    const note = change.type === "entry_note" ? change.rows.find((row) => row.field === "note") : null;
    setCard((current) => {
      if (!current?.saved?.entryId || current.saved.entryId !== change.entries[0]?.entryId) return current;
      if (body) {
        return { ...current, fields: { ...current.fields, date: body.date, description: body.description, accountId: body.accountId, categoryName: body.categoryName, amountMinor: body.amountMinor, ownerName: body.ownerName ?? current.fields.ownerName, note: body.note } };
      }
      if (category) return { ...current, fields: { ...current.fields, categoryName: direction === "undo" ? category.before : category.after } };
      if (note) return { ...current, fields: { ...current.fields, note: direction === "undo" ? note.before : note.after } };
      return current;
    });
    // A trip change: the trips list (the picker's and the sheet's counts) is
    // read again where it is next shown.
    if (change.type === "trip_event" || change.type === "trip_event_create") forgetTripEvents(queryClient);
    // Usually shared: Splits reads its list again the next time it is shown.
    if (change.type === "usually_shared") queryClient.removeQueries({ queryKey: ["splits-usually-shared"] });
    void runBackgroundRefresh(entriesPage.refresh);
  }

  // Save: the card's own steps through their existing commands. A change
  // over ten entries carries the count the person confirmed.
  async function saveTurnChange(itemId) {
    const item = turnItem(itemId, "change-draft");
    if (!item || item.status !== "draft" || working || (item.change.confirmCount && !item.confirmed)) {
      return;
    }
    // A transfer change saves the choice the person made.
    const change = effectiveChange(item.change, item.choiceId);
    const unmatched = selectedChoiceId(item.change, item.choiceId) === NO_OTHER_SIDE;
    updateThreadItem(itemId, { status: "saving" });
    setWorking("change-save");
    try {
      const { ok, error, result } = await runChangeSteps(change.save, { confirmedCount: change.confirmCount && item.confirmed ? change.confirmCount : undefined });
      if (!ok) {
        updateThreadItem(itemId, { status: "draft" });
        appendThread(threadItem("note", { text: error }));
        return;
      }
      updateThreadItem(itemId, { status: "saved", result, choiceId: selectedChoiceId(item.change, item.choiceId) });
      afterChange(change, "save");
      // A receipt's entry (or waiting tap) updated: the queue waits for Next.
      if (item.receiptId) {
        const entryId = item.receiptEntryId || (typeof result?.entryId === "string" ? result.entryId : "");
        setReceipts((current) => finishReceipt(current, item.receiptId, "updated", entryId));
      }
      const saved = unmatched ? askCopy.turn.change.savedTransferNone : askCopy.turn.change.saved[change.type];
      const category = change.rows.find((row) => row.field === "category" || row.field === "trip" || row.field === "name")?.after ?? "";
      // Usually shared: an entry that could not go on Splits is told, with why.
      const addedCount = Number.isInteger(result?.addedCount) ? result.addedCount : change.count;
      appendThread(threadItem("note", { text: typeof saved === "function" ? saved(change.type === "usually_shared" ? addedCount : change.count, category) : saved ?? askCopy.turn.change.savedDefault }));
      if (change.type === "usually_shared" && Array.isArray(result?.refused) && result.refused.length) {
        const reasons = [...new Set(result.refused.map((row) => String(row.reason ?? "")).filter(Boolean))];
        appendThread(threadItem("note", { text: askCopy.turn.change.someNotAdded(result.refused.length, reasons) }));
      }
    } finally {
      setWorking("");
    }
  }

  async function undoTurnChange(itemId) {
    const item = turnItem(itemId, "change-draft");
    const change = item ? effectiveChange(item.change, item.choiceId) : null;
    if (!item || !change || item.status !== "saved" || !change.undo || working) {
      return;
    }
    updateThreadItem(itemId, { status: "undoing" });
    setWorking("change-undo");
    try {
      const { ok, error } = await runChangeSteps(change.undo, { result: item.result ?? null });
      if (!ok) {
        updateThreadItem(itemId, { status: "saved" });
        appendThread(threadItem("note", { text: error }));
        return;
      }
      updateThreadItem(itemId, { status: "undone" });
      afterChange(change, "undo");
      appendThread(threadItem("note", { text: askCopy.turn.change.undone }));
    } finally {
      setWorking("");
    }
  }

  function confirmTurnChange(itemId) {
    const item = turnItem(itemId, "change-draft");
    if (item?.status === "draft" && !working) {
      updateThreadItem(itemId, { confirmed: !item.confirmed });
    }
  }

  // After a bulk recategorise: the optional rule for new entries, through
  // the existing category rule command.
  async function saveTurnRule(itemId) {
    const item = turnItem(itemId, "change-draft");
    if (!item || item.status !== "saved" || !item.change.rule || item.ruleSaved || working) {
      return;
    }
    updateThreadItem(itemId, { ruleSaving: true });
    setWorking("change-rule");
    try {
      const result = await saveChangeRule(item.change.rule);
      if (!result.ok) {
        updateThreadItem(itemId, { ruleSaving: false });
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      updateThreadItem(itemId, { ruleSaving: false, ruleSaved: true });
      onSettingsMutation?.({ refreshReferenceData: false });
      appendThread(threadItem("note", { text: askCopy.turn.change.ruleSaved(item.change.rule.categoryName) }));
    } finally {
      setWorking("");
    }
  }

  function openTurnChange(itemId) {
    const item = turnItem(itemId, "change-draft");
    if (!item) return;
    const page = openPageOf(item.change);
    if (page === "settings") {
      goTo("/settings");
    } else {
      goTo(`/${page}`, { month: item.change.month });
    }
  }

  async function linkTurnMatchItem(itemId, matchId) {
    const item = turnItem(itemId, "matches");
    const match = item?.matches.find((candidate) => candidate.id === matchId);
    if (!match || item.handled?.[matchId] || working) {
      return;
    }
    setWorking("match-link");
    try {
      const result = await linkTurnMatch(match);
      if (!result.ok) {
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      updateThreadItem(itemId, { handled: { ...item.handled, [matchId]: "linked" } });
      onSplitMutation?.({ month: item.month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askCopy.turn.matches.saved }));
    } finally {
      setWorking("");
    }
  }

  function skipTurnMatch(itemId, matchId) {
    const item = turnItem(itemId, "matches");
    if (item && !item.handled?.[matchId] && !working) {
      updateThreadItem(itemId, { handled: { ...item.handled, [matchId]: "skipped" } });
    }
  }

  // The rules' reading (the offline backup): plan request, money question,
  // filter, then an entry draft, exactly as Ask read every message before.
  async function readSentenceByRules(text) {
    // Never a new entry for a payment back, a delete, an import or a page
    // (ask-rules-intent.ts). The turn route's rules read these; this is for
    // when the route could not be reached at all.
    const command = readCommandIntent(text);
    if (command?.kind === "open_page") {
      await showTurnReply(text, { kind: "open_page", page: command.page, params: ["summary", "month", "entries", "splits"].includes(command.page) ? { view: view.id, month: selectedMonth } : {} });
      return;
    }
    if (command) {
      appendThread(threadItem("note", { text: askCopy.notes.askNotReady }));
      return;
    }
    // A search or filter request. While a card is being filled, a plain
    // sentence is a change to it; a question, or a request naming a month,
    // someone's ("Serene's") or an amount limit, is still a search.
    const cardOpen = Boolean(card && card.status !== "saved");
    // A change to a month's plan ("move $50 from Shopping to Groceries in
    // October") goes to the plan-draft route first. While an entry card is
    // open only one that names the plan or a month does ("set the amount
    // to 12" changes the card). The route may say it is not a plan request
    // after all; the readers below then take it as before.
    const planReading = readPlanRequest(text, { today, walletNames: accounts.map((account) => account.name) });
    const planFirst = planReading.kind !== "none" && (!cardOpen || (planReading.kind === "request" && mentionsPlanOrMonth(text)));
    if (planFirst && await askPlanDraft(text, { viewId: view.id, month: selectedMonth })) {
      return;
    }
    // A money question ("why was August so expensive?") goes to the answer
    // route before the filter reader could read it as a search.
    if (readAnswerIntent(text, answerContext)) {
      await askMoneyQuestion(text, { viewId: view.id, scope: filterContext.scope, month: selectedMonth });
      return;
    }
    const reading = readFilterRequest(text, filterContext, { cardOpen });
    if (reading.kind !== "none") {
      answerFilterRequest(reading);
      return;
    }
    if (!cardOpen && looksLikeQuestion(text)) {
      appendThread(threadItem("note", { text: askCopy.notes.askNotReady }));
      return;
    }
    setWorking("sentence");
    setStatus(askCopy.notes.readingSentence);
    try {
      const result = await requestEntryDraft({ text, viewId: view.id });
      const base = workingCard();
      if (result.ok) {
        // The card's "Filled in from your message" tag says what happened.
        const filled = applyEntryDraft(base, result.draft, context);
        setCard(filled);
        sayEstimate(filled);
      } else {
        setCard(base);
        appendThread(threadItem("note", { text: askCopy.notes.sentenceUnavailable, tone: "calm" }));
      }
    } finally {
      setStatus("");
      setWorking("");
    }
  }

  // The answer route: an answer card, the check before one (a skew
  // candidate that would change the figures), or the "not answered" note.
  // `request` is the view, scope and month the question was asked in, kept
  // with the check so asking again after it uses the same ones.
  async function askMoneyQuestion(text, request, keepCandidateIds = []) {
    setWorking("answer");
    setStatus(askCopy.money.reading);
    try {
      const result = await requestMoneyAnswer({ text, ...request, keepCandidateIds });
      if (!result.ok) {
        appendThread(threadItem("note", { text: askCopy.money.failed, tone: "calm" }));
      } else if (!result.answer.supported) {
        appendThread(threadItem("note", { text: askCopy.notes.askNotReady }));
      } else if (result.answer.needsConfirmation) {
        appendThread(threadItem("money-check", { text, request, keepCandidateIds, candidate: result.answer.candidates[0], status: "open" }));
      } else {
        appendThread(threadItem("money-answer", { text, intent: result.answer.intent, answer: result.answer.answer, wording: result.answer.wording }));
      }
    } finally {
      setStatus("");
      setWorking("");
    }
  }

  // "How much was the Seoul trip?" (ask-trip-answer.js): the Entries trip
  // view's own page read, through the same required read Entries makes, and
  // its own figures, so the answer's Spent is that view's to the cent.
  async function askTripQuestion(text, reply) {
    setWorking("answer");
    setStatus(askCopy.money.reading);
    try {
      const page = await fetchEntriesPage(tripAnswerPageParams(reply)).catch(() => null);
      if (!page?.monthPage) {
        appendThread(threadItem("note", { text: askCopy.money.failed, tone: "calm" }));
        return;
      }
      const built = buildTripAnswer({ reply, page, accounts, people });
      appendThread(threadItem("money-answer", { text, intent: "trip", answer: built.answer, wording: built.wording }));
    } finally {
      setStatus("");
      setWorking("");
    }
  }

  // "Ask about this" on a Money insights line (ask-insight-answer.js): the
  // question and the card built from the insight's own facts show at once,
  // with no request. Then, only with AI on, the server may add a short
  // explanation checked against those facts; a failure changes nothing.
  async function askAboutInsight(value) {
    const insight = readInsightHandoff(value);
    if (!insight) {
      return;
    }
    const answer = buildInsightAnswer(insight, { today });
    const item = threadItem("insight-answer", { answer, explanation: null });
    if ((store.read(conversationKey) ?? conversation).pending) {
      setPending(null);
    }
    appendThread(threadItem("me", { text: answer.question, hiddenText: askCopy.insight.hiddenQuestion }), item);
    setWorking("insight");
    setStatus(askCopy.money.reading);
    try {
      const result = await requestInsightExplanation(insightExplainBody(insight));
      if (result.ok && result.explanation) {
        updateConversation((current) => ({
          ...current,
          thread: current.thread.map((entry) => (entry.id === item.id ? { ...entry, explanation: result.explanation } : entry))
        }));
      }
    } finally {
      setStatus("");
      setWorking("");
    }
  }

  // Planning by chat (docs/flows/ask-flow.md "Planning by chat"): the
  // plan-draft route answers with a draft card, a question (chips), a note,
  // or "not a plan request" (false: the caller reads the text as before).
  // `request` is the view and month it was asked in, kept with a question so
  // its answer drafts against the same ones.
  async function askPlanDraft(text, request, answers = {}) {
    setWorking("plan");
    setStatus(askPlanCopy.reading);
    try {
      const result = await requestPlanDraft({ text, viewId: request.viewId, month: request.month, answers });
      if (!result.ok) {
        appendThread(threadItem("note", { text: askPlanCopy.notes.failed, tone: "calm" }));
        return true;
      }
      if (!result.reading.supported) {
        return false;
      }
      showPlanReading(text, request, result.reading, answers);
      return true;
    } finally {
      setStatus("");
      setWorking("");
    }
  }

  // A plan reading (from the plan-draft route or a turn): its question as
  // chips, its note, or the draft card.
  function showPlanReading(text, request, reading, answers = {}) {
    if (reading.question) {
      setPending({ kind: "plan-question", text, request, answers, question: reading.question });
    } else if (reading.note) {
      appendThread(threadItem("note", { text: describePlanNote(reading.note, areTotalsVisible) }));
    } else if (reading.draft) {
      appendThread(
        threadItem("note", { text: askPlanCopy.intro }),
        threadItem("plan-draft", { text, request, draft: reading.draft, source: reading.source, status: "draft" })
      );
    }
  }

  // A follow-up chip that is a money question Ask already answers: asked
  // as if typed, through the answer route and its check before any figure.
  async function askFollowUpQuestion(link) {
    appendThread(threadItem("me", { text: link.text }));
    await askMoneyQuestion(link.text, link.request);
  }

  function answerPlanQuestion(option) {
    if (pending?.kind !== "plan-question" || working) {
      return;
    }
    const { question, answers = {}, text, request } = pending;
    const next = question.field === "month"
      ? { ...answers, month: option }
      : question.field === "line"
        ? { ...answers, lines: { ...(answers.lines ?? {}), [question.name]: option.rowId } }
        : { ...answers, owner: option.key };
    setPending(null);
    void askPlanDraft(text, request, next);
  }

  function updateThreadItem(itemId, patch) {
    updateConversation((current) => ({
      ...current,
      thread: current.thread.map((item) => (item.id === itemId ? { ...item, ...patch } : item))
    }));
  }

  function planItem(itemId) {
    return (store.read(conversationKey) ?? conversation).thread.find((item) => item.id === itemId && item.kind === "plan-draft") ?? null;
  }

  // Save plan: the draft's own changes, all its lines in one batch. A plan
  // changed since the draft is refused whole, with the server's words.
  async function savePlanDraft(itemId) {
    const item = planItem(itemId);
    if (!item || item.status !== "draft" || working) {
      return;
    }
    updateThreadItem(itemId, { status: "saving" });
    setWorking("plan-save");
    try {
      const result = await applyPlanChanges({ month: item.draft.month, changes: item.draft.apply }, { fallbackError: askPlanCopy.notes.saveFailed });
      if (!result.ok) {
        updateThreadItem(itemId, { status: "draft" });
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      updateThreadItem(itemId, { status: "saved", undo: result.undo });
      onEntryMutation?.({ month: item.draft.month, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askPlanCopy.notes.saved(formatMonthYear(item.draft.month)) }));
    } finally {
      setWorking("");
    }
  }

  function discardPlanDraft(itemId) {
    const item = planItem(itemId);
    if (!item || item.status !== "draft" || working) {
      return;
    }
    updateThreadItem(itemId, { status: "discarded" });
    appendThread(threadItem("note", { text: askPlanCopy.notes.discarded }));
  }

  // Undo this change: the save's own undo list, the same way; the card is
  // a draft again, which Save plan can save once more.
  async function undoPlanDraft(itemId) {
    const item = planItem(itemId);
    if (!item || item.status !== "saved" || !item.undo?.length || working) {
      return;
    }
    updateThreadItem(itemId, { status: "undoing" });
    setWorking("plan-undo");
    try {
      const result = await applyPlanChanges({ month: item.draft.month, changes: item.undo }, { fallbackError: askPlanCopy.notes.undoFailed });
      if (!result.ok) {
        updateThreadItem(itemId, { status: "saved" });
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      updateThreadItem(itemId, { status: "draft", undo: [] });
      onEntryMutation?.({ month: item.draft.month, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askPlanCopy.notes.undone }));
    } finally {
      setWorking("");
    }
  }

  function openPlanMonth(itemId) {
    const item = planItem(itemId);
    if (item) {
      goTo("/month", {}, buildContextParams(new URLSearchParams(), item.draft.viewId, item.draft.month, selectedScope));
    }
  }

  function setCheckStatus(itemId, status) {
    updateConversation((current) => ({
      ...current,
      thread: current.thread.map((item) => (item.id === itemId ? { ...item, status } : item))
    }));
  }

  function openCheckItem() {
    const current = store.read(conversationKey) ?? conversation;
    return active?.kind === "money-check" ? current.thread.find((item) => item.id === active.itemId && item.status === "open") ?? null : null;
  }

  // Mark as settlement / Link as transfer: the candidate's suggested
  // actions through the existing routes, then the same question again.
  async function resolveMoneyCheck() {
    const item = openCheckItem();
    if (!item || working) {
      return;
    }
    setWorking("resolve");
    let resolved = false;
    try {
      const result = await resolveSkewCandidate(item.candidate);
      if (!result.ok) {
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      resolved = true;
      setCheckStatus(item.id, "resolved");
      const months = [...new Set([item.candidate.outflowEntry?.date, item.candidate.inflowEntry?.date].filter(Boolean).map((date) => date.slice(0, 7)))];
      for (const month of months) {
        onEntryMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
        if (item.candidate.kind === "settlement") {
          onSplitMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
        }
      }
      appendThread(threadItem("note", { text: skewCheckLabels(item.candidate).resolved }));
    } finally {
      setWorking("");
    }
    if (resolved) {
      await askMoneyQuestion(item.text, item.request, item.keepCandidateIds ?? []);
    }
  }

  // It's real spending: nothing is changed; the question is asked again
  // without this candidate (kept in the conversation only).
  async function keepMoneyCheck() {
    const item = openCheckItem();
    if (!item || working) {
      return;
    }
    setCheckStatus(item.id, "kept");
    appendThread(threadItem("note", { text: skewCheckLabels(item.candidate).kept }));
    await askMoneyQuestion(item.text, item.request, [...(item.keepCandidateIds ?? []), item.candidate.id]);
  }

  // An answer's links to the screens, with the view, month and scope they name.
  function openAnswerLink(link) {
    if (link.kind === "entries") {
      navigate({ pathname: "/entries", search: `?${buildEntriesFilterSearch(link.filter).toString()}` });
    } else if (link.kind === "month") {
      goTo("/month", {}, buildContextParams(new URLSearchParams(), link.viewId, link.month, link.scope));
    } else if (link.kind === "splits") {
      goTo("/splits", { split_group: link.groupId && link.groupId !== "split-group-none" ? link.groupId : undefined }, buildContextParams(new URLSearchParams(), link.viewId, link.month, selectedScope));
    } else if (link.kind === "imports") {
      goTo("/imports");
    } else if (link.kind === "compose" && link.text) {
      // Change my plan: the month in the message box, the caret before it,
      // focused in the same tap so a phone's keyboard opens.
      flushSync(() => setComposerText(link.text));
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange?.(0, 0);
    } else if (link.kind === "question" && link.text && link.request && !working) {
      void askFollowUpQuestion(link);
    }
  }

  // Receipt photos (docs/flows/ask-flow.md "Many receipts at once"): one or
  // up to RECEIPT_BATCH_MAX in one go, from the photo picker, a drop, a
  // paste or the desktop field. Each is read on its own, one after another
  // (ask-receipt-batch.js), then checked against the ledger; the queue
  // (ask-receipt-queue.js) lives in the conversation, never the photos.
  async function readReceipts(fileList) {
    const images = [...(fileList ?? [])].filter((file) => file && String(file.type ?? "").startsWith("image/"));
    if (!images.length) {
      if (fileList?.length) appendThread(threadItem("note", { text: askCopy.notes.photoFailed }));
      return;
    }
    const accepted = images.slice(0, RECEIPT_BATCH_MAX);
    const photos = await Promise.all(accepted.map(async (file) => ({ id: newReceiptId(), fingerprint: await fingerprintPhoto(file), file })));
    // The thumbnails show the photos as chosen, on this device only; they
    // are revoked when the page goes.
    const urls = accepted.map((file) => {
      const url = URL.createObjectURL(file);
      objectUrlsRef.current.push(url);
      return url;
    });
    const many = accepted.length > 1;
    appendThread(
      threadItem("me", { text: many ? askCopy.you.photos(accepted.length) : askCopy.you.photo }),
      many ? threadItem("photos", { urls }) : threadItem("photo", { url: urls[0] }),
      ...(images.length > accepted.length ? [threadItem("note", { text: askCopy.receipts.tooMany(RECEIPT_BATCH_MAX, images.length) })] : [])
    );
    const before = new Set((store.read(conversationKey)?.receipts?.items ?? []).map((item) => item.id));
    setReceipts((current) => addReceiptPhotos(current, photos.map(({ id, fingerprint }) => ({ id, fingerprint }))));
    // Only photos the queue will read are held in memory.
    const queued = store.read(conversationKey)?.receipts?.items ?? [];
    for (const photo of photos) {
      if (queued.find((item) => item.id === photo.id)?.status === "waiting") holdReceiptPhoto(photo.id, photo.file);
    }
    const single = queued.filter((item) => !before.has(item.id)).length === 1 && queued.length === 1;
    if (single) {
      setWorking("receipt");
      setStatus(askCopy.notes.readingReceipt);
    }
    try {
      await startReceiptQueue();
    } finally {
      if (single) {
        setStatus("");
        setWorking("");
      }
    }
  }

  function startReceiptQueue() {
    const readQueue = () => store.read(conversationKey)?.receipts ?? null;
    const isSingle = () => (readQueue()?.items?.length ?? 0) === 1;
    return runReceiptQueue(conversationKey, {
      read: readQueue,
      update: setReceipts,
      today,
      householdCurrency: "SGD",
      // Past the reader's cap even made smaller: read on this device only.
      readReceipt: (blob) => (blob.size > RECEIPT_IMAGE_MAX_BYTES ? Promise.resolve({ ok: false, reason: "unreadable" }) : requestReceiptRead({ image: blob })),
      match: (request) => requestReceiptMatch(request),
      onPrepared: (_id, file, prepared) => {
        if (!isSingle()) return;
        // A large photo is always made smaller here; one still past the
        // reader's cap is not sent, and is read on this device instead.
        const size = receiptSizePlan(file.size ?? 0, prepared.blob.size);
        const sizeNote = size.tooBig ? limitsCopy.photoTooBig : size.large ? limitsCopy.photoLarge : "";
        if (sizeNote) {
          appendThread(threadItem("note", { text: sizeNote }));
          setStatus(askCopy.notes.readingReceipt);
        }
      },
      onPrepareFailed: () => {
        if (isSingle()) appendThread(threadItem("note", { text: askCopy.notes.photoFailed }));
      },
      // Said once for a go of several; one receipt has its own line below.
      onDeviceNote: (reason) => {
        if (!isSingle()) appendThread(threadItem("note", { text: reason === "network" ? askCopy.receipts.offline : askCopy.receipts.readOnDevice, tone: "calm" }));
      }
    });
  }

  // The card for a receipt read as a new entry: the card being filled
  // (the receipt adds to it, as one receipt always did), or a new one. In a
  // go of several, an unsaved card of the person's own is put aside first
  // (Bring it back), never overwritten by a later receipt.
  function cardForReceipt(item, { many }) {
    const current = (store.read(conversationKey) ?? conversation).card;
    const another = current?.status === "draft" && (current.receiptId || (many && !isCardEmpty(current)));
    let base;
    if (another) {
      if (!current.receiptId) {
        updateConversation((conversationNow) => ({ ...conversationNow, asideCard: conversationNow.card }));
      }
      setCardSlot((store.read(conversationKey) ?? conversation).thread.filter((entry) => entry.kind !== "status").length);
      base = createAskCard(context, { mode: intent.mode === "expense" ? "expense" : "add", splitGroupId: intent.splitGroupId });
    } else {
      base = workingCard();
    }
    return item.read ? { ...applyReceiptRead(base, item.read, context), receiptId: item.id } : { ...base, receiptId: item.id };
  }

  // A receipt's turn to be reviewed: its own card, a change card for the
  // entry already there, or the question which entry it is.
  function presentReceipt(item) {
    const all = store.read(conversationKey)?.receipts?.items ?? [];
    const many = all.length > 1;
    setReceipts((current) => openReceipt(current, item.id));
    setPending(null);
    const match = item.match ?? { kind: "unchecked" };
    if (match.kind === "one") {
      presentReceiptMatch(item, match.option);
      return;
    }
    if (match.kind === "several") {
      setCard(null);
      setPending({ kind: "receipt-which", receiptId: item.id, options: match.options });
      return;
    }
    setCard(cardForReceipt(item, { many }));
    // A receipt the reader read needs no note: the card's tag says so.
    if (!many && item.read?.source === "ocr") appendThread(threadItem("note", { text: askCopy.notes.receiptOnDevice }));
    if (match.kind === "unchecked") appendThread(threadItem("note", { text: askCopy.receipts.unchecked, tone: "calm" }));
  }

  function presentReceiptMatch(item, option) {
    if (!option.change) {
      // Already there with nothing to add: said, and on to the next one.
      appendThread(threadItem("note", { text: askCopy.receipts.alreadyThere(option.description) }));
      setReceipts((current) => ({ ...finishReceipt(current, item.id, "updated", option.kind === "entry" ? option.id : ""), autoNext: true }));
      return;
    }
    // The receipt's card gives way to the change card; an unsaved card of
    // the person's own is put aside (Bring it back).
    updateConversation((current) => {
      const own = current.card?.status === "draft" && !current.card.receiptId && !isCardEmpty(current.card) ? current.card : null;
      return { ...current, card: null, ...(own ? { asideCard: own } : {}) };
    });
    appendThread(
      ...(option.certified ? [threadItem("note", { text: askCopy.receipts.certified, tone: "calm" })] : []),
      threadItem("change-draft", { change: option.change, status: "draft", confirmed: false, receiptId: item.id, receiptEntryId: option.kind === "entry" ? option.id : "" })
    );
  }

  // Not this entry after all: the receipt becomes a new entry card.
  function receiptIsNew(receiptId) {
    const item = findReceipt(store.read(conversationKey)?.receipts, receiptId);
    if (!item || working) return;
    updateConversation((current) => ({
      ...current,
      pending: null,
      thread: current.thread.map((entry) => (entry.kind === "change-draft" && entry.receiptId === receiptId && entry.status === "draft" ? { ...entry, status: "discarded" } : entry))
    }));
    setCard(cardForReceipt(item, { many: (store.read(conversationKey)?.receipts?.items?.length ?? 0) > 1 }));
  }

  function chooseReceiptEntry(receiptId, optionId) {
    const pendingNow = (store.read(conversationKey) ?? conversation).pending;
    const option = pendingNow?.kind === "receipt-which" ? pendingNow.options.find((candidate) => candidate.id === optionId) : null;
    const item = findReceipt(store.read(conversationKey)?.receipts, receiptId);
    if (!option || !item || working) return;
    setPending(null);
    presentReceiptMatch(item, option);
  }

  // Not now on a receipt: nothing saved, on to the next one; the list keeps
  // it for "Back to the ones left".
  function putReceiptOff(receiptId) {
    setReceipts((current) => finishReceipt(current, receiptId, "skipped"));
    appendThread(threadItem("note", { text: askCopy.receipts.notNowNote, tone: "calm" }));
  }

  function nextReceipt() {
    const ready = nextReadyReceipt(store.read(conversationKey)?.receipts);
    if (ready && !working) presentReceipt(ready);
  }

  function retryReceiptRead(receiptId) {
    if (!hasReceiptPhoto(receiptId) || working) return;
    setReceipts((current) => retryReceipt(current, receiptId));
    void startReceiptQueue();
  }

  // Type it instead: a card of its own for the receipt that could not be read.
  function typeReceiptInstead(receiptId) {
    const item = findReceipt(store.read(conversationKey)?.receipts, receiptId);
    if (!item || working) return;
    dropReceiptPhoto(receiptId);
    // The card first, then its description focused in the same tap so a
    // phone's keyboard opens.
    flushSync(() => {
      setReceipts((current) => openReceipt(current, receiptId));
      setPending(null);
      setCard(cardForReceipt({ ...item, read: null }, { many: true }));
    });
    descriptionRef.current?.focus();
  }

  // The queue moves on by itself at the start of a go and after Not now; a
  // save waits for the person's Next, so its saved card stays in view. A
  // receipt left open by a reload comes back to review; one that could not
  // be read on its own (a go of one) leaves the card to be filled by hand,
  // as before; a left-out receipt says why, once.
  useEffect(() => {
    if (!receipts?.items?.length || working) return;
    const items = receipts.items;
    const unsaid = items.find((item) => item.status === "duplicate" && !item.noted);
    if (unsaid) {
      const twinIndex = items.findIndex((item) => item.id === unsaid.duplicateOf?.itemId) + 1;
      appendThread(threadItem("note", { text: unsaid.duplicateOf?.kind === "entry" ? askCopy.receipts.sameEntry(twinIndex) : askCopy.receipts.samePhoto(twinIndex) }));
      setReceipts((current) => noteReceipt(current, unsaid.id));
      return;
    }
    if (items.length === 1 && items[0].status === "failed") {
      setReceipts((current) => finishReceipt(current, items[0].id, "skipped"));
      setCard(workingCard());
      appendThread(threadItem("note", { text: askCopy.notes.receiptUnavailable }));
      return;
    }
    const open = openReceiptItem(receipts);
    if (open) {
      const shown = card?.receiptId === open.id
        || thread.some((item) => item.kind === "change-draft" && item.receiptId === open.id && item.status !== "discarded")
        || (pending?.kind === "receipt-which" && pending.receiptId === open.id);
      if (!shown && open.read) presentReceipt(open);
      return;
    }
    const ready = nextReadyReceipt(receipts);
    if (ready && receipts.autoNext) presentReceipt(ready);
  }, [receipts, working]); // eslint-disable-line react-hooks/exhaustive-deps -- runs on the queue's own changes

  // A go that was still being read when the page went keeps reading on
  // return (its photos are still in memory until the tab goes).
  useEffect(() => {
    if (receipts?.items?.some((item) => item.status === "waiting" && hasReceiptPhoto(item.id))) {
      void startReceiptQueue();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival

  async function saveCard() {
    // Save belongs to the card only while it is the newest thing in the
    // conversation (findActiveItem).
    if (!card || !cardActive || !validation?.canSave || working) {
      return;
    }
    // The draft carries the card's client id (given here to a card kept
    // from before ids), so a save repeated after a reload cannot add the
    // entry twice.
    const sending = markCardSaving(card);
    const createDraft = buildCardCreateDraft(sending, context, { splitGroups });
    setCard(sending);
    setWorking("save");
    try {
      const result = await saveCardEntry(createDraft);
      if (!result.ok && "network" in result && result.network) {
        keepCardWaiting(sending, createDraft, result.error);
        return;
      }
      if (!result.ok) {
        setCard((current) => markCardSaveFailed(current, result.error));
        return;
      }
      const groupName = splitGroups.find((group) => group.id === createDraft.splitGroupId)?.name ?? "";
      // A transfer saved with an other side chosen: the existing pair
      // command, so Entries shows one matched transfer.
      const otherSideId = sending.variant === "transfer" && transferMatch && transferMatch.selectedId !== NO_OTHER_SIDE ? transferMatch.selectedId : "";
      const link = otherSideId ? await linkSavedTransfer(transferLinkBody(sending, result.entryId, otherSideId)) : null;
      setCard((current) => {
        const saved = markCardSaved(current, { ...result, splitGroupId: createDraft.splitGroupId, habits: createDraft.habits });
        return { ...saved, saved: { ...saved.saved, splitGroupName: groupName, ...(link?.ok ? { transferLinkedEntryId: otherSideId } : {}) } };
      });
      // A receipt's card: the queue waits for Next receipt.
      if (sending.receiptId) setReceipts((current) => finishReceipt(current, sending.receiptId, "saved", result.entryId));
      const month = createDraft.date.slice(0, 7);
      onEntryMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      if (result.splitExpenseId) {
        onSplitMutation?.({ month: result.splitExpenseMonth ?? month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      }
      appendThread(threadItem("note", {
        text: link && !link.ok
          ? askCopy.notes.transferLinkFailed(link.error)
          : link?.ok
            ? askCopy.notes.savedAndLinked
            : result.splitAddError
              ? askCopy.notes.splitAddFailed(result.splitAddError)
              : result.splitExpenseId ? askCopy.notes.savedOnSplits : askCopy.notes.saved
      }));
      // Bring that month's Entries page up to date, so Back to Entries and
      // Open this entry show the saved row; a failure raises the notice.
      void runBackgroundRefresh(entriesPage.refresh);
    } finally {
      setWorking("");
    }
  }

  // A Save with no connection (docs/flows/ask-flow.md "No connection"): a
  // plain expense waits on this phone in the quick pad's list and sends
  // itself later, exactly once; the card makes way for the next one. Any
  // other card stays, saying why it cannot wait.
  function keepCardWaiting(sending, createDraft, error) {
    if (!canCardWait(sending, createDraft)) {
      setCard((current) => markCardSaveFailed(current, askCopy.notes.offlineNotKept));
      return;
    }
    const currency = context.accounts?.find((account) => account.id === createDraft.accountId)?.currency ?? "SGD";
    const item = waitingItemForCard(createDraft, { currency });
    keepWaitingCash(item);
    if (!readCashQueue().some((waiting) => waiting.requestId === item.requestId)) {
      // This phone could not keep it (storage blocked): the card stays.
      setCard((current) => markCardSaveFailed(current, error));
      return;
    }
    setPending(null);
    setCard(isAddMode ? createAskCard(context, { mode: intent.mode === "expense" ? "expense" : "add", splitGroupId: intent.splitGroupId }) : null);
    appendThread(threadItem("note", { text: cashPadCopy.waitingSaved(savedWhat(item.label, areTotalsVisible)), waitingRequestId: item.requestId, waitingLabel: item.label }));
    // A receipt's card waiting to send counts as saved; the next one follows.
    if (sending.receiptId) setReceipts((current) => allowAutoNext(finishReceipt(current, sending.receiptId, "saved")));
  }

  // Discard on a draft that is not saved yet: the card leaves the chat and
  // nothing is sent anywhere (nothing was written). A draft in the middle of
  // saving is not discarded.
  function discardCard() {
    if (!card || card.status !== "draft" || working) {
      return;
    }
    setPending(null);
    setCard(isAddMode ? createAskCard(context, { mode: intent.mode === "expense" ? "expense" : "add", splitGroupId: intent.splitGroupId }) : null);
    // Not now on one of several receipts: left for later, on to the next.
    if (card.receiptId && (receipts?.items?.length ?? 0) > 1) {
      putReceiptOff(card.receiptId);
      return;
    }
    if (card.receiptId) setReceipts((current) => finishReceipt(current, card.receiptId, "skipped"));
    appendThread(threadItem("note", { text: askCopy.card.discarded, tone: "calm" }));
  }

  async function undoSave() {
    if (!card?.saved || working) {
      return;
    }
    setWorking("undo");
    try {
      const result = await undoSavedEntry(card.saved);
      if (!result.ok) {
        appendThread(threadItem("note", { text: result.error }));
        return;
      }
      const month = card.fields.date.slice(0, 7);
      const hadSplit = Boolean(card.saved.splitExpenseId);
      setCard(markCardUndone(card));
      // The receipt is back to review with its card.
      if (card.receiptId) setReceipts((current) => reopenReceipt(current, card.receiptId));
      onEntryMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      if (hadSplit) {
        onSplitMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      }
      appendThread(threadItem("note", { text: askCopy.notes.undone }));
      void runBackgroundRefresh(entriesPage.refresh);
    } finally {
      setWorking("");
    }
  }

  async function changeSavedCategory(categoryName) {
    if (!card?.saved || working || !categoryName) {
      return false;
    }
    setWorking("category");
    try {
      const result = await updateSavedEntryCategory({ entryId: card.saved.entryId, categoryName });
      if (!result.ok) {
        appendThread(threadItem("note", { text: result.error }));
        return false;
      }
      setCard((current) => ({ ...current, fields: { ...current.fields, categoryName } }));
      onEntryMutation?.({ month: card.fields.date.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askCopy.notes.categoryChanged(categoryName) }));
      void runBackgroundRefresh(entriesPage.refresh);
      return true;
    } finally {
      setWorking("");
    }
  }

  // "Yes, <card>" on the Apple Pay card: only the entry's card changes.
  async function changeSavedCard(suggestion) {
    if (!card?.saved || working || !suggestion?.accountId) {
      return false;
    }
    setWorking("card");
    try {
      const result = await updateSavedEntryCard({ entryId: card.saved.entryId, accountId: suggestion.accountId });
      if (!result.ok) {
        appendThread(threadItem("note", { text: result.error }));
        return false;
      }
      setCard((current) => ({
        ...current,
        cardSuggestionAnswer: "accepted",
        fields: { ...current.fields, accountId: suggestion.accountId, accountName: suggestion.accountName }
      }));
      onEntryMutation?.({ month: card.fields.date.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: askCopy.notes.cardChanged(suggestion.accountName) }));
      void runBackgroundRefresh(entriesPage.refresh);
      return true;
    } finally {
      setWorking("");
    }
  }

  async function shareSavedEntry(splitGroupId, splitBasisPoints = undefined) {
    if (!card?.saved || working) {
      return false;
    }
    setWorking("share");
    try {
      const result = await addSavedEntryToSplits({ entryId: card.saved.entryId, splitGroupId, splitBasisPoints });
      if (!result.ok) {
        appendThread(threadItem("note", { text: result.error }));
        return false;
      }
      // "Non-group expenses" is no group a person named: the line says who
      // shares it instead, as Done for you does (Ask audit A13).
      const groupName = splitGroupId === "split-group-none" ? "" : splitGroups.find((group) => group.id === splitGroupId)?.name ?? "";
      const partner = partnerName(context, card.fields.ownerName);
      const sharedNote = splitBasisPoints === 5000 && partner ? askCopy.notes.addedHalfEach(partner, groupName) : askCopy.notes.addedToSplits(groupName);
      setCard((current) => ({
        ...current,
        share: { on: true, splitGroupId },
        saved: { ...current.saved, splitExpenseId: result.splitExpenseId ?? null, splitExpenseMonth: result.splitExpenseMonth ?? null, splitGroupId, splitGroupName: groupName }
      }));
      onSplitMutation?.({ month: result.splitExpenseMonth ?? card.fields.date.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      appendThread(threadItem("note", { text: sharedNote }));
      void runBackgroundRefresh(entriesPage.refresh);
      return true;
    } finally {
      setWorking("");
    }
  }

  async function pasteFromClipboard() {
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        const photos = [];
        for (const item of items) {
          const type = item.types.find((itemType) => itemType.startsWith("image/"));
          if (type) {
            const blob = await item.getType(type);
            photos.push(new File([blob], `pasted-receipt-${photos.length + 1}`, { type }));
          }
        }
        if (photos.length) {
          await readReceipts(photos);
          return;
        }
      }
      const text = navigator.clipboard?.readText ? (await navigator.clipboard.readText()).trim() : "";
      if (text) {
        await readSentence(text);
        return;
      }
      appendThread(threadItem("note", { text: askCopy.notes.pasteEmpty }));
    } catch {
      appendThread(threadItem("note", { text: askCopy.notes.pasteBlocked }));
      composerRef.current?.focus();
    }
  }

  function handleComposerPaste(event) {
    const files = [...(event.clipboardData?.files ?? [])].filter((item) => item.type.startsWith("image/"));
    if (files.length) {
      event.preventDefault();
      void readReceipts(files);
    }
  }

  function handleDrop(event) {
    const files = [...(event.dataTransfer?.files ?? [])].filter((item) => item.type.startsWith("image/"));
    if (files.length) {
      event.preventDefault();
      void readReceipts(files);
    }
  }

  // A file input's choice, taken before the input is cleared for the next one.
  function takeChosenPhotos(event) {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    void readReceipts(files);
  }

  const params = useMemo(() => buildContextParams(searchParams, view.id, selectedMonth, selectedScope), [searchParams, selectedMonth, selectedScope, view.id]);

  function goTo(pathname, extra = {}, base = params, state = undefined, hash = "") {
    const next = new URLSearchParams(base);
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined || value === null || value === "") {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    navigate({ pathname, search: `?${next.toString()}`, ...(hash ? { hash } : {}) }, state ? { state } : undefined);
  }

  // Back to the page the + or the receipt button opened Ask from, exactly
  // as it was (ask-origin.js): history.back when that page is right behind
  // Ask, the same as the phone's back gesture; else the kept place; else the
  // plain page for this view and month. A started card stays in the
  // conversation store, so nothing is lost and nothing needs confirming.
  // In the desktop panel the page beside it never left: the chip opens the
  // plain page there, as before.
  const backPlan = useMemo(() => {
    if (intent.from !== "entries" && intent.from !== "splits") {
      return null;
    }
    const next = new URLSearchParams(params);
    if (intent.from === "splits" && intent.splitGroupId) next.set("split_group", intent.splitGroupId);
    const fallback = { pathname: `/${intent.from}`, search: `?${next.toString()}` };
    return inDock
      ? { kind: /** @type {const} */ ("navigate"), to: fallback, state: undefined }
      : planAskBack({ from: intent.from, state: location.state, storage: sessionStore(), fallback });
  }, [inDock, intent.from, intent.splitGroupId, location.state, params]);
  const backHref = backPlan?.kind === "navigate"
    ? `${backPlan.to.pathname}${backPlan.to.search}`
    : readAskOrigin(location.state?.askOrigin)?.path ?? "";

  function goBackToOrigin() {
    if (backPlan?.kind === "history") {
      navigate(-1);
    } else if (backPlan) {
      navigate(backPlan.to, { state: backPlan.state });
    }
  }

  // Another way into Ask: the /ask route, or in the dock the dock's own
  // conversation (the page beside it stays).
  function openAsk(extra = {}) {
    if (!inDock) {
      goTo("/ask", extra);
      return;
    }
    getAskDockStore().setIntent(readAskIntent(new URLSearchParams(Object.entries(extra).filter(([, value]) => value))));
  }

  // The card brought back (Back to the unsaved entry, Bring it back): at the
  // bottom on the chip row, its top never cut by the header.
  function scrollCardIntoView() {
    const box = threadBoxRef.current;
    if (!box) return;
    scrollThreadToNews({ box, end: threadEndRef.current, focus: box.querySelector(":scope > .ask-card"), behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }

  const actions = {
    cash: () => {
      setCashPadStart({ startWith: "pad", personId: "" });
      setCashPadOpen(true);
    },
    scanReceipt: () => cameraInputRef.current?.click(),
    paste: () => void pasteFromClipboard(),
    addEntry: () => openAsk({ mode: "add", from: "ask" }),
    addExpense: () => openAsk({ mode: "expense", from: "ask" }),
    back: () => {
      if (backPlan) {
        goBackToOrigin();
      } else {
        openAsk();
      }
    },
    variant: (variant) => changeVariant(variant),
    swap: () => setCard((current) => swapTransferDirection(current)),
    addNote: () => {
      // The note field first, then focused in the same tap so a phone's
      // keyboard opens.
      flushSync(() => setMoreOpen(true));
      noteRef.current?.focus();
    },
    differentWallet: () => setOpenPicker(card?.variant === "transfer" ? "from" : "wallet"),
    shareOn: () => changeShare({ on: true }),
    shareOff: () => changeShare({ on: false }),
    answer: (question, option) => setCard((current) => answerCardQuestion(current, question, option, context)),
    focusField: (field) => {
      if (field === "amountMinor") amountRef.current?.focus();
      if (field === "description") descriptionRef.current?.focus();
      if (field === "accountId") setOpenPicker("wallet");
      if (field === "date") setOpenPicker("date");
    },
    editInForm: () => {
      // From the Splits receipt button: New split expense, filled in with
      // what the card drafted (ask-split-form-handoff.js). The values travel
      // in history state, so no amount or text is put in the link.
      if (intent.mode === "expense" && intent.from === "splits") {
        const splitDraft = card ? buildAskSplitFormDraft(card, context) : null;
        const splitGroupId = (card ? resolveShareGroupId(card, splitGroups) : "") || intent.splitGroupId;
        goTo("/splits", { split_group: splitGroupId, split_action: "add-expense" }, params, splitDraft ? { [ASK_SPLIT_DRAFT_STATE_KEY]: splitDraft } : undefined);
        return;
      }
      const fields = card?.fields;
      goTo("/entries", {
        action: "add-expense",
        source: "ask",
        amount: fields?.amountMinor ? (fields.amountMinor / 100).toFixed(2) : "",
        merchant: fields?.description,
        date: fields?.date,
        account_id: fields?.accountId,
        category: card?.variant === "expense" ? fields?.categoryName : "",
        note: fields?.note
      }, buildContextParams(new URLSearchParams(), view.id, fields?.date?.slice(0, 7) || selectedMonth, selectedScope));
    },
    backToEntries: () => goTo("/entries", { month: card?.fields.date.slice(0, 7) }),
    backToSplits: () => goTo("/splits", { split_group: card?.saved?.splitGroupId || intent.splitGroupId, month: card?.saved?.splitExpenseMonth || undefined }),
    openEntry: () => goTo("/entries", { month: card?.fields.date.slice(0, 7), editing_entry: card?.saved?.entryId }),
    openOnSplits: () => goTo("/splits", {
      view: view.id === "household" ? undefined : view.id,
      month: card?.saved?.splitExpenseMonth || card?.fields.date.slice(0, 7),
      split_group: card?.saved?.splitGroupId && card.saved.splitGroupId !== "split-group-none" ? card.saved.splitGroupId : undefined,
      editing_split_expense: card?.saved?.splitExpenseId
    }),
    undo: () => void undoSave(),
    // "Remember this for cash": that wallet becomes the person's cash
    // wallet (Payment ways, cash only); the chip turns into the line that
    // says so. No AI call, no allowance.
    rememberCash: (personId, account) => {
      void rememberCashWallet({ personId, cashAccountId: account.id }).then((result) => {
        if (result.ok) {
          setCard((current) => (current?.status === "saved" ? { ...current, cashRemembered: account.name } : current));
        } else {
          appendThread(threadItem("note", { text: cashPadCopy.followUpFailed }));
        }
      });
    },
    discard: () => discardCard(),
    // Try again after "No connection": the words in the message box (the
    // kept message, or what the person changed it to).
    // The unsaved card New chat put aside comes back as the newest item.
    bringBack: () => {
      updateConversation((current) => (current.asideCard && !current.card
        ? { ...current, card: current.asideCard, asideCard: null, pending: null, cardSlot: current.thread.filter((item) => item.kind !== "status").length }
        : current));
      window.requestAnimationFrame(() => scrollCardIntoView());
    },
    retry: () => {
      if (pending?.kind !== "retry" || working) return;
      const words = composerText.trim() || pending.text;
      setComposerText("");
      void readSentence(words, pending.focus && words === pending.text ? { focus: pending.focus } : {});
    },
    // The habits' suggestion under a saved card (Do this / Not this time).
    applyHabit: () => void habits.apply(),
    dismissHabit: () => habits.dismiss(),
    category: (categoryName) => void changeSavedCategory(categoryName),
    chooseCategory: () => setSavedPicker(true),
    shareSaved: (splitGroupId) => void shareSavedEntry(splitGroupId),
    // The split suggestion: on a draft it turns Splits on with the group
    // (saved with the card); on the Apple Pay card it is Add to Splits.
    acceptSplitSuggestion: () => {
      if (!splitSuggestion) return;
      if (card?.status === "saved") {
        setCard((current) => ({ ...current, splitSuggestionAnswer: "accepted" }));
        void shareSavedEntry(splitSuggestion.groupId);
        return;
      }
      setCard((current) => acceptSplitSuggestion(current, splitSuggestion));
    },
    declineSplitSuggestion: () => setCard((current) => declineSplitSuggestion(current)),
    // The card suggestion: on a draft "Yes" picks the card (saved with the
    // card); on the Apple Pay card it moves the saved entry.
    acceptCardSuggestion: () => {
      if (!cardSuggestion) return;
      if (card?.status === "saved") {
        void changeSavedCard(cardSuggestion);
        return;
      }
      setCard((current) => acceptCardSuggestion(current, cardSuggestion, context));
    },
    declineCardSuggestion: () => setCard((current) => declineCardSuggestion(current)),
    chooseFilterOption,
    answerPlanQuestion,
    answerTurnQuestion,
    switchView,
    resolveCheck: () => void resolveMoneyCheck(),
    keepCheck: () => void keepMoneyCheck(),
    openAnswerLink,
    openInEntries: () => {
      if (active?.kind === "answer" && isTrackedMonth(active.filter.month)) {
        navigate({ pathname: "/entries", search: `?${buildEntriesFilterSearch(active.filter).toString()}` });
      }
    },
    // Receipts sent in one go (ask-receipt-queue.js).
    nextReceipt,
    backToLeftReceipts: () => setReceipts((current) => reviewSkippedReceipts(current)),
    receiptIsNew,
    chooseReceiptEntry,
    receiptNotNow: (receiptId) => {
      if (working) return;
      setPending(null);
      putReceiptOff(receiptId);
    },
    // The unsaved card further up becomes the newest item again: it moves
    // below what was said since, and its chips and Save come back.
    backToCard: () => {
      const current = store.read(conversationKey) ?? conversation;
      setCardSlot(current.thread.filter((item) => item.kind !== "status").length);
      window.requestAnimationFrame(() => scrollCardIntoView());
    }
  };

  // The newest thing in the conversation owns the chips and the composer's
  // primary button: an open follow-up or view change, an answer, or the
  // card (findActiveItem in ask-chips.js).
  const active = findActiveItem({ thread, card, cardSlot, pending });
  const cardActive = active?.kind === "card";
  // The header's back link: the phone's Ask page after the + or the receipt
  // button opened it (in the desktop panel the page beside it never left).
  const showHeaderBack = !inDock && isAddMode && Boolean(backPlan);
  const receiptState = receipts?.items?.length ? receiptProgress(receipts) : null;
  // "Mine" on a receipt's items: the person in view, else the card's owner,
  // else the household's first person.
  const itemsMeId = (people ?? []).find((person) => person.id === view.id)?.id
    ?? (people ?? []).find((person) => person.name === card?.fields.ownerName)?.id
    ?? people?.[0]?.id
    ?? "";
  const chips = withReceiptChips(buildChipRow({
    active,
    intent,
    card,
    context,
    splitGroups,
    entries: entriesPage.page?.monthPage?.entries ?? [],
    today,
    partner: card ? partnerName(context, card.fields.ownerName) : "",
    viewLabel: active?.kind === "view" ? viewLabel(active.viewId, active.scope) : "",
    // A month with no entries at all has no Entries page to open (Entries
    // would show the nearest month instead).
    canOpenAnswer: active?.kind !== "answer" || isTrackedMonth(active.filter.month),
    moneyLabels: active?.kind === "money-check" ? skewCheckLabels(active.candidate) : null,
    splitSuggestion,
    cardSuggestion,
    habitSuggestion: card?.status === "saved" ? habits.suggestion : null,
    habitBusy: habits.busy === "apply",
    asideCard: conversation.asideCard ?? null,
    headerBack: showHeaderBack,
    justPaidFirst: justPaidLeads({ intent, config: padConfig }),
    actions
  }), {
    progress: receiptState,
    hasReady: Boolean(nextReadyReceipt(receipts)),
    // A receipt being reviewed, or a question or a reply that is newer.
    open: Boolean(openReceiptItem(receipts)) || Boolean(pending),
    actions
  });
  // Amount first on a phone (new-entry-pad.js): the empty new entry's $0.00
  // opens Just paid, and the entry sits low, above the chips, until it has
  // content.
  const amountTapOpensPad = !inDock && amountOpensPad({ intent, card, isPhone, config: padConfig });
  const entrySitsLow = !inDock && emptyEntrySitsLow({ intent, card, isPhone, rowsInUse: Boolean(openPicker) || moreOpen, config: padConfig });
  // The pad's way out to this page, focusing the message box in the same tap
  // so a phone's keyboard opens.
  function typeInstead() {
    flushSync(() => setCashPadOpen(false));
    composerRef.current?.focus();
  }

  // After Undo the card waits with Send, not Save, until it is changed.
  const showSave = Boolean(cardActive && card.status !== "saved" && !composerText.trim() && !isUnchangedSinceUndo(card));
  const canSave = Boolean(validation?.canSave) && !working;
  const title = !isAddMode
    ? askCopy.title
    : card?.status === "saved"
      ? askCopy.savedTitle
      : askCopy.newTitle[card?.variant ?? "expense"];
  const scopeLabel = view.id !== "household" && !isAddMode ? messages.views.scopeShortLabel[selectedScope] ?? "" : "";
  const contextLine = askCopy.contextLine([view.label, scopeLabel, formatShortMonth(isShortcut ? shortcutMonth : selectedMonth)]);
  const cardPlaceholder = !card
    ? askCopy.composer.chatPlaceholder
    : card.status === "saved"
      ? askCopy.composer.savedPlaceholder
      : card.origin || card.touched
        ? askCopy.composer.changePlaceholder
        : askCopy.composer.addPlaceholder;
  const placeholder = voiceState.status === "listening"
    ? askCopy.voice.listening
    : voiceState.status === "transcribing" ? askCopy.voice.transcribing : cardPlaceholder;
  const pendingQuestion = cardActive && card.status === "draft" ? card.questions[0] ?? null : null;
  const chipSignature = chips.items.map((chip) => chip.key).join("|");
  const settledThread = thread.filter((item) => item.kind !== "status");
  const statusItems = thread.filter((item) => item.kind === "status");
  const questionPrompt = chips.prompt;
  // New chat: in chat mode, once there is something to start over from.
  const showNewChat = !isAddMode && !isShortcut && Boolean(settledThread.length || card || composerText.trim() || pending);
  const answerProps = {
    queryClient,
    fetchEntriesPage,
    accounts,
    categories,
    people,
    trackedMonths,
    today,
    turn: {
      busy: Boolean(working),
      onSaveSplit: (itemId) => void saveTurnSplit(itemId),
      onDiscardSplit: (itemId) => discardTurnItem(itemId, "split-proposal", askCopy.turn.split.discarded),
      onSplitAsPercent: (itemId) => splitAsPercent(itemId),
      onUndoSplit: (itemId) => void undoTurnSplit(itemId),
      onOpenSplit: openTurnSplit,
      onSaveSettlement: (itemId) => void saveTurnSettlement(itemId),
      onDiscardSettlement: (itemId) => discardTurnItem(itemId, "settlement-draft", askCopy.turn.settlement.discarded),
      onOpenSettlement: openTurnSettlement,
      onSaveChange: (itemId) => void saveTurnChange(itemId),
      onDiscardChange: (itemId) => discardTurnItem(itemId, "change-draft", askCopy.turn.change.discarded),
      onUndoChange: (itemId) => void undoTurnChange(itemId),
      onConfirmChange: confirmTurnChange,
      onChooseTransfer: (itemId, choiceId) => {
        const item = turnItem(itemId, "change-draft");
        if (item?.status === "draft" && !working) updateThreadItem(itemId, { choiceId });
      },
      onRuleChange: (itemId) => void saveTurnRule(itemId),
      onOpenChange: openTurnChange,
      onLinkMatch: (itemId, matchId) => void linkTurnMatchItem(itemId, matchId),
      onSkipMatch: skipTurnMatch,
      onOpenMatches: (itemId) => {
        const item = turnItem(itemId, "matches");
        goTo("/splits", { month: item?.month });
      }
    },
    plan: {
      busy: Boolean(working),
      onSave: (itemId) => void savePlanDraft(itemId),
      onDiscard: discardPlanDraft,
      onUndo: (itemId) => void undoPlanDraft(itemId),
      onOpenMonth: openPlanMonth
    }
  };

  // In the dock: the field hides once this conversation is here, the words
  // typed into it (and a photo dropped on it) carry over once, and a
  // person's open (or "/") puts focus in the message box.
  useEffect(() => {
    if (!inDock) return undefined;
    const dock = getAskDockStore();
    dock.setReady(true);
    const takeText = (text) => {
      // As typed, trailing space included: the person may still be typing.
      const before = store.read(conversationKey)?.composerText ?? "";
      setComposerText(before && !/\s$/.test(before) ? `${before} ${text}` : `${before}${text}`);
    };
    const handoff = dock.takeHandoff();
    if (handoff.insight) {
      void askAboutInsight(handoff.insight);
    }
    if (handoff.question) {
      void readSentence(handoff.question);
    }
    if (handoff.text) {
      takeText(handoff.text);
    }
    if (handoff.file) {
      void readReceipts([].concat(handoff.file));
    }
    // While this conversation is open, the field's words go into the
    // message box, and an insight or a lead's "Ask about this" question is
    // asked at once (openAskDockNow's `text`, `insight` and `question`).
    const onDockChange = () => {
      // Only the conversation the dock now shows takes it (opening with a
      // new way in tells this one first, before it gives way).
      const snapshot = dock.getSnapshot();
      if ((snapshot.draftText || dock.hasQuestionHandoff()) && askConversationKey(snapshot.intent) === conversationKey) {
        const next = dock.takeHandoff();
        if (next.text) takeText(next.text);
        if (next.file) void readReceipts([].concat(next.file));
        if (next.insight) void askAboutInsight(next.insight);
        if (next.question) void readSentence(next.question);
      }
      if (dock.takeFocusRequest()) composerRef.current?.focus();
    };
    onDockChange();
    const unsubscribe = dock.subscribe(onDockChange);
    return () => {
      unsubscribe();
      dock.setReady(false);
    };
    // Once per conversation shown in the dock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inDock, conversationKey]);

  // On a phone, "Ask about this" opens /ask with the insight in history
  // state (App.jsx): asked once, then dropped from the entry, so a reload
  // or going back and forward does not ask it again.
  const stateInsight = inDock ? null : location.state?.askInsight ?? null;
  useEffect(() => {
    if (!stateInsight || typeof stateInsight !== "object" || askedInsightHandoffs.has(stateInsight)) {
      return;
    }
    askedInsightHandoffs.add(stateInsight);
    const { askInsight: _asked, ...restState } = location.state ?? {};
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: Object.keys(restState).length ? restState : null });
    void askAboutInsight(stateInsight);
    // Once per insight handed over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateInsight]);

  // On a phone, a lead's "Ask about this" (ui/money-actions.jsx) opens /ask
  // with its question in history state (App.jsx): sent once as if typed,
  // then dropped from the entry, so a reload or going back and forward does
  // not ask it again.
  const stateQuestion = inDock || isAddMode ? null : location.state?.askQuestion ?? null;
  useEffect(() => {
    if (!stateQuestion || typeof stateQuestion !== "object" || typeof stateQuestion.text !== "string" || askedInsightHandoffs.has(stateQuestion)) {
      return;
    }
    askedInsightHandoffs.add(stateQuestion);
    const { askQuestion: _asked, ...restState } = location.state ?? {};
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: Object.keys(restState).length ? restState : null });
    void readSentence(stateQuestion.text);
    // Once per question handed over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateQuestion]);

  // Escape closes the popup, unless something inside already handled it
  // (a menu or picker) or the person is typing in a field on the page
  // beside it; the docked panel, a fixture beside the page, closes only
  // when focus is inside it. Focus then goes back to the Ask field.
  const articleRef = useRef(/** @type {HTMLElement | null} */ (null));
  // The new look's word bar steps aside with the keyboard up (page flag).
  const newLook = useNewLook();
  useAskKeyboardFit(articleRef, threadBoxRef, !inDock, { flagKeyboard: newLook });
  useEffect(() => {
    if (!inDock) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      const inside = Boolean(active && articleRef.current?.closest(".ask-dock")?.contains(active));
      const typingOnPage = !inside && active instanceof HTMLElement && (active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName));
      if (inside || (placement === "popup" && !typingOnPage)) {
        event.preventDefault();
        getAskDockStore().close({ returnFocus: true });
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [inDock, placement]);

  // A new set of chips starts scrolled to its first chip (focus stays put).
  useLayoutEffect(() => {
    if (chipsRef.current) {
      chipsRef.current.scrollLeft = 0;
    }
  }, [chipSignature]);

  // The + menu closes first, then does what was chosen (a file picker or
  // the paste reader) inside the same tap.
  function chooseFromAddMenu(action) {
    setAddMenuOpen(false);
    action();
  }

  function startVoice() {
    voiceBaseRef.current = composerText;
    setVoiceAnnouncement("");
    return voice.start();
  }

  // Hold to talk, or tap to start and tap to stop (createPressGesture).
  function handleMicPointerDown(event) {
    if (event.button !== 0) {
      return;
    }
    // Keeps focus (and the phone's keyboard) where it is, and stops a long
    // press from selecting text.
    event.preventDefault();
    // The release reaches the mic even if it moves under the finger (Save
    // turns into the narrower Send arrow once words arrive).
    event.currentTarget.setPointerCapture?.(event.pointerId);
    micPointerRef.current = true;
    if (micGesture.down(voice.getState().status !== "idle") === "start") {
      micRetryRef.current = !startVoice();
    }
  }

  function handleMicPointerUp() {
    if (micGesture.up(voice.getState().status === "listening") === "stop") {
      voice.stop();
    }
  }

  function handleMicPointerCancel() {
    if (micGesture.cancel(voice.getState().status === "listening") === "stop") {
      voice.stop();
    }
  }

  function handleMicClick() {
    if (micPointerRef.current) {
      micPointerRef.current = false;
      // A browser that wanted a tap before listening gets it now.
      if (micRetryRef.current) {
        micRetryRef.current = false;
        startVoice();
      }
      return;
    }
    // A keyboard or screen reader press: a plain toggle.
    if (voice.getState().status === "idle") {
      startVoice();
    } else {
      voice.stop();
    }
  }

  function submitComposer(event) {
    event.preventDefault();
    // Sending is always the person's tap; it ends any listening first.
    if (voiceActive) {
      voice.cancel();
    }
    const text = composerText.trim();
    if (!text) {
      void saveCard();
      return;
    }
    // Past the Ask routes' cap the message stays in the box with the hint
    // under it saying so; nothing is sent.
    if (working || messageTooLong) {
      return;
    }
    setComposerText("");
    void readSentence(text);
  }

  const messageLength = askMessageLength(composerText);
  const messageTooLong = limitState(messageLength, ASK_MESSAGE_MAX).over;

  const newChatButton = showNewChat ? (
    <button type="button" className="ask-new-chat" onClick={onNewChat} disabled={Boolean(working)}>
      <SquarePen size={16} aria-hidden="true" />
      {askCopy.newChat}
    </button>
  ) : null;

  return (
    <article
      ref={articleRef}
      className={`panel ask-page${isAddMode ? " is-add-mode" : ""}${entrySitsLow ? " is-entry-low" : ""}${inDock ? ` is-in-dock is-${placement}` : ""}`}
      aria-labelledby="ask-page-title"
      onDragOver={(event) => {
        if ([...(event.dataTransfer?.types ?? [])].includes("Files")) {
          event.preventDefault();
        }
      }}
      onDrop={handleDrop}
    >
      <header className={`ask-head${isAddMode ? " is-inline" : ""}${showNewChat ? " has-new-chat" : ""}${inDock ? " has-actions" : ""}${showHeaderBack ? " has-back" : ""}`}>
        {showHeaderBack ? (
          <a
            className="ask-back"
            href={backHref}
            aria-label={askCopy.chips.backTo(askCopy.backLabels[intent.from])}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                return;
              }
              event.preventDefault();
              goBackToOrigin();
            }}
          >
            {askCopy.chips.back(askCopy.backLabels[intent.from])}
          </a>
        ) : null}
        <h2 id="ask-page-title">{title}</h2>
        <span className="ask-context">{contextLine}</span>
        {inDock ? (
          <span className="ask-head-actions">
            {newChatButton}
            {canExpand ? (
              <button type="button" className="ask-dock-expand" aria-label={messages.askDock.expand} title={messages.askDock.expand} onClick={() => getAskDockStore().expand()}>
                <Maximize2 size={18} aria-hidden="true" />
              </button>
            ) : null}
            <button type="button" className="ask-dock-close" aria-label={messages.askDock.closeLabel} onClick={() => getAskDockStore().close({ returnFocus: true })}>
              {messages.askDock.close}
            </button>
          </span>
        ) : newChatButton}
      </header>

      <div ref={threadBoxRef} className="ask-thread" role="log" aria-live="polite" aria-relevant="additions text" aria-label={askCopy.threadLabel}>
        <AskClaudeCreditNotice queryClient={queryClient} enabled={creditStatusEnabled} fetchRequiredQuery={fetchRequiredQuery} />
        {!isAddMode && !isShortcut ? (
          <RemindersBlock
            queryClient={queryClient}
            view={view}
            enabled={creditStatusEnabled}
            placement={placement}
            fetchRequiredQuery={fetchRequiredQuery}
            onOpen={(target) => {
              // Payments that need a few words open the quick pad's list here.
              if (target.pad === "words") {
                setCashPadStart({ startWith: "words", personId: target.personId ?? "" });
                setCashPadOpen(true);
                return;
              }
              goTo(target.pathname, target.extra, params, undefined, target.hash);
            }}
            // Transfers linked from To do: the pages that show them refresh.
            onLinked={() => onEntryMutation?.({ month: today.slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true })}
          />
        ) : null}
        {!isAddMode && !isShortcut ? (
          <AskBriefCard queryClient={queryClient} view={view} scope={selectedScope} month={selectedMonth} accounts={accounts} params={params} />
        ) : null}
        {/* What Ask did by itself sits with the reminders at the top, folded,
            never as the last line above the chips (Ask audit A24). */}
        <AskDoneForYou items={habits.items} groups={habits.groups} groupLines={habits.groupLines} busy={habits.busy} error={card?.status === "saved" ? "" : habits.error} onUndo={habits.undo} onUndoGroup={habits.undoGroup} onOpenGroup={habits.loadGroupLines} onStop={habits.stop} openGroupId={doneGroupId} />
        {!isAddMode && !isShortcut && !card && !thread.length ? <EmptyState compact title={askCopy.greeting}>{askCopy.greetingHint}</EmptyState> : null}
        {/* Example questions on an empty conversation: a tap sends one, as a
            question chip does. Fixed words, answered by the rules too. */}
        {!isAddMode && !isShortcut && !card && !thread.length ? (
          <div className="ask-examples" role="group" aria-label={askCopy.examples.label}>
            {askCopy.examples.items.map((text) => (
              <button key={text} type="button" className="ask-chip ask-example" disabled={Boolean(working)} onClick={() => { void readSentence(text); }}>{text}</button>
            ))}
          </div>
        ) : null}
        {settledThread.slice(0, card ? cardSlot : settledThread.length).map((item) => <ThreadItem key={item.id} item={item} settled={settledIds.has(item.id)} answerProps={answerProps} />)}
        {card ? (
          <AskEntryCard
            settled={cardWasSettled}
            card={card}
            context={context}
            today={today}
            descriptionRef={descriptionRef}
            amountRef={amountRef}
            onAmountTap={amountTapOpensPad ? actions.cash : undefined}
            onChange={updateCard}
            walletChipRef={savedWalletAnchorRef}
            onOpenField={(key) => {
              // A chip opens its row's picker; the owner row folds into More
              // details. On a wide screen the row is a native select, so it
              // takes focus (and opens, where a browser allows it).
              if (key === "wallet" && card?.status === "saved") {
                setSavedWalletPicker(true);
                return;
              }
              // A card on its way to the server takes no edits.
              if (card?.status !== "draft") return;
              if (key === "owner") setMoreOpen(true);
              setOpenPicker(key);
              window.requestAnimationFrame(() => {
                const select = document.querySelector(`[data-ask-row="${key}"] select`);
                if (select instanceof HTMLSelectElement) {
                  select.focus();
                  try {
                    select.showPicker?.();
                  } catch {
                    // Focus alone is enough where a select cannot open from script.
                  }
                }
              });
            }}
          />
        ) : null}
        {card?.status === "saved" ? (
          <>
            <AskDoneInline items={habits.items.filter((item) => item.entryId === card.saved?.entryId)} busy={habits.busy} error={habits.suggestion ? "" : habits.error} onUndo={habits.undo} />
            <AskSuggestionRow suggestion={habits.suggestion} busy={habits.busy} error={habits.error} onApply={() => void habits.apply()} onDismiss={habits.dismiss} inChips={chips.items.some((chip) => chip.key === "habit-apply")} />
          </>
        ) : null}
        {card && card.status !== "saved" && !entrySitsLow ? (
          <AskCardRows
            card={card}
            context={context}
            today={today}
            splitGroups={splitGroups}
            moreOpen={moreOpen}
            onToggleMore={() => setMoreOpen((open) => !open)}
            openPicker={openPicker}
            onOpenPickerChange={setOpenPicker}
            noteRef={noteRef}
            onChange={updateCard}
            onVariantChange={changeVariant}
            onShareChange={changeShare}
            itemsSlot={card.variant === "expense" && (card.receiptItems || card.receiptItemsUnreliable) ? (
              <AskReceiptItems
                card={card}
                people={(context.people ?? []).slice(0, 2)}
                meId={itemsMeId}
                disabled={Boolean(working) || card.status !== "draft"}
                onOwner={(index, owner) => setCard((current) => (current ? setReceiptItemOwner(current, index, owner, context) : current))}
              />
            ) : null}
          />
        ) : null}
        {card?.status === "draft" && (!isCardEmpty(card) || card.receiptId) ? (
          <BottomActions
            className="ask-plan-actions ask-card-discard"
            // One of several receipts is put off for later, not thrown away.
            quietLabel={card.receiptId && (receiptState?.total ?? 0) > 1 ? askCopy.receipts.notNow : askCopy.card.discard}
            onQuiet={discardCard}
            quietDisabled={Boolean(working)}
          />
        ) : null}
        {card && card.status === "draft" && card.variant === "transfer" && transferMatch ? (
          <AskTransferMatchRows
            match={transferMatch}
            currency={context.accounts?.find((account) => account.id === card.fields.accountId)?.currency ?? "SGD"}
            disabled={Boolean(working)}
            onChoose={(id) => setCard((current) => chooseTransferMatch(current, id))}
          />
        ) : null}
        {card ? settledThread.slice(cardSlot).map((item) => <ThreadItem key={item.id} item={item} settled={settledIds.has(item.id)} answerProps={answerProps} />) : null}
        {receiptState && receiptState.total > 1 ? (
          <AskReceiptQueueList
            receipts={receipts}
            busy={Boolean(working)}
            canRetry={hasReceiptPhoto}
            onRetry={retryReceiptRead}
            onTypeInstead={typeReceiptInstead}
          />
        ) : null}
        {statusItems.map((item) => <ThreadItem key={item.id} item={item} answerProps={answerProps} />)}
        {card?.saveError ? <p className="ask-note is-error" role="alert">{card.saveError}</p> : null}
        <AskWaitingList
          areTotalsVisible={areTotalsVisible}
          onSent={(entry) => onEntryMutation?.({ month: String(entry?.date ?? today).slice(0, 7), invalidateEntries: true, invalidateMonth: true, invalidateSummary: true })}
        />
        {questionPrompt ? <p className="ask-note ask-question" data-question-field={pendingQuestion?.field ?? ""}>{questionPrompt}</p> : null}
        <div ref={threadEndRef} />
      </div>

      <div className="ask-bottom">
        {chips.items.length ? (
          <div ref={chipsRef} className="ask-chips" role="group" aria-label={askCopy.chipsLabel}>
            {chips.items.map((chip) => (
              <button
                key={chip.key}
                type="button"
                className={`ask-chip${chip.primary ? " is-primary" : ""}${chip.back ? " is-back" : ""}`}
                disabled={Boolean(working) || chip.disabled}
                onClick={chip.onClick}
              >
                {chip.label}
              </button>
            ))}
          </div>
        ) : null}
        <LimitHint
          className="ask-limit-hint"
          size={messageLength}
          max={ASK_MESSAGE_MAX}
          near={limitsCopy.messageLong}
          over={limitsCopy.messageTooLong}
        />
        {/* The cash pad sits outside the composer form: a portal still
            bubbles React events (its note form's submit) to its parents. */}
        {cashPadOpen ? (
          <Suspense fallback={null}>
          <CashPadSheet
            open={cashPadOpen}
            onOpenChange={setCashPadOpen}
            startWith={cashPadStart.startWith === "words" ? "words" : "pad"}
            startPersonId={cashPadStart.personId}
            onTypeInstead={isAddMode && card?.status === "draft" && cashPadStart.startWith === "pad" ? typeInstead : undefined}
            people={people}
            accounts={accounts}
            categories={categories}
            viewId={view.id}
            onChanged={(month) => {
              onEntryMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
              onSplitMutation?.({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
            }}
          />
          </Suspense>
        ) : null}
        <form className="ask-composer" onSubmit={submitComposer}>
          <span className="ask-sr-only" role="status" aria-live="polite">{voiceAnnouncement}</span>
          <input ref={cameraInputRef} className="ask-file-input" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" onChange={takeChosenPhotos} />
          <input ref={attachInputRef} className="ask-file-input" type="file" accept="image/*" multiple tabIndex={-1} aria-hidden="true" onChange={takeChosenPhotos} />
          {/* One rounded field: the + glyph, the message box, the mic glyph.
              Send (or Save) outside it is the only filled button. */}
          <div className="ask-field">
            <Popover.Root open={addMenuOpen} onOpenChange={setAddMenuOpen}>
              <Popover.Trigger asChild>
                <button type="button" className="ask-glyph ask-plus" aria-label={askCopy.composer.add} title={askCopy.composer.add} disabled={Boolean(working)}>
                  <Plus size={20} aria-hidden="true" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  className="ask-add-menu"
                  side="top"
                  align="start"
                  sideOffset={6}
                  collisionPadding={12}
                  tabIndex={-1}
                  // Focus the menu itself, not its first option, so a tap
                  // does not show "Take a photo" as chosen; Tab reaches the
                  // options and Escape closes it.
                  onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
                  }}
                >
                  <div className="ask-add-menu-list" role="group" aria-label={askCopy.composer.add}>
                    <button type="button" onClick={() => chooseFromAddMenu(() => cameraInputRef.current?.click())}>
                      <Camera size={18} aria-hidden="true" />
                      {askCopy.composer.menu.takePhoto}
                    </button>
                    <button type="button" onClick={() => chooseFromAddMenu(() => attachInputRef.current?.click())}>
                      <Image size={18} aria-hidden="true" />
                      {askCopy.composer.menu.choosePhoto}
                    </button>
                    <button type="button" onClick={() => chooseFromAddMenu(() => void pasteFromClipboard())}>
                      <ClipboardPaste size={18} aria-hidden="true" />
                      {askCopy.composer.menu.paste}
                    </button>
                  </div>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <textarea
              ref={composerRef}
              className="ask-input"
              rows={1}
              aria-label={askCopy.composer.label}
              placeholder={placeholder}
              value={composerText}
              readOnly={voiceState.status === "listening" || voiceState.status === "transcribing"}
              enterKeyHint="send"
              onChange={(event) => setComposerText(event.target.value)}
              onPaste={handleComposerPaste}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  submitComposer(event);
                }
              }}
            />
            {voiceState.status === "hidden" ? null : (
              <button
                type="button"
                className={`ask-glyph ask-mic${voiceState.status === "listening" ? " is-listening" : ""}`}
                aria-label={voiceActive ? askCopy.voice.stop : askCopy.voice.start}
                title={voiceActive ? askCopy.voice.stop : askCopy.voice.start}
                disabled={Boolean(working) || voiceState.status === "transcribing"}
                onPointerDown={handleMicPointerDown}
                onPointerUp={handleMicPointerUp}
                onPointerCancel={handleMicPointerCancel}
                onClick={handleMicClick}
                onContextMenu={(event) => event.preventDefault()}
              >
                <Mic size={20} aria-hidden="true" />
              </button>
            )}
          </div>
          {showSave ? (
            <button type="submit" className="ask-save" disabled={!canSave} aria-describedby={canSave ? undefined : "ask-save-hint"}>
              {card?.status === "saving" ? askCopy.composer.saving : askCopy.composer.save}
            </button>
          ) : (
            <button type="submit" className="ask-send" aria-label={askCopy.composer.send} disabled={Boolean(working) || messageTooLong}>
              <ArrowUp size={20} aria-hidden="true" />
            </button>
          )}
          {showSave && !canSave ? <span id="ask-save-hint" className="ask-sr-only">{askCopy.composer.saveHint}</span> : null}
        </form>
      </div>
      {card?.status === "saved" ? (
        <SavedCategoryPicker
          open={savedPicker}
          onOpenChange={setSavedPicker}
          value={card.fields.categoryName}
          description={card.fields.description}
          categories={categories}
          onValueChange={(categoryName) => {
            setSavedPicker(false);
            actions.category(categoryName);
          }}
        />
      ) : null}
      {card?.status === "saved" ? (
        <SavedWalletPicker
          open={savedWalletPicker}
          onOpenChange={setSavedWalletPicker}
          value={card.fields.accountId}
          accounts={context.accounts ?? []}
          anchorRef={savedWalletAnchorRef}
          onValueChange={(accountId) => {
            const account = context.accounts?.find((item) => item.id === accountId);
            return account ? changeSavedCard({ accountId, accountName: account.name }) : false;
          }}
        />
      ) : null}
    </article>
  );
}

// The category picker behind the saved card's "Choose category" chip: the
// shared category list (search, best guess first), a popover under the card
// on a desktop and the picker sheet on a phone.
function SavedCategoryPicker({ open, onOpenChange, value, description, categories, onValueChange }) {
  const options = categories
    .filter((category) => category.name !== "Transfer")
    .map((category) => ({ value: category.name, label: category.name }));
  return (
    <CategoryPickerHost
      open={open}
      onOpenChange={onOpenChange}
      anchor={<span className="ask-saved-picker" />}
      title={askCopy.card.rows.category}
      options={options}
      value={value}
      description={description}
      onChoose={onValueChange}
    />
  );
}

function SavedWalletPicker({ open, onOpenChange, value, accounts, anchorRef, onValueChange }) {
  const options = accounts
    .filter((account) => account.isActive !== false)
    .map((account) => ({
      value: account.id,
      label: account.ownerLabel ? `${account.name} · ${account.ownerLabel}` : account.name
    }));
  return (
    <CategoryPickerHost
      open={open}
      onOpenChange={onOpenChange}
      anchorRef={anchorRef}
      returnFocusRef={anchorRef}
      title={askCopy.card.rows.wallet}
      options={options}
      value={value}
      searchLabel="Search wallets"
      searchPlaceholder="Search wallets"
      onChoose={onValueChange}
    />
  );
}

function ThreadItem({ item, settled = false, answerProps }) {
  const settledClass = settled ? " is-settled" : "";
  if (item.kind === "answer") {
    const { today: _today, plan: _plan, ...filterAnswerProps } = answerProps;
    return <AskAnswerCard filter={item.filter} settled={settled} {...filterAnswerProps} />;
  }
  if (item.kind === "plan-draft") {
    // A discarded draft leaves only its note ("Discarded. The plan is unchanged.").
    if (item.status === "discarded") {
      return null;
    }
    const { plan } = answerProps;
    return (
      <AskPlanDraftCard
        item={item}
        categories={answerProps.categories}
        people={answerProps.people}
        busy={plan.busy}
        settled={settled}
        onSave={() => plan.onSave(item.id)}
        onDiscard={() => plan.onDiscard(item.id)}
        onUndo={() => plan.onUndo(item.id)}
        onOpenMonth={() => plan.onOpenMonth(item.id)}
      />
    );
  }
  if (item.kind === "split-proposal") {
    if (item.status === "discarded") {
      return null;
    }
    const { turn } = answerProps;
    return (
      <AskSplitProposalCard
        item={item}
        busy={turn.busy}
        settled={settled}
        onSave={() => turn.onSaveSplit(item.id)}
        onDiscard={() => turn.onDiscardSplit(item.id)}
        onUndo={() => turn.onUndoSplit(item.id)}
        onGuess={() => turn.onSplitAsPercent(item.id)}
        onOpen={() => turn.onOpenSplit(item.id)}
      />
    );
  }
  if (item.kind === "settlement-draft") {
    if (item.status === "discarded") {
      return null;
    }
    const { turn } = answerProps;
    return (
      <AskSettlementDraftCard
        item={item}
        busy={turn.busy}
        settled={settled}
        onSave={() => turn.onSaveSettlement(item.id)}
        onDiscard={() => turn.onDiscardSettlement(item.id)}
        onOpen={() => turn.onOpenSettlement(item.id)}
      />
    );
  }
  if (item.kind === "change-draft") {
    if (item.status === "discarded") {
      return null;
    }
    const { turn } = answerProps;
    return (
      <AskChangeCard
        item={item}
        busy={turn.busy}
        settled={settled}
        onSave={() => turn.onSaveChange(item.id)}
        onDiscard={() => turn.onDiscardChange(item.id)}
        onUndo={() => turn.onUndoChange(item.id)}
        onConfirm={() => turn.onConfirmChange(item.id)}
        onChooseTransfer={(choiceId) => turn.onChooseTransfer(item.id, choiceId)}
        onRule={() => turn.onRuleChange(item.id)}
        onOpen={() => turn.onOpenChange(item.id)}
      />
    );
  }
  if (item.kind === "matches") {
    const { turn } = answerProps;
    return (
      <AskMatchesCard
        item={item}
        busy={turn.busy}
        settled={settled}
        onLink={(matchId) => turn.onLinkMatch(item.id, matchId)}
        onSkip={(matchId) => turn.onSkipMatch(item.id, matchId)}
        onOpen={() => turn.onOpenMatches(item.id)}
      />
    );
  }
  if (item.kind === "money-answer") {
    return <AskMoneyAnswerCard id={item.id} answer={item.answer} wording={item.wording} intent={item.intent} settled={settled} />;
  }
  if (item.kind === "money-check") {
    return <AskSkewCheckCard id={item.id} candidate={item.candidate} status={item.status} today={answerProps.today} settled={settled} />;
  }
  if (item.kind === "insight-answer") {
    return (
      <AskInsightAnswerCard
        id={item.id}
        answer={item.answer}
        explanation={item.explanation}
        settled={settled}
        queryClient={answerProps.queryClient}
        fetchEntriesPage={answerProps.fetchEntriesPage}
        trackedMonths={answerProps.trackedMonths}
        today={answerProps.today}
      />
    );
  }
  if (item.kind === "me") {
    return item.hiddenText ? <MoneyMessage item={item} settledClass={settledClass} /> : <p className={`ask-me${settledClass}`} id={item.id}>{item.text}</p>;
  }
  if (item.kind === "photo") {
    return (
      <figure className="ask-receipt-thumb">
        <img src={item.url} alt={askCopy.card.receiptThumb} />
      </figure>
    );
  }
  if (item.kind === "photos") {
    return (
      <figure className="ask-receipt-thumbs">
        {item.urls.map((url, index) => <img key={url} src={url} alt={askCopy.receipts.photoAlt(index + 1)} />)}
      </figure>
    );
  }
  if (item.kind === "status") {
    return <p className="ask-note is-status" aria-busy="true">{item.text}</p>;
  }
  if (item.kind === "source") {
    return <p className="ask-note is-source" data-reply-source={item.source}>{askCopy.turn.source[item.source] ?? ""}</p>;
  }
  return <p className={`ask-note${item.tone === "calm" ? " is-calm" : ""}${settledClass}`}>{item.text}</p>;
}

// A message that carries amounts (an insight question): with money hidden it
// reads as its hidden words instead, so no figure or sign shows.
function MoneyMessage({ item, settledClass }) {
  const { areTotalsVisible } = useMoneyPrivacy();
  return <p className={`ask-me${settledClass}`} id={item.id}>{areTotalsVisible ? item.text : item.hiddenText}</p>;
}

// Why a plan request drew no draft, in plain words. A line that is short
// keeps its amount out of sight while money is hidden.
function describePlanNote(note, totalsVisible) {
  const notes = askPlanCopy.notes;
  const month = (key) => formatMonthYear(key);
  if (note.reason === "no_plan_to_copy") return notes.noPlanToCopy(month(note.month));
  if (note.reason === "same_month") return notes.sameMonth(month(note.month));
  if (note.reason === "unknown_line") return notes.unknownLine(note.name, month(note.month));
  if (note.reason === "nothing_changes") return notes.nothingChanges(month(note.month));
  if (note.reason === "not_enough") return totalsVisible ? notes.notEnough(note.label, moneyWithCurrency(note.plannedMinor)) : notes.notEnoughHidden(note.label);
  return notes.moveMixed;
}

// The page beside the desktop panel, for the turn's context.
function pageOf(pathname) {
  const page = String(pathname ?? "").split("/")[1] ?? "";
  return ["summary", "month", "entries", "splits", "imports", "settings", "faq"].includes(page) ? page : "ask";
}

// The view, month and scope the person is looking at, carried to whichever
// page a chip opens.
function buildContextParams(searchParams, viewId, month, scope) {
  const next = new URLSearchParams();
  const view = searchParams.get("view") ?? viewId;
  if (view) next.set("view", view);
  if (month) next.set("month", month);
  if (scope) next.set("scope", scope);
  return next;
}
