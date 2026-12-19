import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { APP_TIME_ZONE, todayInAppTimeZone } from "./app-dates";
import { newLookCopy } from "./copy/new-look-copy";
import { setNewLookActions, setNewLookAskOrigin } from "./new-look-bridge";
import { setDeskSideSlot, useDeskLayout } from "./new-look-desk";
import { useHold } from "./new-look-hold";
import { PAGE_FLAG, holdPageFlag } from "./page-flags";
import {
  SCOPE_CHOICES,
  peopleRow,
  monthTitleWords,
  msUntilNextAppDay,
  overlayAboveAskLayer,
  readSwipe,
  isPullDown,
  scopeSuffix,
  stepPage,
  pageTitleWord,
  railWords,
  wordBarScrollLeft,
  wordBarWords
} from "./new-look-model";
import { loadTripEvents } from "./trip-events-api";
import { askThreadChipLabel, askThreadPageFrom, askThreadPageKey, askThreadsOnDevice } from "./ask-threads";
import "./new-look.css";

const copy = newLookCopy;
// The thread lists come with the Ask route's chunk, which the layer loads
// anyway (DOMAIN.md "Ask Thread").
const AskThreadsList = lazy(() => import("./ask-panel.jsx").then((module) => ({ default: module.AskThreadsList })));
const AskArchivedThreads = lazy(() => import("./ask-panel.jsx").then((module) => ({ default: module.AskArchivedThreads })));
// The shell's tab and path for each word-bar page (App's routeTabs).
const PAGE_TARGETS = {
  home: { id: "summary", path: "/summary" },
  entries: { id: "entries", path: "/entries" },
  splits: { id: "splits", path: "/splits" },
  month: { id: "month", path: "/month" },
  imports: { id: "imports", path: "/imports" },
  settings: { id: "settings", path: "/settings" },
  ask: { id: "ask", path: "/ask" },
  faq: { id: "faq", path: "/faq" },
  check: { id: "check", path: "/check" }
};
// Inter Tight for the new look's words, requested only while the new look
// is on. Home's big number is self-hosted (--nl-number-font, new-look.css).
const FONT_HREFS = [
  "https://fonts.googleapis.com/css2?family=Inter+Tight:wght@200;300;600;800;900&display=swap"
];
const CHAT_INTENT = Object.freeze({ mode: "chat", from: "", savedEntryId: "", splitGroupId: "" });

function ensureFont() {
  if (document.querySelector("link[data-new-look-font]")) return;
  for (const href of FONT_HREFS) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.newLookFont = "";
    document.head.appendChild(link);
  }
}

// This device's storage for the Ask threads store, with the same guard as
// deviceStorage() (a refused store means threads live in memory). Not
// imported from device-storage.js: that would split the small module out of
// the first screen's files (npm run check:bundle counts them).
function threadStorage() {
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

// Opening a thread needs Ask's conversation store: it comes with the Ask
// route's chunk, which the layer loads anyway.
const resumeThread = (id) => import("./ask-panel.jsx").then((module) => module.resumeAskThread(id)).catch(() => null);

// The page's Money insights (design.md "New look", "Page insights"): the
// page publishes them in the Money insights chunk
// (page-insights-registry.js) and announces each change on the window; the
// shell imports none of it (that would put a shared file in the first
// screen) and asks once for what is already there.
const PAGE_INSIGHTS_EVENT = "monies:page-insights";
const PAGE_INSIGHTS_REQUEST_EVENT = "monies:page-insights-request";

/** The page underneath's insights, and whether they changed since this device opened them. */
function usePageInsights() {
  const [entry, setEntry] = useState(/** @type {any} */ (null));
  useEffect(() => {
    const onInsights = (event) => setEntry(/** @type {CustomEvent} */ (event).detail ?? null);
    window.addEventListener(PAGE_INSIGHTS_EVENT, onInsights);
    window.dispatchEvent(new CustomEvent(PAGE_INSIGHTS_REQUEST_EVENT));
    return () => window.removeEventListener(PAGE_INSIGHTS_EVENT, onInsights);
  }, []);
  // Read on every render of the shell (a small device read), so closing the
  // layer after opening the insights takes the dot away.
  const isNew = Boolean(entry?.isNew?.());
  return { entry, isNew };
}

// The ask field's thread count (threads not archived) and the put-away
// chip: this page's current thread when it was tucked away.
function useAskThreadsHere(pageKey) {
  const threads = askThreadsOnDevice(threadStorage());
  const version = useSyncExternalStore(threads.subscribe, threads.getVersion, threads.getVersion);
  return useMemo(() => {
    const count = threads.listThreads().reduce((total, group) => total + group.threads.length, 0);
    const here = threads.currentThreadFor(pageKey);
    return { count, parked: here?.parked ? here : null };
    // The version is the store's change signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, version, pageKey]);
}

// A touch that starts on something that scrolls sideways, a field, a sheet
// or a part that takes its own slide is not a page swipe.
function swipeBlocked(target) {
  if (!(target instanceof Element)) return true;
  // Ask's layer is a dialog too, but a swipe on it tucks the thread away.
  if (target.closest("[data-no-page-swipe], input, textarea, select, [contenteditable='true'], [role='dialog']:not(.nl-ask-layer), [role='slider']")) return true;
  if (document.querySelector("[role='dialog'][data-state='open'], [aria-modal='true']:not(.nl-ask-layer)")) return true;
  for (let node = target; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if ((style.overflowX === "auto" || style.overflowX === "scroll") && node.scrollWidth > node.clientWidth + 1) return true;
  }
  return false;
}

// The trip on now, else the latest one: the word bar's "trips".
function pickTrip(tripEvents, today) {
  const trips = (tripEvents ?? []).filter((trip) => trip && !trip.putAway && trip.id);
  const onNow = trips.find((trip) => trip.startDate && trip.startDate <= today && (!trip.endDate || trip.endDate >= today));
  if (onNow) return onNow;
  return [...trips].sort((left, right) => String(right.startDate ?? "").localeCompare(String(left.startDate ?? "")))[0] ?? null;
}

// The household's today, turning over at midnight and checked again when
// the app comes back to the front (a phone left open overnight).
function useAppToday() {
  const [today, setToday] = useState(todayInAppTimeZone);
  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      window.clearTimeout(timer);
      setToday(todayInAppTimeZone());
      timer = window.setTimeout(refresh, msUntilNextAppDay(new Date(), APP_TIME_ZONE));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    timer = window.setTimeout(refresh, msUntilNextAppDay(new Date(), APP_TIME_ZONE));
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return today;
}

// The ask field's left icon (✦).
function AskSpark() {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" /></svg>;
}

/**
 * The new look's shell (design.md "New look", "Shell"): the people row and
 * the month at the top, the ask field and the word bar at the bottom, page
 * swipes, and Ask as a layer that rises over the page. The page itself is
 * the existing route; App hides the old chrome while this is on.
 */
export function NewLookShell({
  tabId,
  people,
  selectedViewId,
  allowHousehold,
  onViewChange,
  scope,
  titleMonth,
  onOpenMonth,
  renderMonthPicker,
  buildTabTarget,
  getNavIntentProps,
  renderAsk,
  onEntryMutation,
  onSplitMutation,
  moneyHidden = false
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const today = useAppToday();
  // The trips word waits for the trips list once, however often it is tapped.
  const [tripsLoading, setTripsLoading] = useState(false);
  const tripsPendingRef = useRef(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const location = useLocation();
  const [askOpen, setAskOpen] = useState(false);
  // What the layer shows: the conversation, or the thread lists.
  const [askView, setAskView] = useState("chat");
  // A new visit remounts the conversation, so a resumed thread is read afresh.
  const [askVisit, setAskVisit] = useState(1);
  const pageKey = askThreadPageKey(askThreadPageFrom({
    pathname: location.pathname,
    search: location.search,
    month: titleMonth ?? "",
    viewId: selectedViewId
  }));
  const threads = useAskThreadsHere(pageKey);
  const insights = usePageInsights();
  // Phone, rail (761 px and up) or desk (1100 px and up: the right column).
  const layout = useDeskLayout();
  const onDesk = layout === "desk";
  const askOpenRef = useRef(false);
  askOpenRef.current = askOpen;
  const askViewRef = useRef(askView);
  askViewRef.current = askView;
  const pageKeyRef = useRef(pageKey);
  pageKeyRef.current = pageKey;

  // html[data-new-look] itself is the switch's (new-look-switch.js): set at
  // boot, before this shell or any page draws.
  useEffect(() => {
    ensureFont();
    return () => {
      delete document.documentElement.dataset.newLookAsk;
    };
  }, []);
  useEffect(() => {
    if (askOpen) document.documentElement.dataset.newLookAsk = "";
    else delete document.documentElement.dataset.newLookAsk;
  }, [askOpen]);
  // On the desk the layer is the right column: its note steps aside.
  useEffect(() => (askOpen && onDesk ? holdPageFlag(PAGE_FLAG.deskColumn) : undefined), [askOpen, onDesk]);
  const goToPage = useCallback((page) => {
    if (page === "trips") {
      // The trips list the Entries picker reads, through its one owner
      // (loadTripEvents): kept data answers at once, a request in flight is
      // joined, and taps while it loads add nothing.
      if (tripsPendingRef.current) return;
      tripsPendingRef.current = true;
      setTripsLoading(true);
      void loadTripEvents(queryClient).then((answer) => {
        const trip = pickTrip(answer?.tripEvents, todayInAppTimeZone());
        navigate(trip ? buildTabTarget({ id: "trip", path: `/trips/${encodeURIComponent(trip.id)}` }) : buildTabTarget(PAGE_TARGETS.entries));
      }).catch(() => navigate(buildTabTarget(PAGE_TARGETS.entries))).finally(() => {
        tripsPendingRef.current = false;
        setTripsLoading(false);
      });
      return;
    }
    const target = PAGE_TARGETS[page];
    if (target) navigate(buildTabTarget(target));
  }, [buildTabTarget, navigate, queryClient]);

  useEffect(() => {
    setNewLookActions({ goToPage, onEntryMutation, onSplitMutation });
    return () => setNewLookActions({});
  }, [goToPage, onEntryMutation, onSplitMutation]);

  const title = titleMonth ? monthTitleWords(titleMonth, today) : pageTitleWord(tabId);
  const closeAsk = useCallback(() => setAskOpen(false), []);
  // The page underneath the layer, for a thread started in it to keep
  // (ask-thread-recorder.js). Set as the layer opens and again if the page
  // under it changes (a thread opened from the list goes to its page);
  // cleared when the layer closes, so the Ask page keeps its own place.
  const recordAskOrigin = useCallback(() => {
    setNewLookAskOrigin({
      pathname: location.pathname,
      search: location.search,
      tabId,
      month: titleMonth ?? "",
      viewId: selectedViewId,
      openedAt: new Date().toISOString()
    });
  }, [location.pathname, location.search, selectedViewId, tabId, titleMonth]);
  useEffect(() => {
    if (askOpen) recordAskOrigin();
    else setNewLookAskOrigin(null);
  }, [askOpen, recordAskOrigin]);
  useEffect(() => () => setNewLookAskOrigin(null), []);
  const openAsk = useCallback((view = "chat") => {
    recordAskOrigin();
    setAskView(view);
    setScopeOpen(false);
    setAskOpen(true);
  }, [recordAskOrigin]);
  // A thread from the list: it becomes the conversation, and the layer opens
  // over the page it started on (the Ask page shows it itself).
  const openThread = useCallback(async (thread) => {
    const target = await resumeThread(thread.id);
    if (!target) return;
    setAskVisit((visit) => visit + 1);
    setAskView("chat");
    setAskOpen(thread.page.route !== "ask");
    if (target !== `${window.location.pathname}${window.location.search}`) navigate(target);
  }, [navigate]);
  // A message typed in the page's insights: it becomes the chat (a normal
  // Ask turn, recorded as a thread of this page); nothing before that.
  const sendFromInsights = useCallback(async (text) => {
    const started = await import("./ask-panel.jsx")
      .then((module) => module.startAskFromInsights({ text, opener: copy.ask.insightsOpener }))
      .catch(() => false);
    if (!started) return;
    setAskVisit((visit) => visit + 1);
    setAskView("chat");
  }, []);
  const reopenParked = useCallback(async () => {
    if (!threads.parked || !(await resumeThread(threads.parked.id))) return;
    setAskVisit((visit) => visit + 1);
    openAsk();
  }, [openAsk, threads.parked]);
  // The layer is a modal dialog: focus goes into it, the page behind is
  // inert, and closing gives focus back to the ask field. The word bar stays
  // live below it (it is how the layer goes to another page).
  const layerRef = useRef(/** @type {HTMLElement | null} */ (null));
  const headerRef = useRef(/** @type {HTMLElement | null} */ (null));
  const askFieldRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (!askOpen) {
      if (wasOpenRef.current) askFieldRef.current?.focus({ preventScroll: true });
      wasOpenRef.current = false;
      return undefined;
    }
    wasOpenRef.current = true;
    // On the desk the layer is the right column beside the page, which
    // stays usable; elsewhere it covers the page, which is inert meanwhile.
    const page = onDesk ? null : headerRef.current?.closest("main") ?? null;
    page?.setAttribute("inert", "");
    const layer = layerRef.current;
    if (layer && !layer.contains(document.activeElement)) layer.focus({ preventScroll: true });
    return () => {
      page?.removeAttribute("inert");
    };
  }, [askOpen, onDesk]);
  // With the phone keyboard up the layer rests on it (--keyboard-inset,
  // new-look.css), so its way back stays in sight above and the message box
  // below. The helper comes with Ask's chunk, which the layer loads anyway.
  useEffect(() => {
    if (!askOpen) return undefined;
    let detach = () => {};
    let gone = false;
    import("./ask-panel.jsx").then(({ attachKeyboardInset }) => {
      if (gone) return;
      // The word bar steps aside while typing, as on the Ask page.
      let release = null;
      const onKeyboard = (up) => {
        release?.();
        release = up ? holdPageFlag(PAGE_FLAG.askKeyboard) : null;
      };
      const detachInset = attachKeyboardInset(layerRef.current, window, { scrollFocused: false, onKeyboard });
      detach = () => {
        detachInset();
        release?.();
      };
    }).catch(() => {});
    return () => {
      gone = true;
      detach();
    };
  }, [askOpen]);
  // Escape closes a sheet, menu or picker open inside Ask first (it handles
  // its own Escape), and only then the layer. Read before anyone else sees
  // the key, while that sheet is still on screen.
  useEffect(() => {
    if (!askOpen) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape" || overlayAboveAskLayer(document, layerRef.current)) return;
      setAskOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [askOpen]);

  // Sideways is where: the next or previous page. While Ask is open the
  // thread tucks into the field as a chip and the page moves on.
  const tabRef = useRef(tabId);
  tabRef.current = tabId;
  useEffect(() => {
    let start = null;
    const onStart = (event) => {
      const touch = event.touches[0];
      start = event.touches.length === 1 && touch && !swipeBlocked(event.target)
        ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp }
        : null;
    };
    const onEnd = (event) => {
      const touch = event.changedTouches[0];
      if (!start || !touch) return;
      const direction = readSwipe({ startX: start.x, startY: start.y, endX: touch.clientX, endY: touch.clientY, elapsedMs: event.timeStamp - start.at });
      start = null;
      // At either end of the bar there is no page further on: nothing moves.
      const next = direction ? stepPage(tabRef.current, direction) : null;
      if (!next) return;
      if (askOpenRef.current) {
        // The thread is put away on the page it was on and waits there as a
        // chip. A page's insights are no thread: nothing is put away.
        setAskOpen(false);
        if (askViewRef.current !== "insights") askThreadsOnDevice(threadStorage()).parkThread(pageKeyRef.current);
      }
      goToPage(next);
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchend", onEnd);
    };
  }, [goToPage]);

  const row = peopleRow({ people, selectedViewId, householdLabel: copy.householdWord, allowHousehold });
  const current = row.find((item) => item.current);
  const scopeChoices = scope ? SCOPE_CHOICES.filter((choice) => scope.keys.includes(choice.key)) : [];
  const canScope = Boolean(current && current.id !== "household" && scopeChoices.length > 1);
  const suffix = canScope ? scopeSuffix(scope.selectedKey) : "";
  const nameHold = useHold({ onHold: () => setScopeOpen(true), disabled: !canScope });
  // The rail has room for ask, check my books and help after the seven.
  const words = layout === "phone" ? wordBarWords(tabId) : railWords(tabId);
  // The bar keeps its order; it scrolls only to keep the current word in
  // view, as little as it can (wordBarScrollLeft).
  const wordsRef = useRef(/** @type {HTMLElement | null} */ (null));
  useEffect(() => {
    const bar = wordsRef.current;
    const currentWord = /** @type {HTMLElement | null} */ (bar?.querySelector(".nl-word.is-current") ?? null);
    if (!bar || !currentWord) return;
    const left = wordBarScrollLeft({
      scrollLeft: bar.scrollLeft,
      viewWidth: bar.clientWidth,
      itemLeft: currentWord.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft,
      itemWidth: currentWord.getBoundingClientRect().width
    });
    if (left !== bar.scrollLeft) bar.scrollLeft = left;
  }, [tabId, askOpen]);
  // The foot's height (the ask field and the word bar, without the home
  // bar's safe area) for every rule that keeps something clear of it
  // (--nl-foot-h, new-look.css "Foot and edges"): measured, so a larger
  // text size, the Ask page's foot without the field or a wrapped chip
  // never leave a page's last row under it.
  const footRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  // With the rail the foot is the rail (the page's whole height); what a
  // page ends above is the ask field's band at the page's foot.
  const pageFootRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const hasAskField = !(askOpen || tabId === "ask");
  useLayoutEffect(() => {
    const foot = layout === "phone" ? footRef.current : pageFootRef.current;
    if (!foot) return undefined;
    const root = document.documentElement;
    const publish = () => {
      const height = foot.getBoundingClientRect().height - (parseFloat(getComputedStyle(foot).paddingBottom) || 0);
      // Hidden (the Ask page's keyboard): the rules keep the last height.
      if (height > 0) root.style.setProperty("--nl-foot-h", `${Math.ceil(height)}px`);
    };
    publish();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(publish) : null;
    observer?.observe(foot);
    return () => observer?.disconnect();
  }, [layout, hasAskField]);
  useLayoutEffect(() => () => {
    document.documentElement.style.removeProperty("--nl-foot-h");
  }, []);
  // A pull down on the layer's top (its grabber and back row) closes it.
  const pullRef = useRef(/** @type {{ x: number, y: number } | null} */ (null));
  const onPullStart = useCallback((event) => {
    const touch = event.touches[0];
    pullRef.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, []);
  const onPullEnd = useCallback((event) => {
    const start = pullRef.current;
    const touch = event.changedTouches[0];
    pullRef.current = null;
    if (start && touch && isPullDown({ startX: start.x, startY: start.y, endX: touch.clientX, endY: touch.clientY })) setAskOpen(false);
  }, []);
  // The layer's way back names the page under it, as the word bar does.
  const backWord = pageTitleWord(tabId) || copy.ask.thePage;
  const monthPicker = !onOpenMonth && renderMonthPicker ? renderMonthPicker(title) : null;
  const chipLabel = threads.parked ? askThreadChipLabel(threads.parked, { moneyHidden }) : "";

  // The ask field: in the foot above the word bar on a phone; with the
  // rail, at the page's foot in a band of its own (.nl-page-foot). The Ask
  // page's own message box stands in for it, and the open layer hides it.
  const askField = askOpen || tabId === "ask" ? null : (
    <div className="nl-ask-field">
      {insights.entry ? (
        <button
          type="button"
          className="nl-ask-insights"
          aria-label={insights.isNew ? `${copy.ask.insights}. ${copy.ask.insightsNew}` : copy.ask.insights}
          data-new={insights.isNew ? "" : undefined}
          onClick={() => openAsk("insights")}
        >
          <AskSpark />
          {insights.isNew ? <span className="nl-ask-dot" aria-hidden="true" /> : null}
        </button>
      ) : null}
      <button ref={askFieldRef} type="button" className={`nl-ask-open${insights.entry ? " has-insights" : ""}`} aria-label={copy.ask.open} onClick={() => openAsk()}>
        {insights.entry ? null : <AskSpark />}
        <span className="nl-ask-placeholder">{copy.ask.placeholder}</span>
      </button>
      {chipLabel ? (
        <button type="button" className="nl-ask-chip" aria-label={copy.ask.reopen(chipLabel.replace(/^↩ /, ""))} onClick={reopenParked}>{chipLabel}</button>
      ) : null}
      <button type="button" className="nl-ask-threads" aria-label={copy.ask.threads(threads.count)} onClick={() => openAsk("threads")}>
        {threads.count ? <span>{threads.count}</span> : null}
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
      </button>
    </div>
  );

  return (
    <>
      <header ref={headerRef} className="nl-top" data-no-page-swipe="">
        <div className="nl-people" role="group" aria-label={copy.peopleLabel}>
          {row.map((item) => (item.current ? (
            <button
              key={item.id}
              type="button"
              className="nl-person is-current"
              aria-pressed="true"
              aria-expanded={canScope ? scopeOpen : undefined}
              aria-label={canScope ? `${item.word}${suffix ? ` ${suffix}` : ""}. ${copy.scopeLabel(item.word)}` : undefined}
              data-person={item.id}
              onClick={() => canScope && setScopeOpen((open) => !open)}
              {...nameHold}
            >
              {item.word}
              {suffix ? <span className="nl-person-scope"> {suffix}</span> : null}
            </button>
          ) : (
            <button
              key={item.id}
              type="button"
              className="nl-person"
              aria-pressed="false"
              data-person={item.id}
              onClick={() => {
                setScopeOpen(false);
                onViewChange(item.id);
              }}
            >
              {item.word}
            </button>
          )))}
        </div>
        {canScope && scopeOpen ? (
          <div className="nl-scopes" role="group" aria-label={copy.scopeLabel(current.word)}>
            {scopeChoices.map((choice) => (
              <button
                key={choice.key}
                type="button"
                className="nl-scope"
                aria-pressed={choice.key === scope.selectedKey}
                data-scope={choice.key}
                onClick={() => {
                  setScopeOpen(false);
                  scope.onChange(choice.key);
                }}
              >
                {choice.word}
              </button>
            ))}
          </div>
        ) : null}
        <div className="nl-title">
          {onOpenMonth ? (
            <button type="button" className="nl-title-button" aria-haspopup="dialog" aria-label={`${title}. ${copy.pickMonth}`} onClick={onOpenMonth}>{title}</button>
          ) : monthPicker ? (
            <span className="nl-title-picker">{monthPicker}</span>
          ) : (
            <span className="nl-title-text">{title}</span>
          )}
        </div>
      </header>
      {askOpen ? createPortal(
        <section ref={layerRef} className="nl-ask-layer" role="dialog" aria-modal={onDesk ? undefined : "true"} aria-label={copy.ask.layerLabel} tabIndex={-1} data-desk-column={onDesk ? "" : undefined}>
          <div className="nl-ask-grab" aria-hidden="true" onTouchStart={onPullStart} onTouchEnd={onPullEnd} />
          <button type="button" className="nl-where" aria-label={copy.ask.backTo(backWord)} onClick={closeAsk} onTouchStart={onPullStart} onTouchEnd={onPullEnd}>
            <span className="nl-where-back" aria-hidden="true">‹</span>
            <span className="nl-where-words">{copy.ask.backToWords(backWord)}</span>
            {title && title !== backWord ? <span className="nl-where-title">{title}</span> : null}
          </button>
          <div className="nl-ask-body">
            {askView === "insights" ? (insights.entry ? (
              <Suspense fallback={null}>
                <insights.entry.Thread
                  entry={insights.entry}
                  onSend={sendFromInsights}
                  onLeave={closeAsk}
                  labels={{ messages: copy.ask.insightsLabel, placeholder: copy.ask.placeholder, send: copy.ask.send }}
                />
              </Suspense>
            ) : null) : askView === "chat" ? renderAsk(askVisit, CHAT_INTENT) : (
              <div className="nl-threads">
                {askView === "archived" ? (
                  <button type="button" className="nl-threads-link" onClick={() => setAskView("threads")}>‹ {copy.ask.yourThreads}</button>
                ) : null}
                <Suspense fallback={null}>
                  {askView === "archived" ? <AskArchivedThreads onOpen={openThread} /> : <AskThreadsList onOpen={openThread} />}
                </Suspense>
                {askView === "threads" ? (
                  <button type="button" className="nl-threads-link" onClick={() => setAskView("archived")}>{copy.ask.archived}</button>
                ) : null}
              </div>
            )}
          </div>
          <button type="button" className="nl-flip" aria-label={copy.ask.close} onClick={closeAsk}>
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 11l8-7 8 7v9H4z" /></svg>
          </button>
        </section>,
        document.body
      ) : null}
      {/* The Ask page is Ask: its own message box stands in for the ask
          field, above the word bar, which stays the way to every page. */}
      {createPortal(
        <div ref={footRef} className="nl-foot" data-ask-page={tabId === "ask" ? "" : undefined} data-layout={layout}>
          {layout === "phone" ? null : <p className="nl-rail-brand">{copy.desk.brand}</p>}
          {layout === "phone" ? askField : null}
          <nav ref={wordsRef} className="nl-words" aria-label={copy.pagesLabel} data-no-page-swipe="">
            {words.map((item) => (item.page === "trips" ? (
              <button key={item.page} type="button" className={`nl-word${item.current ? " is-current" : ""}`} aria-current={item.current ? "page" : undefined} aria-busy={tripsLoading || undefined} data-word={item.page} onClick={() => goToPage("trips")}>{item.word}</button>
            ) : (
              <Link
                key={item.page}
                className={`nl-word${item.current ? " is-current" : ""}`}
                aria-current={item.current ? "page" : undefined}
                data-word={item.page}
                to={buildTabTarget(PAGE_TARGETS[item.page] ?? PAGE_TARGETS.settings)}
                onClick={() => setAskOpen(false)}
                {...(PAGE_TARGETS[item.page] ? getNavIntentProps(PAGE_TARGETS[item.page].id) : {})}
              >
                {item.word}
                {/* The rail's count beside a word: Ask's threads. */}
                {layout !== "phone" && item.page === "ask" && threads.count ? <span className="nl-word-count" aria-hidden="true">{threads.count}</span> : null}
              </Link>
            )))}
          </nav>
        </div>,
        document.body
      )}
      {layout !== "phone" && askField ? createPortal(
        <div ref={pageFootRef} className="nl-page-foot" data-no-page-swipe="">{askField}</div>,
        document.body
      ) : null}
      {onDesk ? createPortal(
        <aside className="nl-side" aria-label={copy.desk.sideLabel} data-no-page-swipe="">
          <div className="nl-side-slot" ref={setDeskSideSlot} />
          <div className="nl-side-note">
            <p className="nl-side-empty">{copy.desk.sideEmpty}</p>
            <p className="nl-side-hint">{copy.desk.sideNote}</p>
          </div>
        </aside>,
        document.body
      ) : null}
      {/* Opaque bands, no controls (new-look.css "Foot and edges"): the page
          scrolls under the status bar's band, and under the shelf a page's
          own floating actions sit on above the foot. */}
      {createPortal(<div className="nl-band nl-status-band" aria-hidden="true" />, document.body)}
      {createPortal(<div className="nl-band nl-shelf" aria-hidden="true" />, document.body)}
    </>
  );
}
