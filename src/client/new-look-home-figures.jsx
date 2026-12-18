import "./new-look-home-figures.css";

import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { newLookCopy } from "./copy/new-look-copy";
import { dayMonth, subscriptionsCopy } from "./copy/subscriptions-copy";
import { formatMonthLabel } from "./formatters";
import { buildHomeComingUp, buildHomeHistory, buildHomeMonthFigures } from "./new-look-home-figures-model";
import { buildComingUp } from "./subscriptions-model";
import { useRepeatingCharges } from "./use-repeating-charges";

const copy = newLookCopy.home.figures;
const HIDDEN = "••••";
const withCents = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });
const wholeDollars = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 0, maximumFractionDigits: 0 });

/**
 * What the classic Summary showed under its lead, in the calm style, under
 * the Home's card (owner decision, 2026-12-19; design.md "New look", "Home"):
 *
 * - "this month": spent, in and kept, Summary's lead for the Home's month;
 * - "the last 12 months": the same three a line, newest first; the month's
 *   name opens it as Summary's month rows do;
 * - "coming up · subscriptions and bills": Summary's Coming up, by week,
 *   with no total; a tap opens its sheet.
 *
 * Every amount is an openable figure (data-fig, its month as the period), as
 * on Summary. The figures come from the Summary page the Home already has
 * and `leadFor`, a month's Summary lead, handed in by summary-panel.jsx
 * (new-look-home-figures-model.js); Coming up reads Summary's own
 * Subscriptions and bills answer (useRepeatingCharges), once the page is
 * usable. Hidden money: dots, no tone.
 */
export function HomeFigures({ page, leadFor, month, view, moneyShown, enabled, fetchRequiredQuery, onOpenMonth, onOpenComing }) {
  const thisMonth = useMemo(() => (leadFor ? buildHomeMonthFigures(leadFor, month, { moneyShown }) : null), [leadFor, month, moneyShown]);
  const history = useMemo(() => (leadFor ? buildHomeHistory(page, leadFor, month, { moneyShown }) : []), [page, leadFor, month, moneyShown]);
  return (
    <div className="nl-figures" data-home-figures="">
      {thisMonth ? (
        <section className="nl-figures-section" aria-labelledby="nl-figures-month" data-home-section="month" data-fig-period={thisMonth.period}>
          <h2 className="nl-figures-title" id="nl-figures-month">{copy.thisMonth}</h2>
          <dl className="nl-figures-row">
            {thisMonth.figures.map((figure) => (
              <div key={figure.key} className="nl-figures-cell" data-figure={figure.key}>
                <dt>{copy.names[figure.key]}</dt>
                <dd><Figure figure={figure} text={moneyShown ? withCents.format(figure.minor / 100) : HIDDEN} /></dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {history.length ? (
        <section className="nl-figures-section" aria-labelledby="nl-figures-history" data-home-section="history">
          <h2 className="nl-figures-title" id="nl-figures-history">{copy.history}</h2>
          <div className="nl-history-grid">
            <div className="nl-history-head" aria-hidden="true">
              <span />
              {history[0].figures.map((figure) => <span key={figure.key}>{copy.names[figure.key]}</span>)}
            </div>
            <ul className="nl-history">
              {history.map((row) => (
                <li key={row.month} className="nl-history-row" data-month={row.month} data-fig-period={row.period}>
                  <button type="button" className="nl-history-month" onClick={() => onOpenMonth?.(row.month)}>{formatMonthLabel(row.month)}</button>
                  {row.figures.map((figure) => (
                    <Figure
                      key={figure.key}
                      figure={figure}
                      label={`${copy.names[figure.key]} `}
                      // Whole dollars on a line: twelve lines of cents do not fit a phone.
                      text={moneyShown ? wholeDollars.format(figure.minor / 100) : HIDDEN}
                    />
                  ))}
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      <ComingUp view={view} enabled={enabled} fetchRequiredQuery={fetchRequiredQuery} moneyShown={moneyShown} onOpen={onOpenComing} />
    </div>
  );
}

// An openable figure (design.md "Openable figures"; figure-menu.js reads its
// attributes, the period from its row or section). Money tone as text only.
function Figure({ figure, text, label = "" }) {
  return (
    <span
      className={`nl-figure${figure.tone ? ` money-${figure.tone}` : ""}`}
      data-fig={figure.fig}
      data-fig-plan={figure.plan ?? undefined}
      data-fig-ask={figure.ask || undefined}
      data-figure={figure.key}
      role="button"
      tabIndex={0}
    >
      {label ? <span className="nl-sr-only">{label}</span> : null}
      {text}
    </span>
  );
}

// Summary's Coming up: the same answer its card and tile read (one store, the
// query cache), the first charges by week and how many more; nothing when
// nothing is due. These are not figures: nothing here has happened yet.
function ComingUp({ view, enabled, fetchRequiredQuery, moneyShown, onOpen }) {
  const queryClient = useQueryClient();
  const { answer } = useRepeatingCharges({ queryClient, viewId: view?.id ?? "household", scope: view?.selectedScope ?? "direct_plus_shared", enabled: enabled && Boolean(fetchRequiredQuery), fetchRequiredQuery });
  const coming = useMemo(() => buildHomeComingUp(buildComingUp(answer)), [answer]);
  if (!coming) return null;
  const amount = (item) => {
    if (!moneyShown) return HIDDEN;
    return item.lowMinor === item.highMinor
      ? withCents.format(item.lowMinor / 100)
      : `${withCents.format(item.lowMinor / 100)}–${withCents.format(item.highMinor / 100)}`;
  };
  return (
    <section className="nl-figures-section" aria-labelledby="nl-figures-coming" data-home-section="coming">
      <h2 className="nl-figures-title" id="nl-figures-coming">{copy.comingUp}</h2>
      <button type="button" className="nl-coming" aria-haspopup="dialog" aria-describedby="nl-figures-coming" onClick={onOpen}>
        {coming.weeks.map((week) => (
          <span key={week.key} className="nl-coming-week" data-week={week.key}>
            <span className="nl-coming-week-name">{subscriptionsCopy.weeks[week.key].toLowerCase()}</span>
            {week.items.map((item) => (
              <span key={item.key} className="nl-coming-row" data-coming={item.key}>
                <span className="nl-coming-name">{item.name}</span>
                <span className="nl-coming-day">{dayMonth(item.date)}</span>
                <span className="nl-coming-amount">{amount(item)}</span>
              </span>
            ))}
          </span>
        ))}
        {coming.more > 0 ? <span className="nl-coming-more">{subscriptionsCopy.moreBy(coming.more, coming.endDate)}</span> : null}
      </button>
    </section>
  );
}
