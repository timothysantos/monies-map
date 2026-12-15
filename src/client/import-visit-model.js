// One summary for the whole visit (friction fix 2). Each commit in the
// visit keeps a small record of what it saved, read from the rows and the
// statement checks it committed (nothing is fetched for it); after the
// last file the visit card adds them up per account and lists what is
// left, each item with the file it came from. The "things left" are the
// statements that do not add up (from the records) and the after-import
// check's items (import-after-check-model.js, listAfterImportItems).
import { formatAccountSelectLabel } from "./account-display";
import { addDaysToIsoDate } from "./app-dates";

/**
 * What one commit saved, per account. `rows` are the rows it committed;
 * `statementReconciliations` the statement's card checks (a statement only).
 *
 * @returns {{ id: string, label: string, fileName: string, importId: string, committedAt: string,
 *   accounts: { accountId: string, name: string, label: string, added: number, confirmed: number, firstDate?: string, lastDate?: string }[],
 *   statements: { accountId: string, endDate: string, isBalanced: boolean, deltaMinor: number }[] }}
 */
export function buildVisitFileRecord({ id, label, fileName, importId, committedAt, rows = [], statementReconciliations = [], accounts = [] }) {
  const byAccount = new Map();
  const accountFor = (accountId, accountName) => {
    const key = accountId || accountName || "";
    if (!byAccount.has(key)) {
      const account = accounts.find((item) => item.id === accountId) ?? accounts.find((item) => item.name === accountName);
      byAccount.set(key, {
        accountId: account?.id ?? accountId ?? "",
        name: account?.name ?? accountName ?? "",
        label: account ? formatAccountSelectLabel(account) : accountName ?? "",
        added: 0,
        confirmed: 0
      });
    }
    return byAccount.get(key);
  };
  for (const row of rows) {
    const entry = accountFor(row.accountId, row.accountName);
    if (row.reconciliationTargetTransactionId) {
      entry.confirmed += 1;
    } else {
      entry.added += 1;
    }
    if (row.date) {
      entry.firstDate = !entry.firstDate || row.date < entry.firstDate ? row.date : entry.firstDate;
      entry.lastDate = !entry.lastDate || row.date > entry.lastDate ? row.date : entry.lastDate;
    }
  }
  const statements = statementReconciliations
    .filter((reconciliation) => reconciliation.accountId)
    .map((reconciliation) => {
      // A statement with no rows of its own still names its card.
      const entry = accountFor(reconciliation.accountId, reconciliation.accountName);
      const startDate = reconciliation.statementStartDate;
      const endDate = reconciliation.statementEndDate ?? monthEnd(reconciliation.checkpointMonth);
      entry.firstDate = startDate && (!entry.firstDate || startDate < entry.firstDate) ? startDate : entry.firstDate;
      entry.lastDate = !entry.lastDate || endDate > entry.lastDate ? endDate : entry.lastDate;
      return {
        accountId: reconciliation.accountId,
        endDate,
        isBalanced: reconciliation.status === "matched",
        deltaMinor: Math.abs(Number(reconciliation.deltaMinor ?? 0))
      };
    });
  return { id, label, fileName, importId, committedAt, accounts: [...byAccount.values()], statements };
}

/**
 * The visit card: totals, one row per account, what is left and what was
 * skipped. Each account's statement column is its latest statement in the
 * visit; an account with none is "activity only".
 *
 * @param {{ files: ReturnType<typeof buildVisitFileRecord>[], afterItems?: object[], skipped?: { fileName: string, reason: string }[] }} input
 */
export function buildVisitSummary({ files = [], afterItems = [], skipped = [] }) {
  const rows = new Map();
  for (const file of files) {
    for (const account of file.accounts) {
      const key = account.accountId || account.name;
      const row = rows.get(key) ?? { accountId: account.accountId, name: account.name, label: account.label, added: 0, confirmed: 0, statement: null };
      row.added += account.added;
      row.confirmed += account.confirmed;
      rows.set(key, row);
    }
    for (const statement of file.statements) {
      const row = rows.get(statement.accountId);
      if (row && (!row.statement || statement.endDate >= row.statement.endDate)) {
        row.statement = { ...statement, fileId: file.id, fileLabel: file.label };
      }
    }
  }
  const accountRows = [...rows.values()].map((row) => ({
    accountId: row.accountId,
    label: row.label,
    added: row.added,
    confirmed: row.confirmed,
    statement: !row.statement
      ? { kind: "activity_only" }
      : row.statement.isBalanced
        ? { kind: "adds_up", endDate: row.statement.endDate }
        : { kind: "off", amountMinor: row.statement.deltaMinor }
  }));
  const statementItems = [...rows.values()]
    .filter((row) => row.statement && !row.statement.isBalanced)
    .map((row) => ({
      id: `statement-off:${row.accountId}`,
      kind: "statement_off",
      fileId: row.statement.fileId,
      fileLabel: row.statement.fileLabel,
      accountId: row.accountId,
      accountName: row.name,
      amountMinor: row.statement.deltaMinor
    }));
  const seen = new Set();
  const items = [...statementItems, ...afterItems].filter((item) => !seen.has(item.id) && seen.add(item.id));
  return {
    fileCount: files.length,
    committedAt: files.map((file) => file.committedAt).filter(Boolean).sort().at(-1) ?? "",
    added: accountRows.reduce((total, row) => total + row.added, 0),
    confirmed: accountRows.reduce((total, row) => total + row.confirmed, 0),
    accountRows,
    items,
    skipped
  };
}

/**
 * Whether the visit card replaces the Done card: two or more files saved in
 * this visit and none left to review.
 */
export function shouldShowVisitCard({ committedCount, hasNextFile }) {
  return committedCount >= 2 && !hasNextFile;
}

// "2026-02" -> "2026-02-28".
function monthEnd(month = "") {
  const [year, monthNumber] = month.split("-").map(Number);
  if (!year || !monthNumber) {
    return "";
  }
  const next = monthNumber === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNumber + 1).padStart(2, "0")}-01`;
  return addDaysToIsoDate(next, -1);
}
