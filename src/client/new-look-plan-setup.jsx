import { useMemo, useState } from "react";

import { newLookMonthCopy } from "./copy/new-look-month-copy";
import { TypeBars, WordSplit, moneyText } from "./new-look-month-parts";
import { saveFunding, savePlanChanges } from "./new-look-plan-data";
import { advanceOnEnter, amountFieldProps, finishOnEnter } from "./field-keys";
import {
  asideTotals,
  buildFundingChoices,
  buildPlanChanges,
  buildPlanLines,
  chosenFundingMinor,
  fillWithUsual,
  fundingRequest,
  fundingStepAction,
  parseTypedAmount,
  withSavedLines
} from "./new-look-plan-model";

const copy = newLookMonthCopy;
const words = copy.setup;

// "4400" for 440,000 minor; cents only when there are any.
const dollarsText = (minor) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2));

/**
 * The plan setup (owner-approved mocks planStart, planType, planAside,
 * planSplit; DOMAIN.md "Month Spend Plan"): 1 of 3, what the month can
 * spend (salaries, what usually comes in, last month's income, or a typed
 * amount), saved through POST /api/month-plan/funding; 2 of 3, set aside
 * first (bills, saving, investing); 3 of 3, split what's left between the
 * everyday categories, each with its usual. Steps 2 and 3 save the lines
 * through POST /api/month-plan/apply-changes (all-or-nothing). Every step
 * has Back (step 1's goes back to the month when there is one to show);
 * nothing is saved without the person's Next or Done.
 */
export function PlanSetup({ plan, planSections, viewId, scope, ownerName, moneyShown, refresh, onPlanLinesSaved, canLeave, onLeave, onDone }) {
  const [step, setStep] = useState(1);
  const choices = useMemo(() => buildFundingChoices(plan), [plan]);
  const [basis, setBasis] = useState(choices.selected);
  const [typedText, setTypedText] = useState(choices.typedMinor !== null && choices.selected === "typed" ? dollarsText(choices.typedMinor) : "");
  // What step 1 saved on this visit, until the plan is read again.
  const [savedFunding, setSavedFunding] = useState(/** @type {{ basis: string, amountMinor: number } | null} */ (null));
  // The lines saved on this visit (key → amount), until the plan is read again.
  const [savedLines, setSavedLines] = useState(/** @type {Record<string, number>} */ ({}));
  const [texts, setTexts] = useState(/** @type {Record<string, string>} */ ({}));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lines = useMemo(() => {
    const read = buildPlanLines({ plan, planSections, viewId, scope });
    return { aside: withSavedLines(read.aside, savedLines), categories: withSavedLines(read.categories, savedLines) };
  }, [plan, planSections, viewId, scope, savedLines]);
  const money = (minor) => moneyText(minor, moneyShown);

  // The amounts held on the page: typed text that reads as an amount.
  /** @type {Record<string, number>} */
  const held = {};
  const invalid = new Set();
  for (const [key, text] of Object.entries(texts)) {
    const minor = text.trim() === "" ? 0 : parseTypedAmount(text);
    if (minor === null) invalid.add(key);
    else held[key] = minor;
  }
  const fundingPlan = savedFunding && plan.funding?.amountMinor !== savedFunding.amountMinor
    ? { ...plan, funding: { source: savedFunding.basis, amountMinor: savedFunding.amountMinor } }
    : plan;
  const aside = asideTotals(fundingPlan, lines.aside, held);
  const givenMinor = lines.categories.reduce((sum, line) => sum + (held[line.key] ?? line.savedMinor), 0);
  const leftToSplitMinor = aside.leftToSpendMinor - givenMinor;

  const move = (next) => {
    setMessage("");
    setStep(next);
  };

  const stepOne = (choiceBasis) => fundingStepAction({ plan, choices, basis: choiceBasis, typedText, savedFunding, moneyShown });

  async function saveStepOne() {
    const action = stepOne(basis);
    if (action.kind === "invalid") {
      setMessage(words.typedInvalid);
      return;
    }
    // Money hidden: Next is off; nothing the person cannot see is saved.
    if (action.kind === "hidden") return;
    if (action.kind === "move") {
      move(2);
      return;
    }
    const { amountMinor } = action;
    setBusy(true);
    setMessage("");
    const outcome = await saveFunding(fundingRequest(plan, basis, amountMinor));
    setBusy(false);
    if (outcome.kind === "saved") {
      setSavedFunding({ basis, amountMinor });
      move(2);
      void refresh();
      return;
    }
    if (outcome.kind === "changed") {
      // What the option stands for changed: read again so its new amount shows.
      setMessage(outcome.message || copy.errors.changed);
      await refresh();
      return;
    }
    setMessage(outcome.message || (outcome.kind === "unavailable" ? copy.errors.unavailable : copy.errors.failed));
  }

  async function saveLines(stepLines, after) {
    if (stepLines.some((line) => invalid.has(line.key))) {
      setMessage(words.typedInvalid);
      return;
    }
    const changes = buildPlanChanges(stepLines, held, { ownerName });
    if (!changes.length) {
      after();
      return;
    }
    setBusy(true);
    setMessage("");
    const outcome = await savePlanChanges(plan.month, changes);
    setBusy(false);
    if (outcome.kind === "saved") {
      // The saved lines are what the page holds now; the reads catch up.
      const saved = {};
      for (const line of stepLines) {
        if (line.editable && held[line.key] !== undefined && held[line.key] !== line.savedMinor) saved[line.key] = held[line.key];
      }
      setSavedLines((current) => ({ ...current, ...saved }));
      onPlanLinesSaved?.();
      void refresh();
      after();
      return;
    }
    if (outcome.kind === "changed") {
      setMessage(copy.errors.changed);
      onPlanLinesSaved?.();
      await refresh();
      return;
    }
    setMessage(outcome.message || (outcome.kind === "unavailable" ? copy.errors.unavailable : copy.errors.failed));
  }

  const lineText = (line) => (texts[line.key] !== undefined ? texts[line.key] : line.savedMinor ? dollarsText(line.savedMinor) : "");
  const setLine = (key, text) => setTexts((current) => ({ ...current, [key]: text }));

  const header = (index, title) => (
    <div className="nlm-step-head">
      <span className="nlm-step-of">{words.step(index)}</span>
      <h2 className="nlm-step-title">{title}</h2>
    </div>
  );
  const status = message ? <p className="nlm-message" role="alert">{message}</p> : null;

  if (step === 1) {
    const amountMinor = chosenFundingMinor(choices, basis, typedText);
    const salaries = choices.choices.find((choice) => choice.basis === "salaries");
    const typedMinor = parseTypedAmount(typedText);
    const typedAgainst = basis === "typed" && typedMinor !== null && salaries?.available && typedMinor !== salaries.amountMinor && moneyShown
      ? words.typedAgainst(money(Math.abs(salaries.amountMinor - typedMinor)), typedMinor < salaries.amountMinor, money(salaries.amountMinor))
      : "";
    const chipText = (choice) => {
      if (choice.basis === "current") return words.current(money(choice.amountMinor));
      if (choice.basis === "salaries") return words.salaries(money(choice.amountMinor));
      if (choice.basis === "usual") return words.usual(money(choice.amountMinor));
      if (choice.basis === "last_month") return choice.available ? words.lastMonth(money(choice.amountMinor)) : words.lastMonthLater;
      return words.typed;
    };
    const shownChoices = choices.choices.filter((choice) => choice.available || choice.basis === "last_month");
    // With money hidden only an option that saves nothing can be chosen.
    const blockedHidden = (choiceBasis) => !moneyShown && stepOne(choiceBasis).kind === "hidden";
    const nextBlocked = blockedHidden(basis);
    return (
      <div className="nlm-grid is-setup" data-setup-step="1">
        <div className="nlm-area-main">
          {header(1, words.fundingTitle(plan.month))}
          {basis === "typed" ? (
            <label className="nlm-field">
              <span className="nl-fill-top">{words.typeField(plan.month)}</span>
              <span className="nlm-field-row">
                <span className="nlm-field-dollar" aria-hidden="true">$</span>
                <input
                  className="nlm-field-input"
                  data-funding-typed=""
                  {...amountFieldProps("done")}
                  onKeyDown={finishOnEnter}
                  autoFocus
                  disabled={!moneyShown}
                  value={moneyShown ? typedText : ""}
                  placeholder={moneyShown ? "0" : "••••"}
                  onChange={(event) => setTypedText(event.target.value)}
                />
              </span>
            </label>
          ) : (
            <div className="nlm-field">
              <span className="nl-fill-top">{words.fundingField(plan.month)}</span>
              <span className="nlm-field-row">
                <span className="nlm-field-value" data-funding-amount="">{amountMinor === null ? "" : money(amountMinor)}</span>
                {moneyShown ? (
                  <button type="button" className="nlm-link" data-funding-type="" onClick={() => { setBasis("typed"); setTypedText(amountMinor ? dollarsText(amountMinor) : ""); setMessage(""); }}>{words.typeHint}</button>
                ) : null}
              </span>
            </div>
          )}
          <div className="nlm-chips" role="group" aria-label={words.baseOn}>
            <span className="nlm-chips-label">{words.baseOn}</span>
            {shownChoices.map((choice) => (
              <button
                key={choice.basis}
                type="button"
                className="nlm-chip"
                data-funding-basis={choice.basis}
                aria-pressed={basis === choice.basis}
                disabled={!choice.available || (choice.basis === "typed" && !moneyShown) || (choice.basis !== basis && blockedHidden(choice.basis))}
                onClick={() => { setBasis(choice.basis); setMessage(""); }}
              >
                {chipText(choice)}
              </button>
            ))}
          </div>
          {basis === "salaries" && choices.people.length ? <SalaryRows people={choices.people} fundedBy={choices.fundedBy} money={money} /> : null}
          {typedAgainst ? <p className="nlm-note is-plan">{typedAgainst}</p> : null}
          <p className="nlm-note">{words.fundedBy(plan.month, choices.fundedBy)}</p>
          {!moneyShown && shownChoices.some((choice) => choice.available && blockedHidden(choice.basis)) ? (
            <p className="nlm-note" data-funding-hidden="">{words.hiddenNoSave(plan.month)}</p>
          ) : null}
          {status}
          <StepActions busy={busy} onBack={canLeave ? onLeave : null} onNext={() => void saveStepOne()} nextLabel={words.next} nextDisabled={amountMinor === null || nextBlocked} />
        </div>
        <aside className="nlm-area-side">
          {basis === "typed" && salaries?.available ? (
            <>
              <h3 className="nlm-side-title">{words.sideSalariesTitle}</h3>
              <SalaryRows people={choices.people} fundedBy={choices.fundedBy} money={money} together={salaries.amountMinor} />
            </>
          ) : (
            <>
              <h3 className="nlm-side-title">{words.sideNextTitle}</h3>
              <AsideWords totals={asideTotals({ ...plan, funding: { source: basis, amountMinor: amountMinor ?? 0 } }, lines.aside, held)} money={money} moneyShown={moneyShown} />
              <p className="nlm-note">{words.sideNextNote}</p>
            </>
          )}
        </aside>
      </div>
    );
  }

  if (step === 2) {
    return (
      <div className="nlm-grid is-setup" data-setup-step="2">
        <div className="nlm-area-main">
          {header(2, words.asideTitle)}
          <AsideWords totals={aside} money={money} moneyShown={moneyShown} />
          {lines.aside.length ? (
            <ul className="nlm-lines" aria-label={words.asideTitle}>
              {lines.aside.map((line) => (
                <AmountLine
                  key={line.key}
                  line={line}
                  name={line.label}
                  sub={[{ bill: words.bills, save: words.saving, invest: words.investing }[line.job], line.dueDate ? words.due(line.dueDate) : ""].filter(Boolean).join(" · ")}
                  text={lineText(line)}
                  invalid={invalid.has(line.key)}
                  moneyShown={moneyShown}
                  money={money}
                  onChange={(text) => setLine(line.key, text)}
                />
              ))}
            </ul>
          ) : <p className="nlm-note">{words.noAside}</p>}
          <p className="nlm-note">{words.asideNote}</p>
          {status}
          <StepActions busy={busy} onBack={() => move(1)} onNext={() => void saveLines(lines.aside, () => move(3))} nextLabel={words.next} />
        </div>
        <aside className="nlm-area-side">
          <h3 className="nlm-side-title">{words.sideSplitTitle(money(aside.leftToSpendMinor))}</h3>
          <CategoryWords lines={lines.categories} held={held} leftMinor={leftToSplitMinor} totalMinor={aside.leftToSpendMinor} money={money} moneyShown={moneyShown} />
        </aside>
      </div>
    );
  }

  const usualRows = lines.categories.map((line) => {
    const given = held[line.key] ?? line.savedMinor;
    return {
      name: line.name,
      // The usual against what the category is given: over (rose) when it
      // is given less than it usually takes.
      fill: !moneyShown ? 0 : given > 0 ? Math.min(1, line.usualMinor / given) : line.usualMinor > 0 ? 1 : 0,
      over: moneyShown && line.usualMinor > given,
      right: line.usualMinor > 0 ? money(line.usualMinor) : words.noUsual,
      rightSub: moneyShown ? words.givenOf(money(given)) : ""
    };
  });
  return (
    <div className="nlm-grid is-setup" data-setup-step="3">
      <div className="nlm-area-main">
        {header(3, words.splitTitle(money(aside.leftToSpendMinor)))}
        <CategoryWords lines={lines.categories} held={held} leftMinor={leftToSplitMinor} totalMinor={aside.leftToSpendMinor} money={money} moneyShown={moneyShown} />
        <ul className="nlm-lines" aria-label={words.splitTitle(money(aside.leftToSpendMinor))}>
          {lines.categories.map((line) => (
            <AmountLine
              key={line.key}
              line={line}
              name={line.name}
              sub={line.usualMinor > 0 ? words.usualOf(money(line.usualMinor)) : words.noUsual}
              text={lineText(line)}
              invalid={invalid.has(line.key)}
              moneyShown={moneyShown}
              money={money}
              onChange={(text) => setLine(line.key, text)}
            />
          ))}
        </ul>
        {status}
        <StepActions
          busy={busy}
          onBack={() => move(2)}
          onNext={() => void saveLines(lines.categories, onDone)}
          nextLabel={words.done}
          extra={moneyShown && lines.categories.some((line) => line.editable && line.usualMinor > 0) ? (
            <button
              type="button"
              className="nlm-secondary"
              data-setup-action="fill-usual"
              onClick={() => {
                const next = fillWithUsual(lines.categories, held);
                setTexts((current) => {
                  const updated = { ...current };
                  for (const line of lines.categories) {
                    if (next[line.key] !== undefined && next[line.key] !== held[line.key]) updated[line.key] = dollarsText(next[line.key]);
                  }
                  return updated;
                });
              }}
            >
              {words.fillUsual}
            </button>
          ) : null}
        />
      </div>
      <aside className="nlm-area-side">
        <h3 className="nlm-side-title">{words.sideUsualTitle} <span className="nlm-side-right">{words.sideUsualRight}</span></h3>
        <TypeBars rows={usualRows} moneyShown={moneyShown} label={words.sideUsualTitle} />
        <p className="nlm-note">{words.sideUsualNote}</p>
      </aside>
    </div>
  );
}

function SalaryRows({ people, fundedBy, money, together = null }) {
  return (
    <ul className="nlm-salaries">
      {people.map((person) => {
        const sub = person.status === "arrived" && person.date
          ? words.salaryArrived(person.date, person.matchedLastThree)
          : person.status === "due" && person.usualDay
            ? words.salaryDue(person.usualDay)
            : person.status === "missing" ? words.salaryMissing(fundedBy) : words.salaryNone;
        return (
          <li key={person.personId || person.name} className="nlm-salary" data-salary-person={person.name} data-salary-status={person.status} data-salary-matched={person.matchedLastThree || undefined}>
            <span className="nlm-line-text">
              <span className="nlm-line-name">{words.salaryName(person.name)}</span>
              <span className="nlm-line-sub">{sub}</span>
              {person.extraMinor > 0 ? <span className="nlm-line-sub" data-salary-extra="">{words.salaryExtra(money(person.extraMinor))}</span> : null}
            </span>
            <b className="nlm-line-amount">{person.status === "arrived" ? money(person.amountMinor) : ""}</b>
          </li>
        );
      })}
      {together !== null ? (
        <li className="nlm-salary is-total"><span className="nlm-line-name">{words.together}</span><b className="nlm-line-amount">{money(together)}</b></li>
      ) : null}
    </ul>
  );
}

function AsideWords({ totals, money, moneyShown }) {
  const items = [
    { key: "bill", name: words.bills, amountMinor: totals.billsMinor },
    { key: "save", name: words.saving, amountMinor: totals.savingMinor },
    { key: "invest", name: words.investing, amountMinor: totals.investingMinor }
  ].filter((item) => item.amountMinor > 0).map((item) => ({ ...item, amountText: moneyShown ? money(item.amountMinor) : "" }));
  const state = !moneyShown ? "hidden" : totals.leftToSpendMinor < 0 ? "over" : totals.leftToSpendMinor === 0 ? "none" : "free";
  return <WordSplit top={words.asideTop} bigText={money(Math.abs(totals.leftToSpendMinor))} state={state} items={items} totalMinor={Math.max(totals.fundingMinor, totals.totalMinor, 1)} />;
}

function CategoryWords({ lines, held, leftMinor, totalMinor, money, moneyShown }) {
  const items = lines
    .map((line) => ({ key: line.key, name: line.name, amountMinor: held[line.key] ?? line.savedMinor }))
    .filter((item) => item.amountMinor > 0)
    .map((item) => ({ ...item, amountText: moneyShown ? money(item.amountMinor) : "" }));
  const state = !moneyShown ? "hidden" : leftMinor < 0 ? "over" : leftMinor === 0 ? "none" : "free";
  return <WordSplit top={leftMinor < 0 && moneyShown ? words.splitTopOver : words.splitTop} bigText={money(Math.abs(leftMinor))} state={state} items={items} totalMinor={Math.max(totalMinor, 1)} />;
}

function AmountLine({ line, name, sub, text, invalid, moneyShown, money, onChange }) {
  const reason = line.editable ? "" : ({ shared: words.readOnlyShared, new: words.noNewHere, household: words.readOnlyHousehold, added: words.justAdded }[line.reason] ?? words.readOnlyMany);
  return (
    <li className="nlm-line" data-line={name} data-line-new={line.isNew || undefined} data-line-editable={line.editable || undefined}>
      <span className="nlm-line-text">
        <span className="nlm-line-name">{name}{line.isNew ? <span className="nlm-line-tag"> · {words.newLine}</span> : null}</span>
        <span className="nlm-line-sub">{sub}</span>
        {reason ? <span className="nlm-line-sub" data-line-reason={line.reason}>{reason}</span> : null}
      </span>
      {line.editable && moneyShown ? (
        <span className="nlm-amount-wrap" data-invalid={invalid || undefined}>
          <span aria-hidden="true">$</span>
          <input
            className="nlm-amount"
            {...amountFieldProps("next")}
            // Return goes on to the next line's amount (the last one finishes).
            onKeyDown={(event) => advanceOnEnter(event, { scopeSelector: ".nlm-grid", selector: "input.nlm-amount" })}
            aria-label={words.amountLabel(name)}
            aria-invalid={invalid || undefined}
            value={text}
            placeholder="0"
            // Clear of the ask field and the word bar fixed at the foot.
            onFocus={(event) => event.currentTarget.scrollIntoView?.({ block: "center" })}
            onChange={(event) => onChange(event.target.value)}
          />
        </span>
      ) : (
        <b className="nlm-line-amount">{line.isNew ? "" : money(line.savedMinor)}</b>
      )}
    </li>
  );
}

function StepActions({ busy, onBack, onNext, nextLabel, nextDisabled = false, extra = null }) {
  return (
    <div className="nlm-actions">
      {onBack ? <button type="button" className="nlm-secondary" data-setup-action="back" disabled={busy} onClick={onBack}>{words.back}</button> : null}
      {extra}
      <button type="button" className="nlm-primary" data-setup-action="next" disabled={busy || nextDisabled} onClick={onNext}>{busy ? words.savingNow : nextLabel}</button>
    </div>
  );
}
