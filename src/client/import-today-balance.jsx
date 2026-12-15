import { useState } from "react";

import { compareTodayBalance, buildEntriesSinceHref, statementDayLabel } from "./import-today-balance-model";
import { moneyToneClass } from "./money-tone-class";
import { importMessages } from "./copy/en-SG-imports";
import { money } from "./formatters";

// "Today, against your bank app": one account's field for the balance its
// bank app shows now, and whether the app's balance today matches it
// (DOMAIN.md "Today's Balance"). The figure lives in this field's state
// only: never saved, sent, put in the URL or kept on the device. With
// money hidden the field shows dots (inputmode decimal) and the sums show
// as hidden money.
export function TodayBalanceCell({ check, today, viewId = "household" }) {
  const [typedText, setTypedText] = useState("");
  const result = compareTodayBalance({ kind: check.kind, todayBalanceMinor: check.todayBalanceMinor, typedText });
  const sinceDate = check.latestStatementEndDate;
  const sinceLabel = sinceDate ? statementDayLabel(sinceDate, today) : "";
  const entriesHref = result && !result.matches
    ? buildEntriesSinceHref({ accountId: check.accountId, sinceDate, today, viewId })
    : null;

  return (
    <div className="import-today-balance">
      {/* The column's heading, shown above the field where the columns stack (a phone). */}
      <span className="import-today-balance-label" aria-hidden="true">{importMessages.accountCheckColumnToday}</span>
      <div className="import-today-balance-line">
        <input
          className="import-today-balance-input"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder={importMessages.todayBalancePlaceholder}
          aria-label={importMessages.todayBalanceFieldLabel(check.accountName)}
          value={typedText}
          onChange={(event) => setTypedText(event.target.value)}
        />
        {result ? (
          <span className={`import-today-balance-chip ${moneyToneClass(result.tone, "soft")}`}>
            {result.matches ? importMessages.todayBalanceMatches : importMessages.todayBalanceOffBy(money(result.offByMinor))}
          </span>
        ) : !typedText.trim() ? (
          <span className="import-today-balance-hint">{importMessages.todayBalanceHint}</span>
        ) : null}
      </div>
      {result && !result.matches ? (
        <p className="import-today-balance-why">
          {sinceDate
            ? importMessages.todayBalanceSince(sinceLabel, money(result.appBalanceMinor))
            : importMessages.todayBalanceSinceOpening(money(result.appBalanceMinor))}
          {entriesHref ? (
            <>
              {" "}
              <a className="settings-text-link" href={entriesHref}>{importMessages.todayBalanceSeeEntries(sinceLabel)}</a>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
