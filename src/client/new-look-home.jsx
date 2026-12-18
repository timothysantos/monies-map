import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { todayInAppTimeZone } from "./app-dates";
import { newLookCopy } from "./copy/new-look-copy";
import { newLookActions } from "./new-look-bridge";
import { DECK_LATER_STORAGE_KEY, buildDeck, cardWhoseLine, putAway, readLater } from "./new-look-deck-model";
import { deckQueryKey, loadDeckSources, runCardYes } from "./new-look-deck-data";
import { useHold } from "./new-look-hold";
import { buildMonthGauge } from "./new-look-month-model";
import { NewLookStrip } from "./new-look-strip";

const copy = newLookCopy;
// The money tones' text classes (money-tone-class.js, "text" strength),
// written here: importing that module would split it out of the Summary
// chunk into a first-screen file of its own (scripts/check-initial-bundle.mjs).
const toneClass = (tone) => `money-${tone}`;
// "All clear" shows this long where the card was, then the strip comes back.
const ALL_CLEAR_MS = 2500;

const wholeDollars = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 0, maximumFractionDigits: 0 });
const withCents = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });

// Read and written in try/catch inside the page (never at import), so a
// blocked or full store only means Later is not remembered. Not through
// deviceStorage(): a first-screen module shared with this chunk would be
// split into a first-screen file of its own (check:bundle).
function readStoredLater(today) {
  try {
    return readLater(window.localStorage.getItem(DECK_LATER_STORAGE_KEY), today);
  } catch {
    return {};
  }
}

function writeStoredLater(later) {
  try {
    window.localStorage.setItem(DECK_LATER_STORAGE_KEY, JSON.stringify(later));
  } catch {
    // Not remembered: Later lasts for this visit.
  }
}

/**
 * The deck's sources for the month, through the required-read lease
 * (query-leases.js), read for the household once the page is usable.
 */
function useDeckSources({ month, enabled, fetchRequiredQuery }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => deckQueryKey(month), [month]);
  const hash = hashKey(queryKey);
  const subscribe = useCallback((listener) => queryClient.getQueryCache().subscribe((event) => {
    if (event?.query?.queryHash === hash) listener();
  }), [hash, queryClient]);
  const read = useCallback(() => queryClient.getQueryData(queryKey) ?? null, [queryClient, queryKey]);
  const sources = useSyncExternalStore(subscribe, read, read);
  const [failed, setFailed] = useState(false);

  const load = useCallback((bypassCache = false) => {
    if (!fetchRequiredQuery || !month) return Promise.resolve();
    const controller = new AbortController();
    return fetchRequiredQuery({
      queryKey,
      bypassCache,
      signal: controller.signal,
      abortMessage: "Cards request aborted.",
      fetcher: ({ signal }) => loadDeckSources({ month, signal })
    }).then(() => setFailed(false)).catch((error) => {
      if (error?.name !== "AbortError") setFailed(true);
    });
  }, [fetchRequiredQuery, month, queryKey]);

  useEffect(() => {
    if (enabled && !sources && !failed) void load(false);
  }, [enabled, failed, load, sources]);

  return { sources, refresh: () => load(true) };
}

/**
 * The new look's Home (design.md "New look", "Home"): the month on top (the
 * filling number, the amount a day and the days left, the money against the
 * month), then one decision card at a time with the orb at the thumb, a short
 * "all clear" once they are done, and the strip when nothing waits.
 * Figures are Summary's own (summary-lead-model.js), handed in.
 */
export function NewLookHome({ month, plannedMinor, spentMinor, categoryShare, categories, enabled, fetchRequiredQuery, areTotalsVisible }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [today] = useState(todayInAppTimeZone);
  const gauge = useMemo(() => buildMonthGauge({ plannedMinor, spentMinor, month, today }), [month, plannedMinor, spentMinor, today]);
  const { sources, refresh } = useDeckSources({ month, enabled, fetchRequiredQuery });
  const [later, setLater] = useState(() => readStoredLater(today));
  // Cards decided on this screen leave at once; the next read agrees.
  const [settled, setSettled] = useState(() => new Set());
  const [decided, setDecided] = useState(0);
  const [done, setDone] = useState(/** @type {null | { text: string, tone?: string, undo?: () => Promise<void> }} */ (null));
  const [clearing, setClearing] = useState(false);
  const [verbsOpen, setVerbsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const cards = useMemo(
    () => (sources ? buildDeck({ .../** @type {any} */ (sources), later, today }).filter((card) => !settled.has(card.key)) : []),
    [later, settled, sources, today]
  );
  const card = cards[0] ?? null;
  const hadCards = useRef(false);
  useEffect(() => {
    if (cards.length) {
      hadCards.current = true;
      return undefined;
    }
    if (!hadCards.current) return undefined;
    hadCards.current = false;
    setClearing(true);
    const timer = window.setTimeout(() => setClearing(false), ALL_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [cards.length]);

  const amount = (minor, { cents = false } = {}) => {
    if (!areTotalsVisible) return "••••";
    return cents ? withCents.format(minor / 100) : wholeDollars.format(minor / 100);
  };
  const actions = newLookActions();
  const afterSave = (yes) => {
    const payload = { month: yes.month || month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true };
    if (yes.kind === "split") actions.onSplitMutation?.(payload);
    else actions.onEntryMutation?.(payload);
    void refresh();
  };

  async function sayYes(target) {
    if (!target || busy) return;
    const { yes } = target;
    if (yes.kind === "open") {
      navigate({ pathname: yes.pathname, search: location.search });
      return;
    }
    setBusy(true);
    setSettled((current) => new Set(current).add(target.key));
    try {
      const undo = await runCardYes(yes);
      setDecided((count) => count + 1);
      const text = yes.kind === "category" ? copy.done.category(yes.categoryName) : yes.kind === "split" ? copy.done.split : copy.done.link;
      setDone({
        text,
        undo: undo ? async () => {
          try {
            await undo.run();
            setSettled((current) => {
              const next = new Set(current);
              next.delete(target.key);
              return next;
            });
            setDecided((count) => Math.max(0, count - 1));
            setDone({ text: copy.done.undone });
            afterSave(yes);
          } catch {
            setDone({ text: copy.done.undoFailed, tone: "short" });
          }
        } : undefined
      });
      afterSave(yes);
    } catch {
      setSettled((current) => {
        const next = new Set(current);
        next.delete(target.key);
        return next;
      });
      setDone({ text: copy.done.failed, tone: "short" });
    } finally {
      setBusy(false);
    }
  }

  function chooseOther(target) {
    if (!target) return;
    const other = target.other;
    if (other.kind === "entry") {
      // The entry's own editor, as entry-deep-link.js builds the link.
      const params = new URLSearchParams({ view: "household", month: other.month, editing_entry: other.entryId });
      navigate({ pathname: "/entries", search: `?${params.toString()}` });
      return;
    }
    navigate({ pathname: other.pathname, search: location.search });
  }

  function putCardAway(target) {
    if (!target) return;
    const next = putAway(later, target.key, today);
    writeStoredLater(next);
    setLater(next);
  }

  const openVerb = (verb) => {
    setVerbsOpen(false);
    if (verb === "iPaid") actions.openIPaid?.();
    else if (verb === "split") actions.openSplit?.();
    else if (verb === "find") actions.goToPage?.("entries");
    else if (verb === "settle") actions.goToPage?.("splits");
    else if (verb === "howAmIDoing") actions.goToPage?.("month");
  };
  const orbTap = () => {
    if (verbsOpen) {
      setVerbsOpen(false);
      return;
    }
    if (card) void sayYes(card);
    else actions.openIPaid?.();
  };
  const orbHold = useHold({ onHold: () => setVerbsOpen(true) });
  useEffect(() => {
    if (!verbsOpen) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") setVerbsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [verbsOpen]);

  const state = card ? "cards" : clearing ? "clear" : "idle";
  const pickCategory = (categoryName) => {
    const params = new URLSearchParams(location.search);
    for (const key of ["entry_category", "entry_wallet", "entry_person", "entry_type", "entry_invest_moves", "summary_start", "summary_end", "summary_focus"]) params.delete(key);
    params.set("month", month);
    params.append("entry_category", categoryName);
    navigate({ pathname: "/entries", search: `?${params.toString()}` });
  };

  return (
    <section className="nl-home" data-home-state={state} aria-label={copy.home.railsLabel}>
      <MonthBlock gauge={gauge} amount={amount} moneyShown={areTotalsVisible} />
      {state === "cards" ? (
        <article className="nl-card" aria-label={copy.card.label} data-card-kind={card.kind}>
          <p className="nl-card-tag">
            {copy.card.position(decided + 1, decided + cards.length)} · {cardWhoseLine(card)}
          </p>
          <h2 className="nl-card-title">{card.title}</h2>
          <p className="nl-card-big">{card.kind === "files" ? copy.card.files(card.count) : amount(card.amountMinor, { cents: true })}</p>
          {card.detail ? <p className="nl-card-sub">{card.detail}</p> : null}
          <p className="nl-card-yes">
            {copy.card.yesMeans} <strong>{card.yesWords}</strong>
          </p>
        </article>
      ) : state === "clear" ? (
        <div className="nl-clear" role="status">
          <p className="nl-clear-big money-in">{copy.home.allClear}</p>
          <p className="nl-clear-sub">{copy.home.allClearSub}</p>
        </div>
      ) : (
        <NewLookStrip share={categoryShare} categories={categories} onPick={pickCategory} areTotalsVisible={areTotalsVisible} />
      )}
      {done ? (
        <p className={`nl-done${done.tone ? ` ${toneClass(done.tone)}` : ""}`} role="status">
          <span>{done.text}</span>
          {done.undo ? <button type="button" className="nl-link" onClick={() => { const undo = done.undo; setDone(null); void undo(); }}>{copy.done.undo}</button> : null}
        </p>
      ) : null}
      <div className="nl-orb-area" data-no-page-swipe="">
        {verbsOpen ? (
          <div className="nl-verbs" role="group" aria-label={copy.orb.verbsLabel}>
            {Object.entries(copy.orb.verbs).map(([verb, word]) => (
              <button key={verb} type="button" className="nl-verb" data-verb={verb} onClick={() => openVerb(verb)}>{word}</button>
            ))}
          </div>
        ) : (
          <p className="nl-orb-hint" aria-hidden="true">{copy.orb.hint(card ? copy.orb.yes : copy.orb.iPaid)}</p>
        )}
        {card ? (
          <button type="button" className="nl-orb-side is-other" onClick={() => chooseOther(card)}>{copy.orb.other}</button>
        ) : null}
        <button
          type="button"
          className="nl-orb"
          data-orb={card ? "yes" : "i-paid"}
          disabled={busy}
          aria-expanded={verbsOpen}
          onClick={orbTap}
          {...orbHold}
        >
          {card ? copy.orb.yes : copy.orb.iPaid}
        </button>
        {card ? (
          <button type="button" className="nl-orb-side is-later" onClick={() => putCardAway(card)}>{copy.orb.later}</button>
        ) : null}
        {/* The hold's plain way in, for a keyboard or a screen reader. */}
        <button type="button" className="nl-sr-only" aria-expanded={verbsOpen} onClick={() => setVerbsOpen((open) => !open)}>{copy.orb.more}</button>
      </div>
    </section>
  );
}

function MonthBlock({ gauge, amount, moneyShown }) {
  const homeCopy = copy.home;
  const over = gauge.isOver;
  const big = gauge.hasPlan
    ? amount(Math.abs(over ? Math.ceil(-gauge.leftMinor / 100) * 100 : Math.floor(gauge.leftMinor / 100) * 100))
    : amount(gauge.spentMinor);
  const sub = gauge.hasPlan && gauge.perDayMinor !== null
    ? homeCopy.perDay(amount(gauge.perDayMinor), gauge.daysLeft)
    : gauge.daysLeft > 0 ? homeCopy.daysLeft(gauge.daysLeft) : "";
  const tone = !moneyShown ? "hidden" : over ? "over" : gauge.hasPlan ? "left" : "plain";
  const sentence = gauge.pace?.verdict === "ahead"
    ? homeCopy.ahead(gauge.pace.points)
    : gauge.pace?.verdict === "behind"
      ? homeCopy.behind(gauge.pace.points)
      : gauge.pace ? homeCopy.inStep : null;
  const monthPercent = Math.round(gauge.monthShare * 100);
  const moneyPercent = gauge.spentShare === null ? null : Math.round(gauge.spentShare * 100);
  return (
    <div className="nl-month">
      <span className="nl-fill-top">{gauge.hasPlan ? (over ? homeCopy.overPlan : homeCopy.leftToSpend) : homeCopy.spentNoPlan}</span>
      <span
        className="nl-fillnum"
        data-tone={tone}
        style={/** @type {import("react").CSSProperties} */ ({ "--nl-level": `${Math.round((moneyShown && !over ? gauge.level : over && moneyShown ? 1 : 0) * 100)}%` })}
      >
        {big}
      </span>
      {sub ? <span className="nl-fill-sub">{sub}</span> : null}
      <div className="nl-rails" role="group" aria-label={homeCopy.railsLabel}>
        <div className="nl-rail is-month">
          <div className="nl-rail-head"><span>{homeCopy.monthRail}</span><span>{homeCopy.monthRailRight(gauge.day, gauge.days)}</span></div>
          <div className="nl-rail-track"><span className="nl-rail-fill" style={{ width: `${monthPercent}%` }} /><span className="nl-rail-tick" style={{ left: `${monthPercent}%` }} /></div>
        </div>
        {moneyShown && moneyPercent !== null ? (
          <div className="nl-rail is-money" data-over={moneyPercent > 100 || undefined}>
            <div className="nl-rail-head"><span>{homeCopy.moneyRail}</span><span>{homeCopy.moneyRailRight(amount(gauge.spentMinor))}</span></div>
            <div className="nl-rail-track"><span className="nl-rail-fill" style={{ width: `${Math.min(100, moneyPercent)}%` }} /><span className="nl-rail-tick" style={{ left: `${monthPercent}%` }} /></div>
          </div>
        ) : null}
        {moneyShown && sentence ? (
          <p className="nl-rails-sentence">
            {sentence.map(([text, toneName], index) => (
              <span key={index} className={toneName ? `${toneClass(toneName === "rose" ? "short" : "in")} nl-strong` : undefined}>{text}</span>
            ))}
          </p>
        ) : null}
      </div>
    </div>
  );
}
