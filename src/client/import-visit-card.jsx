import { importMessages } from "./copy/en-SG-imports";
import { formatDateOnly, money } from "./formatters";
import { useMoneyPrivacy } from "./money-privacy";
import { moneyToneClass } from "./money-tone-class";
import { APP_TIME_ZONE } from "./app-dates";
import { shortMonthText } from "../lib/short-month";
import "./import-bring-files.css";

// Friction fix 2: after the last file of a visit with two or more saved,
// one card for the whole visit instead of the last file's Done card. The
// sky head says how many files were saved and when, and what they did;
// a table gives each account's entries added, entries confirmed and how
// its statement closed; the list names what is left, each with the file it
// came from and the place to fix it. Built by import-visit-model.js.
export function ImportVisitCard({ summary, onLookAt, onRecentImports, onDone }) {
  // Re-render when money is revealed or hidden.
  useMoneyPrivacy();
  const left = summary.items.length;
  return (
    <section className="import-visit" aria-label={importMessages.visitTitle(summary.fileCount)}>
      <div className="import-visit-head">
        <div className="import-visit-title">
          <h3>{importMessages.visitTitle(summary.fileCount)}</h3>
          {summary.committedAt ? <span className="import-visit-time">{formatVisitTime(summary.committedAt)}</span> : null}
        </div>
        <p>{importMessages.visitTotals({ added: summary.added, confirmed: summary.confirmed, left })}</p>
      </div>

      <div className="import-visit-table" role="table" aria-label={importMessages.visitTableLabel}>
        <div className="import-visit-row is-head" role="row">
          <span role="columnheader">{importMessages.visitColumnAccount}</span>
          <span role="columnheader">{importMessages.visitColumnAdded}</span>
          <span role="columnheader">{importMessages.visitColumnConfirmed}</span>
          <span role="columnheader">{importMessages.visitColumnStatement}</span>
        </div>
        {summary.accountRows.map((row) => (
          <div key={row.accountId || row.label} className="import-visit-row" role="row">
            <b role="cell" className="import-visit-account">{row.label}</b>
            <span role="cell" data-label={importMessages.visitColumnAdded}>{row.added}</span>
            <span role="cell" data-label={importMessages.visitColumnConfirmed}>{row.confirmed}</span>
            <StatementCell statement={row.statement} />
          </div>
        ))}
      </div>

      <div className="import-visit-left">
        {left ? <h4>{importMessages.visitLeftTitle(left, summary.fileCount)}</h4> : null}
        {summary.items.map((item) => (
          <div key={item.id} className="import-visit-item">
            <span className="import-visit-file-chip">{item.fileLabel}</span>
            <span className="import-visit-item-text">
              {item.kind === "statement_off" ? importMessages.visitStatementOff(item.accountName, money(item.amountMinor)) : item.text}
            </span>
            <button type="button" className="import-outline-button" onClick={() => onLookAt(item)}>
              {importMessages.visitLookAtIt}
            </button>
          </div>
        ))}
        <div className="import-visit-foot">
          {summary.skipped.length ? <span className="import-visit-skipped">{importMessages.visitSkipped(summary.skipped)}</span> : <span />}
          <div className="import-visit-actions">
            <button type="button" className="subtle-action" onClick={onRecentImports}>{importMessages.visitRecentImports}</button>
            <button type="button" className="import-commit-button" onClick={onDone}>{importMessages.visitDone}</button>
          </div>
        </div>
      </div>
    </section>
  );
}

function StatementCell({ statement }) {
  if (statement.kind === "adds_up") {
    return <span role="cell" className={`import-visit-statement ${moneyToneClass("in")}`}>{importMessages.visitAddsUpTo(formatDateOnly(statement.endDate))}</span>;
  }
  if (statement.kind === "off") {
    return <span role="cell" className={`import-visit-statement ${moneyToneClass("short")}`}>{importMessages.visitOffBy(money(statement.amountMinor))}</span>;
  }
  return <span role="cell" className="import-visit-statement is-quiet">{importMessages.visitActivityOnly}</span>;
}

// "15 Dec, 9:42 pm" in Singapore time.
function formatVisitTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-SG", {
    timeZone: APP_TIME_ZONE,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return shortMonthText(`${parts.day} ${parts.month}, ${parts.hour}:${parts.minute} ${String(parts.dayPeriod ?? "").toLowerCase()}`);
}
