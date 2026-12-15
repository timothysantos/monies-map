import { CheckCircle2, CircleAlert } from "lucide-react";

import { todayInAppTimeZone } from "../lib/app-calendar";
import { DeleteRowButton } from "./delete-row-button";
import { countMissingStatements, describeStatementSchedule } from "./import-account-check-model";
import { MetaChip } from "./ui/lead-support-detail";
import { describeStatementDifference } from "./statement-difference-model";
import { getPersonColourVars } from "./person-colour";
import { moneyToneClass } from "./money-tone-class";
import { importMessages } from "./copy/en-SG-imports";
import { statementDifferenceMessages } from "./copy/en-SG-statement-difference";
import { messages } from "./copy/en-SG";
import { formatDateOnly, formatMonthLabel } from "./formatters";
import "./import-account-check.css";

// One line per bank or card account: the latest statement saved, whether it
// balances (and what explains it when it does not), how far the entries go
// and which statements are missing (between saved ones, or since the latest)
// or when the next is expected. Open while anything needs a look; one
// summary line once every account balances.
export function ImportAccountCheck({ checks = [], onRemoveEntry = undefined, today = todayInAppTimeZone() }) {
  if (!checks.length) {
    return null;
  }
  const lines = checks.map((check) => ({
    check,
    line: check.balance === "no_statement" ? null : describeStatementDifference(check),
    schedule: describeStatementSchedule(check, today)
  }));
  const missingCount = countMissingStatements(checks, today);
  const balancedCount = lines.filter(({ line }) => line?.tone === "in").length;
  const needsLook = lines.some(({ check, line }) => line?.tone === "short" || check.missingStatementMonths.length > 0);

  return (
    <details className="import-account-check" open={needsLook}>
      <summary>
        {needsLook
          ? <CircleAlert size={16} aria-hidden="true" />
          : <CheckCircle2 size={16} aria-hidden="true" />}
        <strong>{importMessages.accountCheckTitle}</strong>
        <span>
          {importMessages.accountCheckSummary(balancedCount, checks.length)}
          {missingCount ? ` ${importMessages.accountCheckMissingTotal(missingCount)}` : null}
        </span>
      </summary>
      <ul className="import-account-check-list">
        {lines.map(({ check, line, schedule }) => (
          <li
            key={check.accountId}
            className="import-account-check-row"
            style={getPersonColourVars(check.ownerPersonId ?? check.ownerLabel)}
            data-balance={check.balance}
            data-account-id={check.accountId}
          >
            <strong className="import-account-check-name">
              {messages.common.triplet(check.accountName, check.ownerLabel)}
            </strong>
            <span className="import-account-check-statement">
              {check.latestStatementEndDate
                ? importMessages.accountCheckStatementTo(formatDateOnly(check.latestStatementEndDate))
                : check.latestStatementMonth
                  ? importMessages.accountCheckStatementMonth(formatMonthLabel(check.latestStatementMonth))
                  : importMessages.accountCheckNoStatement}
            </span>
            <span className={`import-account-check-balance ${line ? moneyToneClass(line.tone) : ""}`}>
              {line ? line.headline : importMessages.accountCheckNothingToCompare}
            </span>
            <span className="import-account-check-entries">
              {check.latestEntryDate
                ? importMessages.accountCheckEntriesTo(formatDateOnly(check.latestEntryDate))
                : importMessages.accountCheckNoEntries}
            </span>
            {schedule ? (
              <div className="import-account-check-statements">
                {schedule.chip ? (
                  <MetaChip tone={schedule.chip.tone}>{importMessages.accountCheckMissingChip(schedule.chip.count)}</MetaChip>
                ) : null}
                {schedule.lines.map(({ kind, text }) => <p key={text} className={`is-${kind}`}>{text}</p>)}
              </div>
            ) : null}
            {line?.details.length || (!schedule && check.missingStatementMonths.length) ? (
              <div className="import-account-check-detail">
                {line?.details.map((detail) => <p key={detail}>{detail}</p>)}
                {line?.removableEntry && onRemoveEntry ? (
                  <DeleteRowButton
                    label={line.removableEntry.label}
                    triggerLabel={statementDifferenceMessages.removeEntry}
                    confirmLabel={statementDifferenceMessages.removeEntryConfirm}
                    prompt={statementDifferenceMessages.removeEntryPrompt(line.removableEntry.label)}
                    buttonClassName="import-account-check-remove"
                    onConfirm={() => onRemoveEntry(line.removableEntry)}
                  >
                    {statementDifferenceMessages.removeEntry}
                  </DeleteRowButton>
                ) : null}
                {!schedule && check.missingStatementMonths.length ? (
                  <p>{importMessages.accountCheckMissing(check.missingStatementMonths.map(formatMonthLabel))}</p>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
