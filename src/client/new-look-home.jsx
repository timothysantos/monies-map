import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";

import { todayInAppTimeZone } from "./app-dates";
import { newLookCopy } from "./copy/new-look-copy";
import { useHomeDeck } from "./new-look-deck";
import { useDeskSideSlot } from "./new-look-desk";
import { cardWhoseLine } from "./new-look-deck-model";
import { buildMonthGauge, monthGaugeWords, msUntilNextAppDay } from "./new-look-month-model";
import { HomeFigures } from "./new-look-home-figures";
import { NewLookStrip } from "./new-look-strip";
import { PAGE_FLAG, pageFlagRef } from "./page-flags";

const copy = newLookCopy;
// The money tones' text classes (money-tone-class.js, "text" strength),
// written here: importing that module would split it out of the Summary
// chunk into a first-screen file of its own (scripts/check-initial-bundle.mjs).
const toneClass = (tone) => `money-${tone}`;

const wholeDollars = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 0, maximumFractionDigits: 0 });
const withCents = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });

// Today in the app's time zone, kept current: it turns over at midnight and
// is read again when the app comes back to the front (a phone left on Home
// overnight shows the new day's figures, days left and fold).
function useAppToday() {
  const [today, setToday] = useState(todayInAppTimeZone);
  useEffect(() => {
    let timer = 0;
    const refresh = () => setToday(todayInAppTimeZone());
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        refresh();
        schedule();
      }, msUntilNextAppDay(Date.now()));
    };
    const onShow = () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, []);
  return today;
}

/**
 * The new look's Home, the calm home (owner decision, 2026-12-18; design.md
 * "New look", "Home"): one big thing, what is left to spend, with the
 * amount a day and the days left, hairline rails and the one-line strip;
 * then, only when decisions wait, the card last on the page so it sits at
 * the thumb above the ask field, with its one accent button that names the
 * yes, and "other" and "later" beside it. The deck's source and actions live
 * in new-look-deck.js (useHomeDeck); this only draws them. "I paid" is the
 * ask field's. Figures are Summary's own (summary-lead-model.js), handed in.
 * Under the card (or the strip, with no card) the figures the classic
 * Summary showed: this month, the last 12 months and coming up
 * (new-look-home-figures.jsx), from the same Summary page (`page`).
 */
export function NewLookHome({ month, plannedMinor, spentMinor, categoryShare, categories, enabled, fetchRequiredQuery, areTotalsVisible, page = null, leadFor = null, view = null, onOpenMonth = undefined, onOpenComing = undefined }) {
  const navigate = useNavigate();
  const location = useLocation();
  const today = useAppToday();
  const gauge = useMemo(() => buildMonthGauge({ plannedMinor, spentMinor, month, today }), [month, plannedMinor, spentMinor, today]);
  const deck = useHomeDeck({ month, today, enabled, fetchRequiredQuery });
  const { card, state, remaining, done, upcoming } = deck;
  // On the desk the cards are the right column (design.md "New Look",
  // "Desktop"): "for either of you · N", the card, then the ones after it.
  const sideSlot = useDeskSideSlot();
  const amount = (minor, { cents = false } = {}) => {
    if (!areTotalsVisible) return "••••";
    return cents ? withCents.format(minor / 100) : wholeDollars.format(minor / 100);
  };
  // A word opens Entries filtered to it; "+N more" opens it filtered to the
  // categories behind it, zoomed there (owner decision, 2026-12-19).
  const openEntriesFor = (categoryNames) => {
    const params = new URLSearchParams(location.search);
    for (const key of ["entry_category", "entry_wallet", "entry_person", "entry_type", "entry_invest_moves", "summary_start", "summary_end", "summary_focus"]) params.delete(key);
    params.set("month", month);
    for (const name of categoryNames) params.append("entry_category", name);
    navigate({ pathname: "/entries", search: `?${params.toString()}` });
  };
  const pickCategory = (categoryName) => openEntriesFor([categoryName]);
  const openSmaller = (on, restNames) => {
    if (on && restNames.length) openEntriesFor(restNames);
  };
  // A group says what its yes does; a single one shows its amount too.
  const cardLine = !card ? "" : card.group || card.kind === "files"
    ? card.kind === "files" ? `${copy.card.files(card.fileCount)} · ${card.yesWords}` : card.yesWords
    : `${amount(card.amountMinor, { cents: true })} · ${card.yesWords}`;

  const thumb = (
    <>
      {done ? (
        <p className={`nl-done${done.error ? " is-error" : ""}`} role="status" data-done-error={done.error ? "" : undefined}>
          <span>{done.text}</span>
          {done.undo ? <button type="button" className="nl-link" onClick={deck.undo}>{copy.done.undo}</button> : null}
        </p>
      ) : null}
      {state === "cards" ? (
        <article className="nl-card" aria-label={copy.card.label} data-card-kind={card.kind} data-card-group={card.group ? card.count : undefined}>
          {/* Pull the handle down to fold the cards ("later" does the same). */}
          <div className="nl-card-handle" aria-hidden="true" {...deck.handleTouch}><span /></div>
          <p className="nl-card-tag">
            {copy.card.position(deck.position.index, deck.position.total)} · {cardWhoseLine(card)}
          </p>
          <h2 className="nl-card-title">{card.title}</h2>
          <p className="nl-card-line">{cardLine}</p>
          {card.detail ? <p className="nl-card-sub">{card.detail}</p> : null}
          {card.note ? <p className="nl-card-sub" data-card-note="">{card.note}</p> : null}
          <div className="nl-card-actions">
            <button type="button" className="nl-card-yes-button" disabled={deck.busy} onClick={() => void deck.yes()}>{card.yesButton}</button>
            <button type="button" className="nl-card-word" data-card-action="other" onClick={deck.other}>{copy.card.other}</button>
            <button type="button" className="nl-card-word" data-card-action="later" onClick={deck.fold}>{copy.card.later}</button>
          </div>
        </article>
      ) : state === "folded" ? (
        <button type="button" className="nl-folded" onClick={deck.unfold}>
          <strong>{copy.card.folded(remaining)}</strong> <span>{copy.card.open}</span>
        </button>
      ) : state === "clear" ? (
        <div className="nl-clear" role="status">
          <p className="nl-clear-big">{copy.home.allClear}</p>
          <p className="nl-clear-sub">{copy.home.allClearSub}</p>
        </div>
      ) : null}
    </>
  );

  return (
    <section className="nl-home" data-home-state={state} aria-label={copy.home.label}>
      <div className="nl-month-block">
        <MonthBlock gauge={gauge} amount={amount} moneyShown={areTotalsVisible} />
        <NewLookStrip share={categoryShare} categories={categories} onPick={pickCategory} zoomFrom={null} onZoom={openSmaller} areTotalsVisible={areTotalsVisible} compact />
      </div>
      {sideSlot || (state === "idle" && !done) ? null : (
        <div className="nl-thumb" data-no-page-swipe="" ref={pageFlagRef(PAGE_FLAG.pageActionBar)}>
          {thumb}
        </div>
      )}
      {sideSlot ? createPortal(
        state === "idle" && !done ? null : (
          <div className="nl-desk-cards">
            {remaining ? <p className="nl-desk-cards-label">{copy.desk.cardsFor(remaining)}</p> : null}
            {thumb}
            {upcoming.length ? (
              <ul className="nl-desk-next" aria-label={copy.desk.cardNext}>
                {upcoming.slice(0, 6).map((next) => (
                  <li key={next.key} className="nl-desk-next-row">
                    <span className="nl-desk-next-title">{next.title}</span>
                    <span className="nl-desk-next-whose">{cardWhoseShort(next)} · {copy.desk.cardNext}</span>
                    {next.amountMinor != null && !next.group ? <span className="nl-desk-next-amount">{amount(next.amountMinor, { cents: true })}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ),
        sideSlot
      ) : null}
      <HomeFigures
        page={page}
        leadFor={leadFor}
        month={month}
        view={view}
        moneyShown={areTotalsVisible}
        enabled={enabled}
        fetchRequiredQuery={fetchRequiredQuery}
        onOpenMonth={onOpenMonth}
        onOpenComing={onOpenComing}
      />
    </section>
  );
}

// Whose a card is, short, for the desk's list of the next ones.
function cardWhoseShort(card) {
  const owner = card?.owner ? `${card.owner}'s` : "";
  return [owner, card?.accountName ?? ""].filter(Boolean).join(" ") || "the household's";
}

function MonthBlock({ gauge, amount, moneyShown }) {
  const homeCopy = copy.home;
  const over = gauge.isOver;
  const big = gauge.hasPlan
    ? amount(Math.abs(over ? Math.ceil(-gauge.leftMinor / 100) * 100 : Math.floor(gauge.leftMinor / 100) * 100))
    : amount(gauge.spentMinor);
  const words = monthGaugeWords(gauge, { moneyShown });
  const sub = words.sub === "perDay"
    ? homeCopy.perDay(amount(gauge.perDayMinor), gauge.daysLeft)
    : words.sub === "daysLeft" ? homeCopy.daysLeft(gauge.daysLeft) : "";
  const label = { left: homeCopy.leftToSpend, over: homeCopy.overPlan, spent: homeCopy.spentNoPlan, hidden: homeCopy.hiddenMoney }[words.label];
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
      <span className="nl-fill-top">{label}</span>
      <span
        className="nl-fillnum"
        data-tone={tone}
        style={/** @type {import("react").CSSProperties} */ ({
          "--nl-level": `${Math.round((moneyShown && !over ? gauge.level : over && moneyShown ? 1 : 0) * 100)}%`,
          // Six characters ("$1,240") at full size; longer ones step down.
          "--nl-number-scale": Math.min(1, 6 / Math.max(6, String(big).length)).toFixed(3)
        })}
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
