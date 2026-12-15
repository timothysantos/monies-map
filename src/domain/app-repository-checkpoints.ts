import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { getDuplicateCandidateMaxDayDistance, isRowBeforeLateUnpostedEntry } from "./import-preview-match-policy";
import { createRepetitionIndex } from "./statement-row-matching";
import { buildAuditEventStatement } from "./app-repository-audit";
import {
  CheckpointChangeRefused,
  CheckpointUndoConflict,
  newCheckpointMarker,
  readCheckpointBalanceMinor,
  readCheckpointMarker,
  readCheckpointMonth,
  readCheckpointSnapshot,
  readCheckpointTermsInput,
  type CheckpointSnapshot
} from "./checkpoint-edit";
import {
  compareDescriptionSimilarity,
  daysBetween,
  escapeCsvCell,
  extractTransactionDateHint,
  findStatementCompareDuplicateGroups,
  formatMoneyCsvMinor,
  formatMoneyMinor,
  getMonthBounds,
  getMonthEndDate,
  getSignedLedgerAmountMinor,
  normalizeAccountOpeningBalanceMinor,
  normalizeDescriptionForMatch,
  normalizeImportRow,
  normalizeStatementBalanceInputMinor,
  normalizeStoredStatementBalanceMinor,
  normalizeStatementDate
} from "./app-repository-helpers";
import type { StatementCompareDto, StatementCompareRowDto } from "../types/dto";

type StoredCheckpointRow = {
  statement_start_date: string | null;
  statement_end_date: string | null;
  statement_balance_minor: number;
  payment_due_date: string | null;
  minimum_payment_minor: number | null;
  note: string | null;
  updated_at: string;
};

// The household's account and its checkpoint for the month, read together.
async function readAccountCheckpoint(db: D1Database, accountId: string, checkpointMonth: string) {
  const [account, checkpoint] = await Promise.all([
    db
      .prepare(`
        SELECT id, account_kind
        FROM accounts
        WHERE household_id = ? AND id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, accountId)
      .first<{ id: string; account_kind: string }>(),
    db
      .prepare(`
        SELECT statement_start_date, statement_end_date, statement_balance_minor, payment_due_date, minimum_payment_minor, note, updated_at
        FROM account_balance_checkpoints
        WHERE household_id = ? AND account_id = ? AND checkpoint_month = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, accountId, checkpointMonth)
      .first<StoredCheckpointRow>()
  ]);
  if (!account) {
    throw new CheckpointChangeRefused(`Unknown account: ${accountId}`);
  }
  return { account, checkpoint: checkpoint ?? null };
}

function toSnapshot(row: StoredCheckpointRow | null): CheckpointSnapshot | null {
  return row
    ? {
      statementStartDate: row.statement_start_date,
      statementEndDate: row.statement_end_date,
      statementBalanceMinor: Number(row.statement_balance_minor),
      paymentDueDate: row.payment_due_date,
      minimumPaymentMinor: row.minimum_payment_minor == null ? null : Number(row.minimum_payment_minor),
      note: row.note
    }
    : null;
}

// The save's row, written as given with its marker as updated_at.
function buildCheckpointUpsert(db: D1Database, accountId: string, checkpointMonth: string, row: CheckpointSnapshot, marker: string) {
  return db
    .prepare(`
      INSERT INTO account_balance_checkpoints (
        id, household_id, account_id, checkpoint_month, statement_start_date, statement_end_date, statement_balance_minor,
        payment_due_date, minimum_payment_minor, note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, checkpoint_month) DO UPDATE SET
        statement_start_date = excluded.statement_start_date,
        statement_end_date = excluded.statement_end_date,
        statement_balance_minor = excluded.statement_balance_minor,
        payment_due_date = excluded.payment_due_date,
        minimum_payment_minor = excluded.minimum_payment_minor,
        note = excluded.note,
        updated_at = excluded.updated_at
    `)
    .bind(
      `checkpoint-${accountId}-${checkpointMonth}`,
      DEFAULT_HOUSEHOLD_ID,
      accountId,
      checkpointMonth,
      row.statementStartDate,
      row.statementEndDate,
      row.statementBalanceMinor,
      row.paymentDueDate,
      row.minimumPaymentMinor,
      row.note,
      marker
    );
}

// The row exactly as a save left it: its marker and every field it wrote.
// Undo's write and audit event both carry this condition, so neither runs
// once anything else has written the row.
const UNDO_MATCH_SQL = `
  household_id = ? AND account_id = ? AND checkpoint_month = ? AND updated_at = ?
  AND statement_balance_minor = ? AND statement_start_date IS ? AND statement_end_date IS ?
  AND payment_due_date IS ? AND minimum_payment_minor IS ? AND note IS ?
`;
const undoMatchValues = (accountId: string, checkpointMonth: string, saved: CheckpointSnapshot, marker: string) => [
  DEFAULT_HOUSEHOLD_ID, accountId, checkpointMonth, marker,
  saved.statementBalanceMinor, saved.statementStartDate, saved.statementEndDate,
  saved.paymentDueDate, saved.minimumPaymentMinor, saved.note
];

function sameSnapshot(left: CheckpointSnapshot, right: CheckpointSnapshot) {
  return left.statementBalanceMinor === right.statementBalanceMinor
    && left.statementStartDate === right.statementStartDate
    && left.statementEndDate === right.statementEndDate
    && left.paymentDueDate === right.paymentDueDate
    && left.minimumPaymentMinor === right.minimumPaymentMinor
    && left.note === right.note;
}

const describeMinimum = (value: number | null) => (value == null ? "none" : formatMoneyMinor(value));

// The audit line: the balance as before, plus any change to the
// statement's minimum payment or due date.
function describeCheckpointSave(month: string, previous: CheckpointSnapshot | null, next: CheckpointSnapshot) {
  const changes = previous
    ? [
      previous.minimumPaymentMinor !== next.minimumPaymentMinor
        ? `minimum payment ${describeMinimum(previous.minimumPaymentMinor)} -> ${describeMinimum(next.minimumPaymentMinor)}`
        : "",
      previous.paymentDueDate !== next.paymentDueDate
        ? `payment due ${previous.paymentDueDate ?? "none"} -> ${next.paymentDueDate ?? "none"}`
        : ""
    ].filter(Boolean)
    : [];
  const head = previous
    ? `Updated ${month} statement checkpoint ${formatMoneyMinor(previous.statementBalanceMinor)} -> ${formatMoneyMinor(next.statementBalanceMinor)}`
    : `Saved ${month} statement checkpoint at ${formatMoneyMinor(next.statementBalanceMinor)}`;
  return `${head}${changes.length ? `; ${changes.join("; ")}` : ""}.`;
}

// Save (or correct) a statement checkpoint. The minimum payment and the due
// date are kept when the caller leaves them out and saved as no value when
// cleared. Checks first, then the row and its audit event in one batch. No
// month refresh markers: a checkpoint changes no entry or month total.
// Answers what the checkpoint was before (null: there was none) for Undo.
export async function saveAccountCheckpointRecord(
  db: D1Database,
  input: {
    accountId: string;
    checkpointMonth: unknown;
    statementStartDate?: string | null;
    statementEndDate?: string | null;
    statementBalanceMinor: unknown;
    minimumPaymentMinor?: unknown;
    paymentDueDate?: unknown;
    note?: string | null;
  }
) {
  const checkpointMonth = readCheckpointMonth(input.checkpointMonth);
  const balanceInputMinor = readCheckpointBalanceMinor(input.statementBalanceMinor);
  const terms = readCheckpointTermsInput(input);
  const { account, checkpoint } = await readAccountCheckpoint(db, input.accountId, checkpointMonth);
  const previous = toSnapshot(checkpoint);
  const next: CheckpointSnapshot = {
    statementStartDate: normalizeStatementDate(input.statementStartDate),
    statementEndDate: normalizeStatementDate(input.statementEndDate),
    statementBalanceMinor: normalizeStatementBalanceInputMinor(balanceInputMinor, account.account_kind),
    paymentDueDate: terms.paymentDueDate === undefined ? previous?.paymentDueDate ?? null : terms.paymentDueDate,
    minimumPaymentMinor: terms.minimumPaymentMinor === undefined ? previous?.minimumPaymentMinor ?? null : terms.minimumPaymentMinor,
    note: input.note?.trim() || null
  };

  const savedAt = newCheckpointMarker();
  await db.batch([
    buildCheckpointUpsert(db, input.accountId, checkpointMonth, next, savedAt),
    buildAuditEventStatement(db, {
      entityType: "account",
      entityId: input.accountId,
      action: "checkpoint_saved",
      detail: describeCheckpointSave(checkpointMonth, previous, next)
    })
  ]);

  // previous, written and savedAt are what Undo sends back.
  return { accountId: input.accountId, checkpointMonth, saved: true, previous, written: next, savedAt };
}

// Undo of a checkpoint save: the checkpoint exactly as the save found it,
// or no checkpoint when the save made it, only while the row still holds
// exactly what that save wrote (`written`, marker `savedAt`). Anything else
// since (an import of that month, another save, this Undo already run) is
// refused with CheckpointUndoConflict and changes nothing. Checked first,
// then the conditional write and its conditional audit event in one batch.
export async function restoreAccountCheckpointRecord(
  db: D1Database,
  input: { accountId: string; checkpointMonth: unknown; previous: unknown; written?: unknown; savedAt?: unknown }
) {
  const checkpointMonth = readCheckpointMonth(input.checkpointMonth);
  if (input.previous === undefined || input.written == null) {
    throw new CheckpointChangeRefused("That checkpoint could not be put back.");
  }
  const previous = readCheckpointSnapshot(input.previous);
  const saved = readCheckpointSnapshot(input.written) as CheckpointSnapshot;
  const savedAt = readCheckpointMarker(input.savedAt);
  const { checkpoint } = await readAccountCheckpoint(db, input.accountId, checkpointMonth);
  const current = toSnapshot(checkpoint);
  if (!checkpoint || checkpoint.updated_at !== savedAt || !current || !sameSnapshot(current, saved)) {
    throw new CheckpointUndoConflict();
  }

  const match = undoMatchValues(input.accountId, checkpointMonth, saved, savedAt);
  const detail = previous
    ? `Undo: ${checkpointMonth} statement checkpoint put back at ${formatMoneyMinor(previous.statementBalanceMinor)}.`
    : `Undo: ${checkpointMonth} statement checkpoint taken away.`;
  // The audit event first, while the row still matches; then the write.
  const audit = db
    .prepare(`
      INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail)
      SELECT ?, ?, 'account', ?, 'checkpoint_restored', ?
      WHERE EXISTS (SELECT 1 FROM account_balance_checkpoints WHERE ${UNDO_MATCH_SQL})
    `)
    .bind(`audit-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, input.accountId, detail, ...match);
  const write = previous
    ? db
      .prepare(`
        UPDATE account_balance_checkpoints SET
          statement_start_date = ?, statement_end_date = ?, statement_balance_minor = ?,
          payment_due_date = ?, minimum_payment_minor = ?, note = ?, updated_at = ?
        WHERE ${UNDO_MATCH_SQL}
      `)
      .bind(
        previous.statementStartDate, previous.statementEndDate, previous.statementBalanceMinor,
        previous.paymentDueDate, previous.minimumPaymentMinor, previous.note, newCheckpointMarker(),
        ...match
      )
    : db
      .prepare(`DELETE FROM account_balance_checkpoints WHERE ${UNDO_MATCH_SQL}`)
      .bind(...match);
  const [, written] = await db.batch([audit, write]);
  // Written by something else between the check and the batch: both
  // statements matched nothing, so nothing changed.
  if (!written?.meta?.changes) {
    throw new CheckpointUndoConflict();
  }
  return { accountId: input.accountId, checkpointMonth, restored: true };
}

export async function deleteAccountCheckpointRecord(
  db: D1Database,
  input: {
    accountId: string;
    checkpointMonth: string;
  }
) {
  const existingCheckpoint = await db
    .prepare(`
      SELECT statement_balance_minor
      FROM account_balance_checkpoints
      WHERE household_id = ? AND account_id = ? AND checkpoint_month = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, input.checkpointMonth)
    .first<{ statement_balance_minor: number }>();

  if (!existingCheckpoint) {
    throw new Error(`Unknown checkpoint: ${input.accountId} ${input.checkpointMonth}`);
  }

  await db.batch([
    db
      .prepare(`
        DELETE FROM account_balance_checkpoints
        WHERE household_id = ? AND account_id = ? AND checkpoint_month = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, input.checkpointMonth),
    buildAuditEventStatement(db, {
      entityType: "account",
      entityId: input.accountId,
      action: "checkpoint_deleted",
      detail: `Deleted ${input.checkpointMonth} statement checkpoint at ${formatMoneyMinor(existingCheckpoint.statement_balance_minor)}.`
    })
  ]);

  return { accountId: input.accountId, checkpointMonth: input.checkpointMonth, deleted: true };
}

export async function buildAccountCheckpointLedgerCsv(
  db: D1Database,
  input: {
    accountId: string;
    checkpointMonth: string;
  }
) {
  const checkpoint = await db
    .prepare(`
      SELECT
        checkpoints.checkpoint_month,
        checkpoints.statement_start_date,
        checkpoints.statement_end_date,
        checkpoints.statement_balance_minor,
        accounts.account_name,
        accounts.account_kind,
        accounts.opening_balance_minor,
        institutions.name AS institution_name,
        people.display_name AS owner_name
      FROM account_balance_checkpoints AS checkpoints
      INNER JOIN accounts ON accounts.id = checkpoints.account_id
      INNER JOIN institutions ON institutions.id = accounts.institution_id
      LEFT JOIN people ON people.id = accounts.owner_person_id
      WHERE checkpoints.household_id = ?
        AND checkpoints.account_id = ?
        AND checkpoints.checkpoint_month = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, input.checkpointMonth)
    .first<{
      checkpoint_month: string;
      statement_start_date: string | null;
      statement_end_date: string | null;
      statement_balance_minor: number;
      account_name: string;
      account_kind: string;
      opening_balance_minor: number;
      institution_name: string;
      owner_name: string | null;
    }>();

  if (!checkpoint) {
    throw new Error(`Unknown checkpoint: ${input.accountId} ${input.checkpointMonth}`);
  }

  const statementStartDate = checkpoint.statement_start_date ?? getMonthBounds(checkpoint.checkpoint_month)[0];
  const statementEndDate = checkpoint.statement_end_date ?? getMonthEndDate(checkpoint.checkpoint_month);
  const baselineRows = statementStartDate
    ? await db
      .prepare(`
        SELECT
          transactions.amount_minor,
          transactions.entry_type,
          transactions.transfer_direction
        FROM transactions
        LEFT JOIN imports ON imports.id = transactions.import_id
        WHERE transactions.household_id = ?
          AND transactions.account_id = ?
          AND COALESCE(transactions.post_date, transactions.transaction_date) < ?
          AND (transactions.import_id IS NULL OR imports.status = 'completed')
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, statementStartDate)
      .all<{
        amount_minor: number;
        entry_type: "expense" | "income" | "transfer";
        transfer_direction: "in" | "out" | null;
      }>()
    : { results: [] };
  const baselineBalanceMinor = normalizeAccountOpeningBalanceMinor(
    Number(checkpoint.opening_balance_minor ?? 0),
    checkpoint.account_kind
  ) + baselineRows.results.reduce(
    (total, row) => total + getSignedLedgerAmountMinor(row),
    0
  );
  const rows = await db
    .prepare(`
      SELECT
        transactions.id,
        COALESCE(transactions.post_date, transactions.transaction_date) AS cleared_date,
        transactions.description,
        transactions.amount_minor,
        transactions.currency,
        transactions.entry_type,
        transactions.transfer_direction,
        transactions.note,
        categories.name AS category_name,
        owner.display_name AS owner_name,
        imports.id AS import_id,
        imports.source_label,
        imports.imported_at
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      LEFT JOIN people AS owner ON owner.id = transactions.owner_person_id
      LEFT JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.household_id = ?
        AND transactions.account_id = ?
        AND COALESCE(transactions.post_date, transactions.transaction_date) <= ?
        AND (? IS NULL OR COALESCE(transactions.post_date, transactions.transaction_date) >= ?)
        AND (transactions.import_id IS NULL OR imports.status = 'completed')
      ORDER BY COALESCE(transactions.post_date, transactions.transaction_date), transactions.created_at
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, statementEndDate, statementStartDate, statementStartDate)
    .all<{
      id: string;
      cleared_date: string;
      description: string;
      amount_minor: number;
      currency: string;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
      note: string | null;
      category_name: string | null;
      owner_name: string | null;
      import_id: string | null;
      source_label: string | null;
      imported_at: string | null;
    }>();

  const computedBalanceMinor = baselineBalanceMinor + rows.results.reduce(
    (total, row) => total + getSignedLedgerAmountMinor(row),
    0
  );
  const statementBalanceMinor = normalizeStoredStatementBalanceMinor(
    Number(checkpoint.statement_balance_minor ?? 0),
    checkpoint.account_kind,
    computedBalanceMinor
  );

  const csvRows = [
    [
      "checkpoint_month",
      "statement_start_date",
      "statement_end_date",
      "statement_balance",
      "account",
      "institution",
      "account_owner",
      "date",
      "type",
      "transfer_direction",
      "description",
      "category",
      "entry_owner",
      "amount",
      "signed_amount",
      "currency",
      "note",
      "import",
      "imported_at",
      "transaction_id"
    ],
    [
      checkpoint.checkpoint_month,
      checkpoint.statement_start_date ?? "",
      statementEndDate,
      formatMoneyCsvMinor(statementBalanceMinor),
      checkpoint.account_name,
      checkpoint.institution_name,
      checkpoint.owner_name ?? "",
      "",
      statementStartDate ? "statement_start_balance" : "opening_balance",
      "",
      statementStartDate ? "Ledger balance before statement start" : "Opening balance",
      "",
      "",
      "",
      formatMoneyCsvMinor(baselineBalanceMinor),
      formatMoneyCsvMinor(baselineBalanceMinor),
      "SGD",
      statementStartDate
        ? "Baseline includes opening balance and completed ledger rows before statement_start_date"
        : "Included before ledger rows",
      "",
      "",
      ""
    ],
    ...rows.results.map((row) => {
      const signedAmount = row.entry_type === "income" || (row.entry_type === "transfer" && row.transfer_direction === "in")
        ? Number(row.amount_minor)
        : -Number(row.amount_minor);
      return [
        checkpoint.checkpoint_month,
        checkpoint.statement_start_date ?? "",
        statementEndDate,
        formatMoneyCsvMinor(statementBalanceMinor),
        checkpoint.account_name,
        checkpoint.institution_name,
        checkpoint.owner_name ?? "",
        row.cleared_date,
        row.entry_type,
        row.transfer_direction ?? "",
        row.description,
        row.category_name ?? "",
        row.owner_name ?? "",
        formatMoneyCsvMinor(row.amount_minor),
        formatMoneyCsvMinor(signedAmount),
        row.currency,
        row.note ?? "",
        row.source_label ?? row.import_id ?? "",
        row.imported_at ?? "",
        row.id
      ];
    })
  ];

  const filenameAccount = checkpoint.account_name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "account";
  return {
    filename: `${filenameAccount}-${checkpoint.checkpoint_month}-checkpoint-ledger.csv`,
    csv: csvRows.map((row) => row.map(escapeCsvCell).join(",")).join("\n")
  };
}

export async function compareAccountCheckpointStatementRows(
  db: D1Database,
  input: {
    accountId: string;
    checkpointMonth: string;
    rows: Record<string, string>[];
    uploadedStatementStartDate?: string;
    uploadedStatementEndDate?: string;
  }
): Promise<StatementCompareDto> {
  const checkpoint = await db
    .prepare(`
      SELECT
        checkpoints.checkpoint_month,
        checkpoints.statement_start_date,
        checkpoints.statement_end_date,
        accounts.account_name
      FROM account_balance_checkpoints AS checkpoints
      INNER JOIN accounts ON accounts.id = checkpoints.account_id
      WHERE checkpoints.household_id = ?
        AND checkpoints.account_id = ?
        AND checkpoints.checkpoint_month = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, input.checkpointMonth)
    .first<{
      checkpoint_month: string;
      statement_start_date: string | null;
      statement_end_date: string | null;
      account_name: string;
    }>();

  if (!checkpoint) {
    throw new Error(`Unknown checkpoint: ${input.accountId} ${input.checkpointMonth}`);
  }

  const uploadedStatementStartDate = normalizeStatementDate(input.uploadedStatementStartDate);
  const uploadedStatementEndDate = normalizeStatementDate(input.uploadedStatementEndDate);
  const statementStartDate = checkpoint.statement_start_date
    ?? uploadedStatementStartDate
    ?? getMonthBounds(checkpoint.checkpoint_month)[0];
  const statementEndDate = checkpoint.statement_end_date
    ?? uploadedStatementEndDate
    ?? getMonthEndDate(checkpoint.checkpoint_month);
  const statementRows = normalizeStatementCompareRows(input.rows, statementStartDate, statementEndDate);

  const ledgerResult = await db
    .prepare(`
      SELECT
        transactions.id,
        COALESCE(transactions.post_date, transactions.transaction_date) AS cleared_date,
        transactions.transaction_date,
        transactions.post_date,
        transactions.description,
        transactions.amount_minor,
        transactions.entry_type,
        transactions.transfer_direction,
        transactions.note,
        categories.name AS category_name
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      LEFT JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.household_id = ?
        AND transactions.account_id = ?
        AND COALESCE(transactions.post_date, transactions.transaction_date) <= ?
        AND COALESCE(transactions.post_date, transactions.transaction_date) >= ?
        AND (transactions.import_id IS NULL OR imports.status = 'completed')
      ORDER BY COALESCE(transactions.post_date, transactions.transaction_date), transactions.created_at
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, statementEndDate, statementStartDate)
    .all<{
      id: string;
      cleared_date: string;
      transaction_date: string;
      post_date: string | null;
      description: string;
      amount_minor: number;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
      note: string | null;
      category_name: string | null;
    }>();

  const ledgerRows = ledgerResult.results.map((row): StatementCompareRowDto => {
    const amountMinor = Number(row.amount_minor);
    return {
      id: row.id,
      date: row.cleared_date,
      ...(row.transaction_date !== row.cleared_date ? { transactionDate: row.transaction_date } : {}),
      description: row.description,
      amountMinor,
      signedAmountMinor: getSignedLedgerAmountMinor(row),
      entryType: row.entry_type,
      transferDirection: row.transfer_direction ?? undefined,
      categoryName: row.category_name ?? undefined,
      note: row.note ?? undefined
    };
  });

  const { matchedLedgerIds, matchedStatementIds } = matchStatementCompareRows(statementRows, ledgerRows, {
    statementEndDate,
    unpostedLedgerIds: new Set(ledgerResult.results.filter((row) => !row.post_date).map((row) => row.id))
  });

  const unmatchedStatementRows = statementRows.filter((row) => !matchedStatementIds.has(row.id));
  const unmatchedLedgerRows = ledgerRows.filter((row) => !matchedLedgerIds.has(row.id));
  const possibleMatches = unmatchedStatementRows
    .flatMap((statementRow) => unmatchedLedgerRows
      .filter((ledgerRow) => Math.abs(ledgerRow.signedAmountMinor) === Math.abs(statementRow.signedAmountMinor))
      .map((ledgerRow) => ({
        statementRow,
        ledgerRow,
        dateDeltaDays: Math.abs(daysBetween(ledgerRow.date, statementRow.date)),
        descriptionScore: compareDescriptionSimilarity(ledgerRow.description, statementRow.description),
        amountDirectionMismatch: ledgerRow.signedAmountMinor !== statementRow.signedAmountMinor
      }))
    )
    .filter((candidate) => candidate.dateDeltaDays <= 7 || candidate.descriptionScore >= 0.5)
    .sort((left, right) => (
      left.dateDeltaDays - right.dateDeltaDays
      || right.descriptionScore - left.descriptionScore
      || left.statementRow.date.localeCompare(right.statementRow.date)
    ))
    .slice(0, 12);
  const duplicateStatementGroups = findStatementCompareDuplicateGroups(statementRows);
  const duplicateLedgerGroups = findStatementCompareDuplicateGroups(ledgerRows);

  return {
    accountName: checkpoint.account_name,
    checkpointMonth: checkpoint.checkpoint_month,
    statementStartDate,
    statementEndDate,
    uploadedStatementStartDate: uploadedStatementStartDate ?? undefined,
    uploadedStatementEndDate: uploadedStatementEndDate ?? undefined,
    statementRowCount: statementRows.length,
    ledgerRowCount: ledgerRows.length,
    matchedRowCount: matchedStatementIds.size,
    unmatchedStatementRows,
    unmatchedLedgerRows,
    possibleMatches,
    duplicateStatementGroups,
    duplicateLedgerGroups
  };
}

// A statement's rows inside its period, signed like ledger entries.
export function normalizeStatementCompareRows(rows: Record<string, string>[], statementStartDate: string, statementEndDate: string): StatementCompareRowDto[] {
  return rows
    .flatMap((rawRow, index) => {
      const normalized = normalizeImportRow(rawRow);
      if (normalized.errors.length || !normalized.date || !normalized.amountMinor) {
        return [];
      }

      if (normalized.date < statementStartDate || normalized.date > statementEndDate) {
        return [];
      }

      const signedAmountMinor = getSignedLedgerAmountMinor({
        entry_type: normalized.entryType,
        transfer_direction: normalized.transferDirection ?? null,
        amount_minor: normalized.amountMinor
      });

      return [{
        id: `statement-${index + 1}`,
        date: normalized.date,
        description: normalized.description ?? "",
        amountMinor: normalized.amountMinor,
        signedAmountMinor,
        entryType: normalized.entryType,
        transferDirection: normalized.transferDirection,
        categoryName: normalized.categoryName,
        note: normalized.note
      }];
    });
}

// Within this many days a same-amount row with a shared merchant word, or
// the only same-amount row either way, answers a statement row.
const LOOSE_MATCH_WINDOW_DAYS = 7;

// Pairs each statement row with one ledger row of the same signed amount,
// strictest rule first: the same day with similar text, then within three
// days with closer text, then within a week with a shared merchant word or
// as the only candidate on both sides. The velocity rule holds in every pass:
// a charge that repeats on either side (daily fares, coffees, top-ups at one
// price) is matched only within two days. Days are compared on the posted day
// and the purchase day of each row (a statement row's "txn date" note, a
// ledger entry's own date), whichever are closer, so an entry recorded on
// the day of purchase meets the row the bank posted days later. Returns
// which ledger row answers each statement row.
export function matchStatementCompareRows(
  statementRows: StatementCompareRowDto[],
  ledgerRows: StatementCompareRowDto[],
  // The period's last day and the ledger rows with no posted date: a
  // repeating one from the last two days may be the next statement's.
  options: { statementEndDate?: string; unpostedLedgerIds?: Set<string> } = {}
) {
  const matchedLedgerIds = new Set<string>();
  const matchedStatementIds = new Set<string>();
  const ledgerIdByStatementId = new Map<string, string>();
  const statementDates = new Map(statementRows.map((row) => [row.id, getCompareRowDates(row)]));
  const ledgerDates = new Map(ledgerRows.map((row) => [row.id, getCompareRowDates(row)]));
  const dayDistance = (statementRow: StatementCompareRowDto, ledgerRow: StatementCompareRowDto) => Math.min(
    ...statementDates.get(statementRow.id)!.flatMap((left) => ledgerDates.get(ledgerRow.id)!.map((right) => Math.abs(daysBetween(left, right))))
  );
  const toCharge = (row: StatementCompareRowDto) => {
    const purchaseDate = row.transactionDate ?? extractTransactionDateHint(row.note) ?? row.date;
    return { signedAmountMinor: row.signedAmountMinor, description: row.description, postedDate: row.date, eventDate: purchaseDate, hasEventDateHint: purchaseDate !== row.date };
  };
  const statementRepeats = createRepetitionIndex(statementRows, toCharge);
  const ledgerRepeats = createRepetitionIndex(ledgerRows, toCharge);
  const repeats = (statementRow: StatementCompareRowDto, ledgerRow: StatementCompareRowDto) => statementRepeats(statementRow) || ledgerRepeats(ledgerRow);
  const isNextStatementCandidate = (statementRow: StatementCompareRowDto, ledgerRow: StatementCompareRowDto) => Boolean(options.unpostedLedgerIds?.has(ledgerRow.id))
    && isRowBeforeLateUnpostedEntry({
      repeats: repeats(statementRow, ledgerRow),
      entryDate: ledgerRow.transactionDate ?? ledgerRow.date,
      entryPostDate: null,
      statementEndDate: options.statementEndDate,
      rowPurchaseDate: statementRow.transactionDate ?? extractTransactionDateHint(statementRow.note) ?? statementRow.date
    });
  const openCandidates = (statementRow: StatementCompareRowDto, maxDays: number) => ledgerRows.filter((ledgerRow) => (
    !matchedLedgerIds.has(ledgerRow.id)
    && ledgerRow.signedAmountMinor === statementRow.signedAmountMinor
    && dayDistance(statementRow, ledgerRow) <= Math.min(maxDays, getDuplicateCandidateMaxDayDistance({ repeats: repeats(statementRow, ledgerRow) }))
    && !isNextStatementCandidate(statementRow, ledgerRow)
  ));
  const pair = (statementRow: StatementCompareRowDto, ledgerRow: StatementCompareRowDto) => {
    matchedLedgerIds.add(ledgerRow.id);
    matchedStatementIds.add(statementRow.id);
    ledgerIdByStatementId.set(statementRow.id, ledgerRow.id);
  };
  const runPass = (pick: (statementRow: StatementCompareRowDto) => StatementCompareRowDto | undefined) => {
    for (const statementRow of statementRows) {
      if (matchedStatementIds.has(statementRow.id)) {
        continue;
      }
      const match = pick(statementRow);
      if (match) {
        pair(statementRow, match);
      }
    }
  };

  runPass((statementRow) => openCandidates(statementRow, 0)
    .find((ledgerRow) => compareDescriptionSimilarity(ledgerRow.description, statementRow.description) >= 0.45));
  runPass((statementRow) => openCandidates(statementRow, 3)
    .find((ledgerRow) => compareDescriptionSimilarity(ledgerRow.description, statementRow.description) >= 0.65));
  runPass((statementRow) => {
    const candidates = openCandidates(statementRow, LOOSE_MATCH_WINDOW_DAYS)
      .sort((left, right) => dayDistance(statementRow, left) - dayDistance(statementRow, right));
    const sharingWord = candidates.find((ledgerRow) => sharesMerchantWord(ledgerRow.description, statementRow.description));
    if (sharingWord) {
      return sharingWord;
    }
    // Nothing in the text to go on: only an unambiguous pairing counts.
    if (candidates.length !== 1) {
      return undefined;
    }
    const rivals = statementRows.filter((other) => (
      !matchedStatementIds.has(other.id)
      && other.signedAmountMinor === statementRow.signedAmountMinor
      && dayDistance(other, candidates[0]) <= LOOSE_MATCH_WINDOW_DAYS
    ));
    return rivals.length === 1 ? candidates[0] : undefined;
  });

  return { matchedLedgerIds, matchedStatementIds, ledgerIdByStatementId };
}

function getCompareRowDates(row: StatementCompareRowDto) {
  return Array.from(new Set([row.date, row.transactionDate ?? extractTransactionDateHint(row.note)].filter((date): date is string => Boolean(date))));
}

// A merchant word both describe (three or more characters with a letter;
// place names and currency amounts are dropped by the normalizer).
function sharesMerchantWord(left: string, right: string) {
  const words = (value: string) => new Set(normalizeDescriptionForMatch(value).split(" ").filter((word) => word.length >= 3 && /[a-z]/.test(word)));
  const rightWords = words(right);
  return Array.from(words(left)).some((word) => rightWords.has(word));
}
