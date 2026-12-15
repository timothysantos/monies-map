import { formatAccountSelectLabel } from "./account-display";
import { describeFileAccounts } from "./import-account-memory-model";
import { describeIntakeSource } from "./import-intake-model";
import { importMessages } from "./copy/en-SG-imports";

// Friction fix 1 on a queued file's row: where its accounts go. A file that
// goes where the same kind went last time says so ("✓ remembered", with
// Change, which opens its review at the account choice); a file that names
// its accounts by name shows them; a file that needs an account says so
// once, in butter, and its Review button reads "Choose account".

/** The row's state for its class and its button, or null. */
export function queueRowAccounts(resolutions) {
  return describeFileAccounts(resolutions);
}

export function ImportQueueAccountLine({ item, kindLabel, resolutions, accounts = [], onChangeAccount }) {
  const described = describeFileAccounts(resolutions);
  if (!described) {
    return null;
  }
  if (described.state === "needs_choice") {
    const source = describeIntakeSource(item);
    const isCard = source.kind === "card_statement" || source.kind === "card_activity";
    return <span className="import-intake-ask-account">{importMessages.queueAskAccount(kindLabel, described.last4, isCard)}</span>;
  }
  const names = described.accountIds
    .map((accountId) => accounts.find((account) => account.id === accountId))
    .filter(Boolean)
    .map((account) => formatAccountSelectLabel(account));
  if (!names.length) {
    return null;
  }
  return (
    <span className="import-intake-accounts">
      <span className="import-intake-accounts-text">
        {kindLabel} {importMessages.queueAccountArrow}{" "}
        {names.map((name, index) => (
          <span key={name}>
            {index > 0 ? ` ${importMessages.queueAccountJoin} ` : null}
            <b>{name}</b>
          </span>
        ))}
      </span>
      {described.state === "remembered" ? (
        <>
          <span className="import-intake-remembered">{importMessages.queueRemembered}</span>
          <button type="button" className="subtle-action import-intake-change" onClick={() => onChangeAccount(item)}>
            {importMessages.queueChangeAccount}
          </button>
        </>
      ) : null}
    </span>
  );
}
