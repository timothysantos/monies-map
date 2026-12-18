import "./new-look-month.css";

import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { newLookMonthCopy } from "./copy/new-look-month-copy";
import { FillNumber, MonthRails, TypeBars, moneyText, planFigure } from "./new-look-month-parts";
import { useSpendPlan } from "./new-look-plan-data";
import { buildMonthEnd, buildMonthView, openingScreen, planReadState } from "./new-look-plan-model";
import { PlanSetup } from "./new-look-plan-setup";
import { PaceLine } from "./pace-line";

const copy = newLookMonthCopy;

/**
 * The new look's Month page (owner-approved mocks, 2026-12-18; design.md
 * "New look", "Month"), shown in place of the Month panel while Settings'
 * "Try the new look" is on. It reads only GET /api/month-plan/spend for the
 * page's view, month and scope (new-look-plan-data.js) and opens on:
 *
 * - the month (in progress, or still to come): what is left to spend, the
 *   money against the month, the cash line when the account check sees a
 *   shortfall this month, the categories as name bars, bills over and the
 *   pace;
 * - the plan setup (no funding chosen yet, or "change the plan"): three
 *   steps, each with Back, nothing saved without a tap (new-look-plan-setup.jsx);
 * - the month end (an ended month with a plan): kept or over, per category.
 *
 * From 761 px the page is two columns: the mocks' desk panel on the right.
 */
// `moneyShown` comes from the Month route (money-privacy.jsx): importing it
// here would split it out of the first screen's chunks into a file of its
// own (scripts/check-initial-bundle.mjs).
export function NewLookMonth({ view, people, moneyShown, fetchRequiredQuery, onPlanLinesSaved, runBackgroundRefresh, onOpenFullPlan }) {
  const month = view.monthPage.month;
  const scope = view.monthPage.selectedScope;
  const { plan, failed, retry, refresh } = useSpendPlan({ viewId: view.id, month, scope, monthPage: view.monthPage, fetchRequiredQuery, runBackgroundRefresh });
  // The screen the person moved to ("setup" from "change the plan", "month"
  // from Back on step 1); null follows what the month opens on.
  const [chosen, setChosen] = useState(/** @type {{ key: string, screen: string } | null} */ (null));
  const pageKey = `${view.id}:${month}:${scope}`;
  const opening = openingScreen(plan);
  // The screen is chosen once the plan is first read for this view, month
  // and scope, and stays: saving step 1 must not swap the setup for the month.
  if (opening && chosen?.key !== pageKey) setChosen({ key: pageKey, screen: opening });
  const screen = chosen?.key === pageKey ? chosen.screen : opening;
  const go = (next) => setChosen({ key: pageKey, screen: next });

  // A figure's "Open plan" (figure-menu-model.js) comes to /month#month-plan:
  // here that is the categories against their plan, scrolled into view.
  const location = useLocation();
  const handledJump = useRef("");
  const jumpTarget = /^#month-plan(-income)?$/.test(location.hash) ? location.key : "";
  useEffect(() => {
    if (!jumpTarget || handledJump.current === jumpTarget || !plan || (screen !== "month" && screen !== "end")) return;
    const target = document.getElementById("month-plan");
    if (!target) return;
    handledJump.current = jumpTarget;
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
  }, [jumpTarget, plan, screen]);

  const readState = planReadState({ plan, failed });
  if (readState === "error") {
    return (
      <section className="nlm-page" aria-label={copy.label(month)}>
        <p className="nlm-note" role="alert">{copy.failed} <button type="button" className="nl-link nlm-link" onClick={retry}>{copy.retry}</button></p>
      </section>
    );
  }
  if (readState === "loading") {
    return <section className="nlm-page" aria-label={copy.label(month)} aria-busy="true"><p className="nlm-note">{copy.loading}</p></section>;
  }
  const period = `${plan.month}:${plan.month}`;
  return (
    <section className="nlm-page" aria-label={copy.label(month)} data-month-screen={screen} data-fig-period={period}>
      {screen === "setup" ? (
        <PlanSetup
          // A new view, month or scope starts the steps afresh.
          key={pageKey}
          plan={plan}
          planSections={view.monthPage.planSections}
          viewId={view.id}
          scope={scope}
          ownerName={view.id === "household" ? "" : (people.find((person) => person.id === view.id)?.name ?? view.label ?? "")}
          moneyShown={moneyShown}
          refresh={refresh}
          onPlanLinesSaved={onPlanLinesSaved}
          canLeave={Boolean(plan.rails) || plan.clock.stage === "past"}
          onLeave={() => go(plan.clock.stage === "past" ? (plan.monthEnd ? "end" : "none") : "month")}
          onDone={() => go(plan.clock.stage === "past" ? "end" : "month")}
        />
      ) : screen === "end" ? (
        <MonthEndScreen plan={plan} moneyShown={moneyShown} onChangePlan={() => go("setup")} onOpenFullPlan={onOpenFullPlan} />
      ) : screen === "none" ? (
        <div className="nlm-main">
          <p className="nlm-empty">{copy.month.noPlan(plan.month)}</p>
          <Links onChangePlan={() => go("setup")} changeLabel={copy.month.setUp} onOpenFullPlan={onOpenFullPlan} />
        </div>
      ) : (
        <MonthScreen plan={plan} moneyShown={moneyShown} onChangePlan={() => go("setup")} onOpenFullPlan={onOpenFullPlan} />
      )}
    </section>
  );
}

function Links({ onChangePlan, changeLabel = copy.month.changePlan, onOpenFullPlan }) {
  return (
    <p className="nlm-links">
      <button type="button" className="nlm-link" data-month-action="change-plan" onClick={onChangePlan}>{changeLabel}</button>
      {onOpenFullPlan ? <button type="button" className="nlm-link" data-month-action="full-plan" onClick={onOpenFullPlan}>{copy.month.fullPlan}</button> : null}
    </p>
  );
}

function MonthScreen({ plan, moneyShown, onChangePlan, onOpenFullPlan }) {
  const words = copy.month;
  const view = buildMonthView(plan, { moneyShown });
  if (!view.hasPlan) {
    return (
      <div className="nlm-main">
        <p className="nlm-empty">{words.noPlan(plan.month)}</p>
        <Links onChangePlan={onChangePlan} changeLabel={words.setUp} onOpenFullPlan={onOpenFullPlan} />
      </div>
    );
  }
  const money = (minor) => moneyText(minor, moneyShown);
  // A figure that is not the big number keeps its cents ("$12.60", "+$0.40").
  const exact = (minor) => moneyText(minor, moneyShown, { exact: true });
  const sub = !moneyShown
    ? (view.daysLeft > 0 ? words.daysLeft(view.daysLeft) : "")
    : view.over || view.perDayMinor === null
      ? words.subOver(money(view.planMinor))
      : words.sub(money(view.planMinor), money(view.perDayMinor), view.daysLeft);
  const categoryRows = view.categories.map((line) => ({
    name: line.name,
    fill: line.fill,
    over: line.over,
    // With money hidden no sign shows: the figure is dots either way.
    right: moneyShown && line.over ? words.over(exact(line.overMinor)) : exact(line.leftMinor),
    rightSub: !moneyShown ? "" : line.over ? words.overOf(exact(line.plannedMinor)) : words.leftOf(exact(line.plannedMinor)),
    figure: planFigure(line.name)
  }));
  return (
    <div className="nlm-grid is-month">
      <div className="nlm-area-big">
        <FillNumber
          top={moneyShown && view.over ? words.overPlan : words.leftToSpend}
          text={money(view.bigMinor)}
          level={view.level}
          tone={view.tone}
          sub={sub}
          figure={planFigure(view.over ? words.overPlan : words.leftToSpend)}
        />
      </div>
      <div className="nlm-area-rails">
        <h2 className="nlm-side-title">{words.sideTitle}</h2>
        <MonthRails view={view} moneyShown={moneyShown} />
      </div>
      {view.cash ? (
        <div className="nlm-area-cash">
          <div className="nlm-cash" data-cash-account={view.cash.accountName}>
            <span className="nlm-cash-main">
              <span className="nlm-cash-line">{moneyShown ? words.cashLine(view.cash.accountName, exact(view.cash.balanceMinor)) : words.cashLineHidden(view.cash.accountName)}</span>
              <span className="nlm-cash-sub">{words.cashSub(view.cash.payments.join(", "), view.cash.firstShortDate)}</span>
            </span>
            {moneyShown ? <span className="nlm-cash-short money-short">{words.cashShort(exact(view.cash.shortMinor))}</span> : null}
          </div>
        </div>
      ) : null}
      <div className="nlm-area-cats" id="month-plan" tabIndex={-1}>
        {categoryRows.length ? <TypeBars rows={categoryRows} moneyShown={moneyShown} label={words.categoriesLabel} /> : <p className="nlm-note">{words.noCategories}</p>}
        {view.otherCategories.length ? (
          <p className="nlm-others">
            <span className="nlm-others-label">{words.notInPlan}</span>{" "}
            {view.otherCategories.map((line, index) => (
              <span key={line.name} className="nlm-other">{index ? " · " : ""}{line.name} {exact(line.spentMinor)}</span>
            ))}
          </p>
        ) : null}
        {view.billsOverMinor ? <p className="nlm-bills-over money-short" data-bills-over="">{words.billsOver(exact(view.billsOverMinor))}</p> : null}
      </div>
      <div className="nlm-area-pace">
        {view.pace ? <PaceLine pace={view.pace} planMinor={view.pacePlanMinor} money={(minor) => moneyText(minor, true, { exact: true })} hidden={!moneyShown} showBar /> : null}
      </div>
      <div className="nlm-area-links">
        <Links onChangePlan={onChangePlan} onOpenFullPlan={onOpenFullPlan} />
      </div>
    </div>
  );
}

function MonthEndScreen({ plan, moneyShown, onChangePlan, onOpenFullPlan }) {
  const words = copy.end;
  const end = buildMonthEnd(plan, { moneyShown });
  if (!end) {
    // Just set up, before the plan is read again.
    return <div className="nlm-main"><p className="nlm-note">{copy.loading}</p></div>;
  }
  const money = (minor) => moneyText(minor, moneyShown);
  // A figure that is not the big number keeps its cents ("$12.60", "+$0.40").
  const exact = (minor) => moneyText(minor, moneyShown, { exact: true });
  const rows = end.categories.map((line) => ({
    name: line.name,
    fill: line.fill,
    over: line.over,
    right: moneyShown && line.over ? words.overBy(exact(line.overMinor)) : words.under(exact(line.underMinor)),
    rightSub: !moneyShown ? "" : line.over ? words.overOf(exact(line.plannedMinor)) : words.underOf(exact(line.plannedMinor)),
    figure: planFigure(line.name)
  }));
  const spent = [...end.categories].filter((line) => line.spentMinor > 0).sort((left, right) => right.spentMinor - left.spentMinor);
  return (
    <div className="nlm-grid is-end">
      <div className="nlm-area-big">
        <FillNumber
          top={moneyShown && end.over ? words.over : words.kept}
          text={money(end.bigMinor)}
          level={end.level}
          tone={end.tone}
          sub={moneyShown ? words.sub(money(end.planMinor)) : ""}
          figure={planFigure(moneyShown && end.over ? words.over : words.kept)}
        />
      </div>
      <div className="nlm-area-cats" id="month-plan" tabIndex={-1}>
        {rows.length ? <TypeBars rows={rows} moneyShown={moneyShown} label={copy.month.categoriesLabel} /> : null}
      </div>
      <aside className="nlm-area-side" aria-label={words.sideTitle(plan.month)}>
        <h2 className="nlm-side-title">{words.sideTitle(plan.month)}</h2>
        <ul className="nlm-side-rows">
          {spent.map((line) => (
            <li key={line.name}><span>{line.name}</span><b>{exact(line.spentMinor)}</b></li>
          ))}
        </ul>
      </aside>
      <div className="nlm-area-links">
        <Links onChangePlan={onChangePlan} onOpenFullPlan={onOpenFullPlan} />
      </div>
    </div>
  );
}

