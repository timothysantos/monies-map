import { ChevronDown, ChevronUp } from "lucide-react";
import { lazy, useEffect, useId, useMemo, useRef, useState } from "react";

import { composeCheckIn, pickQuote, recordVisit } from "../domain/money-signals/checkin";
import { SIGNAL_KIND_LABELS } from "../domain/money-signals/types";
import { checkInMemoryKey, readVisitMemory, useCheckInClock, writeVisitMemory } from "./checkin-visit-memory";
import { bindInsightLine } from "./insight-ask-event";
import { useMoneyPrivacy } from "./money-privacy";
import { useNewLook } from "./new-look-switch";
import { hasNewInsights, markInsightsSeen, pageInsights, pageInsightsEntry, readSeenInsights } from "./page-insights-registry";
import { useIsMobileLayout } from "./use-viewport";
// The check-in's own styles ship with the route that shows it, not with
// the first-screen stylesheet.
import "./money-checkin.css";
import { cardSubtitle, cardTitle } from "./summary-card-head";

// Money insights (the money check-in in code): one computed signal worth
// knowing (with its kind chip, a way to think about it and at most one
// existing action), a Just for fun line, and the long view. "See all
// insights" adds up to three more signals, a fitting quote and the page's
// remaining review links (`actions`).
//
// `checkIn` carries the page's signals (src/domain/money-signals), the
// page and period being viewed (what rotates follows the period, so nothing
// repeats within a year of months: rotation.ts), the page's trivia schedule
// and calm lines, the visit memory key and context, and the visit's clock.
// What was shown is remembered only in this browser
// (checkin-visit-memory.js), and only adds rests, quiet visits and sorted.
//
// `checkIn` is null while a page's insights module is still loading
// (Summary's loads beside the first screen: money-insights-loader.js); the
// insights then show their frame only, one line high.
//
// The headline is always the computed fact (bold) and its think line as
// written: no AI rewording.
//
// `audienceName` is the person a person view's insights address ("Tim's
// money insights"); it is empty for the household.
//
// `isCheckInActionShown(action)` lets a page hide the headline's link when
// pressing it would change nothing (Entries, already filtered to those
// records).
//
// Each line (the headline, each Also line, the Fun fact and the Big picture
// line) is itself one button that opens the figure menu, whose one item,
// "Ask about this", opens Ask with the line and what its signal is based on
// (insight-ask-event.js). Only a line with a signal behind it is a button,
// and none is while money is hidden. The folded teaser stays the fold's
// own tap.
//
// With the new look on (owner decision, 2026-12-18) the insights leave the
// page: nothing is drawn here, and the same check-in is published to the
// page insights registry (page-insights-registry.js), which the new look's
// shell offers from the ask field's left icon as a temporary thread
// (financial-insight-thread.jsx).
// The block's own words, shared with the new look's temporary thread.
export const INSIGHTS_COPY = {
  seeAll: "See all insights",
  showLess: "Show less",
  hidden: "Reveal money totals to read these insights."
};

export function FinancialInsight(props) {
  const newLook = useNewLook();
  if (newLook) {
    return props.checkIn ? <PublishedInsights {...props} /> : null;
  }
  return props.checkIn ? <FinancialInsightCheckIn {...props} /> : <FinancialInsightFrame {...props} />;
}

/**
 * The check-in as composed for this visit: from the visit memory as the
 * visit found it, so recording the visit never changes what is shown.
 * Shared by the page's block and the new look's temporary thread.
 */
export function useComposedCheckIn(checkIn) {
  const { memoryKey, contextKey, signals, period, triviaRotation, calmLines, clock, ready = true } = checkIn;
  const seed = `${memoryKey}|${contextKey}`;
  const memorySnapshot = useMemo(() => readVisitMemory(memoryKey), [memoryKey]);
  return useMemo(() => composeCheckIn({
    signals,
    memory: memorySnapshot,
    nowMs: clock.nowMs,
    today: clock.today,
    seed,
    contextKey,
    period,
    triviaRotation,
    calmLines,
    ready
  }), [calmLines, clock.nowMs, clock.today, contextKey, memorySnapshot, period, ready, seed, signals, triviaRotation]);
}

/**
 * Records a visit to the insights (only while the numbers are visible and
 * the page's data is complete), merged into the latest stored memory.
 * @param {boolean} [shown] whether the insights are on screen
 */
export function useRecordCheckInVisit(checkIn, view, areTotalsVisible, shown = true) {
  const { memoryKey, contextKey, signals, clock, ready = true } = checkIn;
  useEffect(() => {
    if (!shown || !areTotalsVisible || !ready) {
      return;
    }
    const latest = readVisitMemory(memoryKey);
    writeVisitMemory(memoryKey, recordVisit(latest, view, signals, { nowMs: clock.nowMs, today: clock.today, contextKey }));
  }, [areTotalsVisible, clock.nowMs, clock.today, contextKey, memoryKey, ready, shown, signals, view]);
}

/**
 * A quote only in the expanded view, never beside a bigger question,
 * chosen by page and period. The library loads on demand, so it is never
 * part of the first screen.
 * @param {boolean} wanted the full list is open and money shows
 */
export function useCheckInQuote(wanted, quoteTopic, page, period) {
  const [quote, setQuote] = useState(null);
  useEffect(() => {
    if (!wanted || !quoteTopic) {
      setQuote(null);
      return undefined;
    }
    let cancelled = false;
    import("../domain/money-signals/quotes")
      .then(({ QUOTES, quoteCitation }) => {
        if (cancelled) {
          return;
        }
        const picked = pickQuote(QUOTES, quoteTopic, { page, period });
        setQuote(picked ? { id: picked.id, text: picked.text, citation: quoteCitation(picked) } : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [wanted, page, period, quoteTopic]);
  return quote;
}

// The temporary thread that shows them, loaded from here (not by the
// shell) only when the person opens it.
const InsightsThread = lazy(() => import("./financial-insight-thread.jsx").then((module) => ({ default: module.InsightsThread })));

// What the thread draws with (financial-insight-thread.jsx says why it is
// handed over, not imported).
const threadParts = {
  CheckInChip,
  InsightLine,
  useCheckInQuote,
  useRecordCheckInVisit,
  useMoneyPrivacy,
  markInsightsSeen,
  INSIGHTS_COPY,
  SIGNAL_KIND_LABELS,
  ChevronDown,
  ChevronUp
};

// The new look's stand-in for the block: it draws nothing and publishes the
// page's insights (the same check-in, its actions and the page's handlers)
// while the page is on screen. The handlers are read when used, so a page
// re-rendering with new ones does not republish.
function PublishedInsights({ audienceName = "", checkIn, actions = [], onCheckInAction, isCheckInActionShown }) {
  const { areTotalsVisible } = useMoneyPrivacy();
  const view = useComposedCheckIn(checkIn);
  const sourceId = useId();
  const handlers = useRef({ actions, onCheckInAction, isCheckInActionShown });
  handlers.current = { actions, onCheckInAction, isCheckInActionShown };
  const actionLabels = actions.map((action) => action.label).join("\n");
  const hasCheckInAction = Boolean(onCheckInAction);
  useEffect(() => {
    const insights = {
      audienceName,
      checkIn,
      view,
      actions: actionLabels ? actionLabels.split("\n").map((label) => ({
        label,
        onClick: () => handlers.current.actions.find((action) => action.label === label)?.onClick?.()
      })) : [],
      onCheckInAction: hasCheckInAction ? (action) => handlers.current.onCheckInAction?.(action) : undefined,
      isCheckInActionShown: (action) => !handlers.current.isCheckInActionShown || handlers.current.isCheckInActionShown(action)
    };
    const entry = pageInsightsEntry({ checkIn, view, moneyHidden: !areTotalsVisible, insights });
    pageInsights.publish(sourceId, {
      ...entry,
      Thread: InsightsThread,
      parts: threadParts,
      // The dot, read when the shell draws: changed since this device opened them.
      isNew: () => hasNewInsights(entry, readSeenInsights())
    });
  }, [actionLabels, areTotalsVisible, audienceName, checkIn, hasCheckInAction, sourceId, view]);
  useEffect(() => () => pageInsights.clear(sourceId), [sourceId]);
  return null;
}

// The block folds to a teaser card (design.md, "Money insights fold"): the
// top insight's chip and headline, a "+N more" pill and a chevron, one
// button under the eyebrow. It starts folded on a phone and open on desktop;
// the choice is this viewer's, kept in this browser per layout. Hidden money
// shows only the count: a headline carries amounts.
function useInsightsOpen(layout) {
  const [chosen, setChosen] = useState({});
  const key = `monies-map:money-insights-${layout}`;
  let saved;
  try {
    saved = window.localStorage.getItem(key);
  } catch {
    // Blocked storage: the default holds and a choice lasts this visit.
  }
  const isOpen = chosen[layout] ?? (saved == null ? layout === "desktop" : saved === "true");
  return [isOpen, () => {
    setChosen({ ...chosen, [layout]: !isOpen });
    try {
      window.localStorage.setItem(key, String(!isOpen));
    } catch {
      // Blocked storage, as above.
    }
  }];
}

function insightLabelFor(audienceName) {
  return audienceName ? `${audienceName}'s money insights` : "Household money insights";
}

// The label above the insights. Summary's and Month's cards wear the shared
// card head (title and subtitle from the list; the page head says whose);
// Entries and Splits keep the eyebrow, which says whose insights they are.
function InsightLabel({ audienceName, className }) {
  if (!/financial-insight-(summary|month)/.test(className)) {
    return <span className="financial-insight-label">{insightLabelFor(audienceName)}</span>;
  }
  return (
    <span className="financial-insight-label summary-card-head">
      <span className="summary-card-heading">
        <span className="summary-card-title">{cardTitle("insights")}</span>
        <span className="summary-card-sub">{cardSubtitle("insights")}</span>
      </span>
    </span>
  );
}

// The insights' frame while their module loads: the label and one empty
// line, with the same box as the insights, so nothing new is said.
function FinancialInsightFrame({ audienceName = "", className = "" }) {
  const { areTotalsVisible } = useMoneyPrivacy();
  return (
    <section className={`financial-insight ${className}`.trim()} aria-label="Money insights" aria-busy={areTotalsVisible ? "true" : undefined} data-checkin-mode={areTotalsVisible ? "loading" : undefined}>
      <InsightLabel audienceName={audienceName} className={className} />
      <div className="financial-insight-content">
        {areTotalsVisible
          ? <p className="financial-insight-narrative" aria-hidden="true">{"\u00a0"}</p>
          : <p className="financial-insight-private-copy">{INSIGHTS_COPY.hidden}</p>}
      </div>
    </section>
  );
}

function FinancialInsightCheckIn({ audienceName = "", checkIn, actions = [], onCheckInAction, isCheckInActionShown, className = "" }) {
  const { areTotalsVisible } = useMoneyPrivacy();
  const { contextKey, signals, page, period, alsoLabel = "Also worth knowing" } = checkIn;
  // The memory as this visit found it: the check-in is composed from it,
  // so recording the visit never changes what is on screen.
  const view = useComposedCheckIn(checkIn);
  const { headline } = view;
  const [isExpanded, setIsExpanded] = useState(false);
  const alsoId = useId();
  const detailsId = useId();
  const contentId = useId();
  const isPhone = useIsMobileLayout();
  const [isOpenNow, toggleOpen] = useInsightsOpen(isPhone ? "phone" : "desktop");
  const moreCount = view.also.length;
  const signalByKey = useMemo(() => new Map(signals.map((signal) => [signal.key, signal])), [signals]);
  // The headline's signal: none for a sorted, quiet or calm line.
  const headlineSignal = view.mode === "signal" ? signalByKey.get(headline.key) : undefined;
  // A headline or Also line needs a basis behind it; the Fun fact and Big
  // picture lines have none to show, and still hand Ask their line. A line
  // with no signal (calm, quiet, sorted) is plain text.
  const lineSignal = (signal) => (signal && (signal.basis || signal.kind === "just_for_fun" || signal.kind === "long_view") && areTotalsVisible ? signal : undefined);
  const label = <InsightLabel audienceName={audienceName} className={className} />;
  const foldRow = (
    <>
      {isOpenNow ? null : label}
      <button type="button" className="financial-insight-fold" data-kind={headline.kind} data-more={moreCount} aria-expanded={isOpenNow} aria-controls={contentId} onClick={toggleOpen}>
        {isOpenNow ? label : <>
          {areTotalsVisible ? <>
            {headline.kind && <CheckInChip kind={headline.kind} />}
            <strong>{headline.fact}</strong>
            {headline.think && <span className="financial-insight-think">{headline.think}</span>}
            {moreCount > 0 && <span className="financial-insight-more">+{moreCount} more</span>}
          </> : <span className="financial-insight-count">{`${moreCount + 1} insight${moreCount ? "s" : ""} · tap to see`}</span>}
        </>}
        <ChevronDown />
      </button>
    </>
  );

  // A new headline or context closes "See all insights".
  useEffect(() => {
    setIsExpanded(false);
  }, [contextKey, headline.fact, headline.kind, headline.think]);

  // Remember this visit (only while the numbers are visible and the page's
  // data is complete). Merged into the latest stored memory.
  useRecordCheckInVisit(checkIn, view, areTotalsVisible);

  const quote = useCheckInQuote(isExpanded && areTotalsVisible, view.quoteTopic, page, period);

  return (
    <section className={`financial-insight ${className}`.trim()} aria-label="Money insights" data-checkin-mode={areTotalsVisible ? view.mode : undefined}>
      {foldRow}
      <div id={contentId} className="financial-insight-content" hidden={!isOpenNow}>
        {areTotalsVisible ? <>
        {headline.kind ? <CheckInChip kind={headline.kind} /> : null}
        <p className="financial-insight-narrative" aria-live="polite">
          <InsightLine signal={lineSignal(headlineSignal)} fact={headline.fact} think={headline.think}>
            <strong className="checkin-fact">{headline.fact}</strong>
            {headline.think ? <span className="checkin-think"> {headline.think}</span> : null}
          </InsightLine>
        </p>
        {headline.action && onCheckInAction && (!isCheckInActionShown || isCheckInActionShown(headline.action)) ? (
          <button type="button" className="checkin-action" onClick={() => onCheckInAction(headline.action)}>
            {headline.action.label}
          </button>
        ) : null}
        <div id={alsoId} hidden={!isExpanded || !view.also.length}>
          {isExpanded && view.also.length ? (
            <div className="checkin-also">
              <span className="checkin-line-label">{alsoLabel}</span>
              <ul>
                {view.also.map((line) => (
                  <li key={line.key}>
                    <InsightLine signal={lineSignal(signalByKey.get(line.key))} fact={line.fact}>
                      <CheckInChip kind={line.kind} />
                      <span>{line.fact}</span>
                    </InsightLine>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        {view.fun ? (
          <p className="checkin-fun" data-trivia-type={view.fun.type}>
            <InsightLine signal={lineSignal(signalByKey.get(view.fun.key))} fact={view.fun.text}>
              <span className="checkin-line-label">{SIGNAL_KIND_LABELS.just_for_fun}</span>
              {view.fun.text}
            </InsightLine>
          </p>
        ) : null}
        {isExpanded && quote ? (
          <figure className="checkin-quote">
            <blockquote>{`“${quote.text}”`}</blockquote>
            <figcaption>{quote.citation}</figcaption>
          </figure>
        ) : null}
        {view.longView ? (
          <p className="checkin-long-view">
            <InsightLine signal={lineSignal(signalByKey.get(view.longView.key))} fact={view.longView.fact} think={view.longView.think}>
              <span className="checkin-line-label">{SIGNAL_KIND_LABELS.long_view}</span>
              {view.longView.think ? `${view.longView.fact} ${view.longView.think}` : view.longView.fact}
            </InsightLine>
          </p>
        ) : null}
        <button
          type="button"
          className="financial-insight-toggle"
          aria-expanded={isExpanded}
          aria-controls={`${alsoId} ${detailsId}`}
          onClick={() => setIsExpanded((expanded) => !expanded)}
        >
          {isExpanded ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
          {isExpanded ? INSIGHTS_COPY.showLess : INSIGHTS_COPY.seeAll}
        </button>
        <div id={detailsId} hidden={!isExpanded}>
          {isExpanded && actions.length ? (
            <div className="financial-insight-actions" aria-label="Review related records">
              {actions.map((action) => (
                <button key={action.label} type="button" className="subtle-action" onClick={action.onClick}>
                  {action.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        </> : <p className="financial-insight-private-copy">{INSIGHTS_COPY.hidden}</p>}
      </div>
    </section>
  );
}

export { checkInMemoryKey, useCheckInClock };

export function CheckInChip({ kind }) {
  return <span className={`checkin-chip is-${kind.replace(/_/g, "-")}`}>{SIGNAL_KIND_LABELS[kind]}</span>;
}

// One Money insights line. When Ask can explain it, the whole line is a real
// button that opens the figure menu (figure-menu.js, fig "insight"), whose
// one item is Ask about this; a click, not a press, so holding to select the
// text never opens it. With no signal behind it, or money hidden, it is its
// children as plain text.
export function InsightLine({ signal, fact, think = undefined, children }) {
  const ref = useRef(/** @type {HTMLButtonElement | null} */ (null));
  useEffect(() => (signal && ref.current ? bindInsightLine(ref.current, signal, { fact, think }) : undefined), [signal, fact, think]);
  if (!signal) {
    return <>{children}</>;
  }
  return (
    <button ref={ref} type="button" className="checkin-line-btn" data-fig="insight" data-insight-key={signal.key} aria-haspopup="true" aria-expanded="false">
      {children}
    </button>
  );
}
