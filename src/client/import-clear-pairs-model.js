// Card payments at import (docs/flows/imports-flow.md, "Card payments at
// import"): the rows of this file the preview matched, with Check my books'
// clear-pair rule, to the other side of a transfer already in the books
// (`transferMatch.basis === "clear_pair"`). Pure: the strip line, the ticked
// list, the commit bar's count, the row line and the Done card's lines are
// all read from the preview rows here, so they never disagree. A pair is
// ticked unless the person unticked it (`transferMatchDeclined`).
import { importMessages } from "./copy/en-SG-imports";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "3 Nov": the pair list's short day.
function shortDay(isoDate) {
  const [, month, day] = String(isoDate ?? "").split("-").map(Number);
  return month && day ? `${day} ${MONTHS[month - 1]}` : String(isoDate ?? "");
}

function daysApart(left, right) {
  return Math.abs(Math.round((Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) / 86_400_000));
}

/** The rows offered as a clear pair: new rows this commit saves, matched by the rule. */
export function clearPairRows(previewRows = []) {
  return previewRows.filter((row) => (
    row.transferMatch?.basis === "clear_pair"
    && row.commitStatus === "included"
    && !row.reconciliationTargetTransactionId
  ));
}

/** Whether a row will be linked by the commit. */
export function willLinkClearPair(row) {
  return row?.transferMatch?.basis === "clear_pair" && !row.transferMatchDeclined && row.commitStatus === "included" && !row.reconciliationTargetTransactionId;
}

/** "5 pairs will link" for the commit bar, or "" when none is ticked. */
export function describeClearPairsCommit(previewRows) {
  const count = clearPairRows(previewRows).filter(willLinkClearPair).length;
  return count ? importMessages.clearPairsWillLink(count) : "";
}

/** "links to Everyday account" on a row that will be linked, or "". */
export function describeClearPairRowLink(row) {
  return willLinkClearPair(row) ? importMessages.clearPairsRowLink(row.transferMatch.accountName) : "";
}

/**
 * The strip line and the opened box. `accounts` gives each side's kind, so
 * card payments say so. `money` formats an amount (it hides money when the
 * person hid it).
 * @param {{ previewRows: any[], accounts?: any[], money: (minor: number) => string }} input
 */
export function buildClearPairsView({ previewRows, accounts = [], money }) {
  const rows = clearPairRows(previewRows);
  if (!rows.length) {
    return null;
  }
  const kindOf = (accountId) => accounts.find((account) => account.id === accountId)?.kind ?? "";
  const pairs = rows.map((row) => {
    const isIn = row.transferDirection === "in";
    const from = isIn
      ? { accountId: row.transferMatch.accountId, name: row.transferMatch.accountName, date: row.transferMatch.date }
      : { accountId: row.accountId, name: row.accountName, date: row.date };
    const to = isIn
      ? { accountId: row.accountId, name: row.accountName, date: row.date }
      : { accountId: row.transferMatch.accountId, name: row.transferMatch.accountName, date: row.transferMatch.date };
    return { row, from, to };
  });
  const isCardPayments = pairs.every(({ from, to }) => kindOf(to.accountId) === "credit_card" && kindOf(from.accountId) === "bank");
  const fromNames = [...new Set(pairs.map(({ from }) => from.name))];
  const toNames = [...new Set(pairs.map(({ to }) => to.name))];
  const single = fromNames.length === 1 && toNames.length === 1
    ? { from: fromNames[0], to: toNames[0], toIsCard: kindOf(pairs[0].to.accountId) === "credit_card" }
    : null;
  const mostDaysApart = Math.max(...pairs.map(({ from, to }) => daysApart(from.date, to.date)));
  return {
    count: rows.length,
    linkCount: rows.filter(willLinkClearPair).length,
    stripLabel: importMessages.clearPairsStrip(rows.length, isCardPayments),
    title: importMessages.clearPairsTitle(isCardPayments),
    text: importMessages.clearPairsText(single, mostDaysApart),
    foot: importMessages.clearPairsFoot,
    pairs: pairs.map(({ row, from, to }) => ({
      rowId: row.rowId,
      ticked: !row.transferMatchDeclined,
      amount: money(row.amountMinor),
      line: importMessages.clearPairsLine(shortDay(from.date), shortDay(to.date), from.name, to.name)
    }))
  };
}

/**
 * The Done card's lines for the rows of one account (a statement card), or
 * of the whole file: "5 linked to payments from Everyday account", one line
 * per account on the other side.
 */
export function describeClearPairsDone(rows) {
  const byOtherSide = new Map();
  for (const row of rows.filter(willLinkClearPair)) {
    const key = JSON.stringify([row.transferDirection, row.transferMatch.accountName]);
    byOtherSide.set(key, (byOtherSide.get(key) ?? 0) + 1);
  }
  return [...byOtherSide.entries()].map(([key, count]) => {
    const [direction, accountName] = JSON.parse(key);
    return importMessages.clearPairsDone(count, accountName, direction);
  });
}
