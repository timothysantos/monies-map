import { useEffect, useId, useMemo, useState } from "react";

import { ASK_MESSAGE_MAX } from "./input-limits";

// A page's Money insights as a temporary thread in the new look's Ask layer
// (owner decision, 2026-12-18; design.md "New look", "Page insights";
// DOMAIN.md "Temporary Thread"). FinancialInsight hands it to the shell
// with the page's insights (a lazy component, loaded the first time it is
// opened from the ask field's left icon).
//
// The messages are the page's insights as the page shows them today, in
// its order and words: the headline (chip, fact, think line and its one
// action), Just for fun, the Big picture, then "See all insights" adds the
// Also lines, a quote and the page's review links. Every line with a signal
// behind it stays openable (data-fig "insight"), as on the page. With money
// hidden it reads only "Reveal money totals to read these insights.".
// Computed words only: no AI call, no allowance.
//
// Nothing here is saved. Only a message the person sends leaves it, through
// `onSend`, which the shell hands to Ask (startAskFromInsights).
//
// It draws with the block's own parts (`entry.parts`: the chip, the
// openable line, the quote and visit hooks, the words), handed over by
// FinancialInsight rather than imported: a static import of the Money
// insights chunk from here would split its shared files out into the
// first screen (npm run check:bundle).

/**
 * @param {{
 *   entry: import("./page-insights-registry").PageInsightsEntry,
 *   onSend: (text: string) => void,
 *   onLeave: () => void,
 *   labels: { messages: string, placeholder: string, send: string }
 * }} props
 */
export function InsightsThread({ entry, onSend, onLeave, labels }) {
  const { useMoneyPrivacy, markInsightsSeen, INSIGHTS_COPY } = entry.parts;
  const { areTotalsVisible } = useMoneyPrivacy();
  const [text, setText] = useState("");
  const shown = Boolean(entry.insights) && !entry.hidden && areTotalsVisible;
  // Opened with the numbers showing: these insights count as seen here.
  useEffect(() => {
    if (shown) markInsightsSeen(entry.pageKey, entry.fingerprint);
  }, [entry.fingerprint, entry.pageKey, markInsightsSeen, shown]);
  const send = (event) => {
    event.preventDefault();
    const words = text.trim();
    if (words) onSend(words);
  };
  return (
    <div className="nl-insights-thread">
      <ol className="nl-insights-messages" aria-label={labels.messages}>
        {shown
          ? <InsightsMessages insights={entry.insights} parts={entry.parts} onLeave={onLeave} />
          : <li className="nl-insight-msg"><p className="financial-insight-private-copy">{INSIGHTS_COPY.hidden}</p></li>}
      </ol>
      <form className="nl-insights-compose" onSubmit={send}>
        <input
          type="text"
          className="nl-insights-input"
          aria-label={labels.placeholder}
          placeholder={labels.placeholder}
          value={text}
          maxLength={ASK_MESSAGE_MAX}
          enterKeyHint="send"
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="nl-insights-send" disabled={!text.trim()}>{labels.send}</button>
      </form>
    </div>
  );
}

// The page's insights, message by message, as FinancialInsightCheckIn shows
// them open. An action or review link leaves the layer first: it goes to
// another page.
function InsightsMessages({ insights, parts, onLeave }) {
  const { CheckInChip, InsightLine, useCheckInQuote, useRecordCheckInVisit, useMoneyPrivacy, INSIGHTS_COPY, SIGNAL_KIND_LABELS, ChevronDown, ChevronUp } = parts;
  const { areTotalsVisible } = useMoneyPrivacy();
  const { checkIn, view, actions = [], onCheckInAction, isCheckInActionShown } = insights;
  const { signals, page, period, contextKey, alsoLabel = "Also worth knowing" } = checkIn;
  const [isExpanded, setIsExpanded] = useState(false);
  const alsoId = useId();
  const detailsId = useId();
  const { headline } = view;
  const signalByKey = useMemo(() => new Map(signals.map((signal) => [signal.key, signal])), [signals]);
  const headlineSignal = view.mode === "signal" ? signalByKey.get(headline.key) : undefined;
  const lineSignal = (signal) => (signal && (signal.basis || signal.kind === "just_for_fun" || signal.kind === "long_view") && areTotalsVisible ? signal : undefined);
  // A new headline or context closes "See all insights", as on the page.
  useEffect(() => {
    setIsExpanded(false);
  }, [contextKey, headline.fact, headline.kind, headline.think]);
  useRecordCheckInVisit(checkIn, view, areTotalsVisible);
  const quote = useCheckInQuote(isExpanded && areTotalsVisible, view.quoteTopic, page, period);
  const leaveThen = (run) => () => {
    onLeave();
    run();
  };
  return (
    <>
      <li className="nl-insight-msg" data-checkin-mode={view.mode}>
        {headline.kind ? <CheckInChip kind={headline.kind} /> : null}
        <p className="financial-insight-narrative">
          <InsightLine signal={lineSignal(headlineSignal)} fact={headline.fact} think={headline.think}>
            <strong className="checkin-fact">{headline.fact}</strong>
            {headline.think ? <span className="checkin-think"> {headline.think}</span> : null}
          </InsightLine>
        </p>
        {headline.action && onCheckInAction && isCheckInActionShown(headline.action) ? (
          <button type="button" className="checkin-action" onClick={leaveThen(() => onCheckInAction(headline.action))}>
            {headline.action.label}
          </button>
        ) : null}
      </li>
      {isExpanded && view.also.length ? (
        <li id={alsoId} className="nl-insight-msg checkin-also">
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
        </li>
      ) : null}
      {view.fun ? (
        <li className="nl-insight-msg">
          <p className="checkin-fun" data-trivia-type={view.fun.type}>
            <InsightLine signal={lineSignal(signalByKey.get(view.fun.key))} fact={view.fun.text}>
              <span className="checkin-line-label">{SIGNAL_KIND_LABELS.just_for_fun}</span>
              {view.fun.text}
            </InsightLine>
          </p>
        </li>
      ) : null}
      {isExpanded && quote ? (
        <li className="nl-insight-msg">
          <figure className="checkin-quote">
            <blockquote>{`“${quote.text}”`}</blockquote>
            <figcaption>{quote.citation}</figcaption>
          </figure>
        </li>
      ) : null}
      {view.longView ? (
        <li className="nl-insight-msg">
          <p className="checkin-long-view">
            <InsightLine signal={lineSignal(signalByKey.get(view.longView.key))} fact={view.longView.fact} think={view.longView.think}>
              <span className="checkin-line-label">{SIGNAL_KIND_LABELS.long_view}</span>
              {view.longView.think ? `${view.longView.fact} ${view.longView.think}` : view.longView.fact}
            </InsightLine>
          </p>
        </li>
      ) : null}
      <li className="nl-insight-more">
        <button
          type="button"
          className="financial-insight-toggle"
          aria-expanded={isExpanded}
          aria-controls={isExpanded ? `${alsoId} ${detailsId}` : undefined}
          onClick={() => setIsExpanded((expanded) => !expanded)}
        >
          {isExpanded ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
          {isExpanded ? INSIGHTS_COPY.showLess : INSIGHTS_COPY.seeAll}
        </button>
      </li>
      {isExpanded && actions.length ? (
        <li id={detailsId} className="nl-insight-msg">
          <div className="financial-insight-actions" aria-label="Review related records">
            {actions.map((action) => (
              <button key={action.label} type="button" className="subtle-action" onClick={leaveThen(action.onClick)}>
                {action.label}
              </button>
            ))}
          </div>
        </li>
      ) : null}
    </>
  );
}
