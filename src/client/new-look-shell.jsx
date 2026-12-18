import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";

import { askConversationPresence } from "./ask-conversation-presence";
import { todayInAppTimeZone } from "./app-dates";
import { newLookCopy } from "./copy/new-look-copy";
import { setNewLookActions, setNewLookAskOrigin } from "./new-look-bridge";
import { useHold } from "./new-look-hold";
import {
  ASK_THREADS_STORAGE_KEY,
  SCOPE_CHOICES,
  pageOfTab,
  peopleRow,
  monthTitleWords,
  readAskThreads,
  readSwipe,
  scopeSuffix,
  stepPage,
  wordBarWords
} from "./new-look-model";
import "./new-look.css";

const copy = newLookCopy;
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
// Inter Tight for the new look's words, and Open Sans's width and weight
// axes for Home's big number (--nl-number-font in new-look.css). Requested
// from the same place the app's Open Sans comes from (public/styles.css),
// and only while the new look is on.
const FONT_HREFS = [
  "https://fonts.googleapis.com/css2?family=Inter+Tight:wght@200;300;600;800;900&display=swap",
  "https://fonts.googleapis.com/css2?family=Open+Sans:wdth,wght@75..100,300..800&display=swap"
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

function readThreads() {
  try {
    return readAskThreads(window.sessionStorage.getItem(ASK_THREADS_STORAGE_KEY));
  } catch {
    return { count: 0, chatFirstWords: "" };
  }
}

// A touch that starts on something that scrolls sideways, a field, a sheet
// or a part that takes its own slide is not a page swipe.
function swipeBlocked(target) {
  if (!(target instanceof Element)) return true;
  if (target.closest("[data-no-page-swipe], input, textarea, select, [contenteditable='true'], [role='dialog'], [role='slider']")) return true;
  if (document.querySelector("[role='dialog'][data-state='open'], [aria-modal='true']")) return true;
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
  onSplitMutation
}) {
  const navigate = useNavigate();
  const [scopeOpen, setScopeOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [chip, setChip] = useState("");
  const presence = useSyncExternalStore(askConversationPresence.subscribe, askConversationPresence.getSnapshot, askConversationPresence.getSnapshot);
  const [threads, setThreads] = useState(readThreads);
  const askOpenRef = useRef(false);
  askOpenRef.current = askOpen;

  useEffect(() => {
    ensureFont();
    document.documentElement.dataset.newLook = "";
    return () => {
      delete document.documentElement.dataset.newLook;
      delete document.documentElement.dataset.newLookAsk;
    };
  }, []);
  useEffect(() => {
    if (askOpen) document.documentElement.dataset.newLookAsk = "";
    else delete document.documentElement.dataset.newLookAsk;
  }, [askOpen]);
  // The count follows the conversation (its dot), read without loading Ask.
  useEffect(() => {
    setThreads(readThreads());
  }, [presence, askOpen]);

  const goToPage = useCallback((page) => {
    if (page === "trips") {
      // The trips list the Entries picker reads (GET /api/trip-events).
      void fetch("/api/trip-events", { cache: "no-store" }).then((response) => response.json()).then((answer) => {
        const trip = pickTrip(answer?.tripEvents, todayInAppTimeZone());
        navigate(trip ? buildTabTarget({ id: "trip", path: `/trips/${encodeURIComponent(trip.id)}` }) : buildTabTarget(PAGE_TARGETS.entries));
      }).catch(() => navigate(buildTabTarget(PAGE_TARGETS.entries)));
      return;
    }
    const target = PAGE_TARGETS[page];
    if (target) navigate(buildTabTarget(target));
  }, [buildTabTarget, navigate]);

  useEffect(() => {
    setNewLookActions({ goToPage, onEntryMutation, onSplitMutation });
    return () => setNewLookActions({});
  }, [goToPage, onEntryMutation, onSplitMutation]);

  const [today] = useState(todayInAppTimeZone);
  const currentPage = pageOfTab(tabId) ?? tabId;
  const title = titleMonth ? monthTitleWords(titleMonth, today) : (wordBarWords(tabId)[0]?.word ?? "");
  const closeAsk = useCallback(() => setAskOpen(false), []);
  const openAsk = useCallback(() => {
    // The page this thread was opened over, for the threads list to keep.
    setNewLookAskOrigin({
      pathname: window.location.pathname,
      search: window.location.search,
      tabId,
      month: titleMonth ?? "",
      viewId: selectedViewId,
      openedAt: new Date().toISOString()
    });
    setChip("");
    setScopeOpen(false);
    setAskOpen(true);
  }, [selectedViewId, tabId, titleMonth]);
  useEffect(() => {
    if (!askOpen) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") setAskOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
      if (!direction) return;
      if (askOpenRef.current) {
        setAskOpen(false);
        setChip(readThreads().chatFirstWords);
      }
      goToPage(stepPage(tabRef.current, direction));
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
  const words = wordBarWords(tabId);
  const monthPicker = !onOpenMonth && renderMonthPicker ? renderMonthPicker(title) : null;

  return (
    <>
      <header className="nl-top" data-no-page-swipe="">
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
        <section className="nl-ask-layer" aria-label={copy.ask.layerLabel}>
          <button type="button" className="nl-where" onClick={closeAsk}>
            <strong>{currentPage} · {title}</strong>
            <span>{copy.ask.whereYouWere}</span>
          </button>
          <div className="nl-ask-body">{renderAsk(1, CHAT_INTENT)}</div>
          <button type="button" className="nl-flip" aria-label={copy.ask.back} onClick={closeAsk}>
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 11l8-7 8 7v9H4z" /></svg>
          </button>
        </section>,
        document.body
      ) : null}
      {/* The Ask page is Ask: its own message box sits where the foot would. */}
      {tabId === "ask" ? null : createPortal(
        <div className="nl-foot">
          {askOpen ? null : (
            <div className="nl-ask-field">
              <button type="button" className="nl-ask-open" aria-label={copy.ask.open} onClick={openAsk}>
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" /></svg>
                <span className="nl-ask-placeholder">{copy.ask.placeholder}</span>
              </button>
              {chip ? (
                <button type="button" className="nl-ask-chip" aria-label={copy.ask.reopen(chip)} onClick={openAsk}>↩ {chip}</button>
              ) : null}
              <button type="button" className="nl-ask-threads" aria-label={copy.ask.threads(threads.count)} onClick={openAsk}>
                {threads.count ? <span>{threads.count}</span> : null}
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
              </button>
            </div>
          )}
          <nav className="nl-words" aria-label={copy.pagesLabel} data-no-page-swipe="">
            {words.map((item) => (item.page === "trips" ? (
              <button key={item.page} type="button" className={`nl-word${item.current ? " is-current" : ""}`} aria-current={item.current ? "page" : undefined} data-word={item.page} onClick={() => goToPage("trips")}>{item.word}</button>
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
              </Link>
            )))}
          </nav>
        </div>,
        document.body
      )}
    </>
  );
}
