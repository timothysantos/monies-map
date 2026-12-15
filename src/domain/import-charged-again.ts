// Charged again at a different amount (DOMAIN.md "Charged Again"). A shop
// sometimes cancels a card charge and charges again at another amount: the
// person's own entry for the purchase (an Apple Pay tap, Ask, an entry made
// by hand, a purchase from another app) then has no row in the bank's file,
// and the file has one new row at the shop, a few days on, at the other
// amount. Before, the import added that row beside the entry and the
// purchase was counted twice.
//
// The preview names each such entry with its row (the same pairing rule as
// the replacement of a removed export entry, import-replacement-rows.ts,
// at a different amount only: the same amount is an ordinary match). The
// person chooses "Use the bank's charge" or "Keep both"; keeping both is
// the default because it is what an import did before. Only on "Use the
// bank's charge" does the import commit remove the entry, in its own batch
// after checking every fact again, and move its category, note, split and
// trip to the row (buildReplacedEntryCarryStatements). Rolling the import
// back puts the entry back whole, with its split on its own amount.
// Nothing here writes on its own.
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildSplitRelinkStatements } from "./app-repository-splits";
import { entryAddedByFromReference } from "./entry-source";
import { findReplacementRows, type RemovedEntry } from "./import-replacement-rows";
import { rebalanceSplitSharesForTotal } from "./split-allocation";
import { getSignedLedgerAmountMinor } from "./app-repository-helpers";
import type { ImportChargedAgainChoice, ImportChargedAgainEntryDto, ImportPreviewRowDto } from "../types/dto";

// The file must run this many days past the entry, so the entry's own
// charge had time to post in it: a tap from the file's last days may still
// post at its own amount in the next file.
const POSTING_ROOM_DAYS = 3;

// A ledger entry as the preview reads it (its ledger read).
export interface ChargedAgainLedgerRow {
  import_id: string | null;
  source_type: "csv" | "pdf" | "manual";
  transaction_id: string;
  account_id: string;
  account_name: string;
  transaction_date: string;
  post_date: string | null;
  description: string;
  external_reference?: string | null;
  amount_minor: number;
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  bank_certification_status: "provisional" | "statement_certified";
  transfer_group_id: string | null;
  original_currency: string | null;
  promotes_manual_entry?: number | boolean | null;
}

export interface ChargedAgainPair {
  entry: ChargedAgainLedgerRow;
  row: ImportPreviewRowDto;
}

// The person's own entry: no bank row behind it yet, not a transfer and not
// a foreign currency estimate (estimates keep their own path).
function isOwnEntry(entry: ChargedAgainLedgerRow) {
  return !entry.import_id
    && entry.source_type === "manual"
    && entry.bank_certification_status === "provisional"
    && entry.entry_type !== "transfer"
    && !entry.transfer_group_id
    && !entry.original_currency;
}

// An entry an earlier export created that the bank could also have
// dropped: weighed with the person's entries so a row two of them could
// be is nobody's.
function isExportEntry(entry: ChargedAgainLedgerRow) {
  return Boolean(entry.import_id)
    && entry.source_type === "csv"
    && entry.bank_certification_status === "provisional"
    && entry.entry_type !== "transfer"
    && !entry.transfer_group_id
    && !entry.promotes_manual_entry;
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function signedAmount(entry: { entry_type: "expense" | "income" | "transfer"; transfer_direction: "in" | "out" | null; amount_minor: number }) {
  return getSignedLedgerAmountMinor(entry);
}

/**
 * The person's entries this file does not list that a new row of the file
 * charges again at another amount. `periods` are the statement periods by
 * account (statements); without one, the file's first and last row for the
 * account are its dates. `excludedEntryIds` are entries another section of
 * the preview already offers (a wrong-card copy).
 */
export function findChargedAgainPairs(input: {
  previewRows: ImportPreviewRowDto[];
  ledgerRows: ChargedAgainLedgerRow[];
  periods?: Map<string, { first: string; last: string }>;
  excludedEntryIds?: Set<string>;
}): ChargedAgainPair[] {
  const datesByAccountId = new Map<string, { first: string; last: string }>();
  for (const row of input.previewRows) {
    if (!row.accountId) {
      continue;
    }
    const dates = datesByAccountId.get(row.accountId);
    datesByAccountId.set(row.accountId, dates
      ? { first: row.date < dates.first ? row.date : dates.first, last: row.date > dates.last ? row.date : dates.last }
      : { first: row.date, last: row.date });
  }
  const listedIds = new Set(input.previewRows.flatMap((row) => [
    row.reconciliationTargetTransactionId,
    row.reconciliationMatch?.existingTransactionId,
    ...(row.reconciliationMatches ?? []).map((match) => match.existingTransactionId)
  ]).filter((id): id is string => Boolean(id)));

  const unlisted = input.ledgerRows.filter((entry) => {
    const dates = input.periods?.get(entry.account_id) ?? datesByAccountId.get(entry.account_id);
    return dates
      && (isOwnEntry(entry) || isExportEntry(entry))
      && !listedIds.has(entry.transaction_id)
      && !input.excludedEntryIds?.has(entry.transaction_id)
      && entry.transaction_date >= dates.first
      && addDays(entry.transaction_date, POSTING_ROOM_DAYS) <= dates.last;
  });
  const removed: RemovedEntry[] = unlisted.map((entry) => ({
    transactionId: entry.transaction_id,
    accountId: entry.account_id,
    date: entry.post_date ?? entry.transaction_date,
    description: entry.description,
    signedAmountMinor: signedAmount(entry)
  }));
  const replacements = findReplacementRows(removed, input.previewRows);
  const rowsById = new Map(input.previewRows.map((row) => [row.rowId, row]));
  return unlisted
    .filter(isOwnEntry)
    .flatMap((entry) => {
      const row = rowsById.get(replacements.get(entry.transaction_id) ?? "");
      // The same amount is an ordinary match, never this case.
      return row && row.amountMinor !== Number(entry.amount_minor) ? [{ entry, row }] : [];
    })
    .sort((left, right) => left.entry.transaction_date.localeCompare(right.entry.transaction_date) || left.entry.transaction_id.localeCompare(right.entry.transaction_id));
}

// Links that would be cut loose if the entry were removed and that the
// replacement does not carry: a plan row, a settle-up check, a transfer link.
const UNCARRIED_LINK_EXISTS = (entryId: string) => `(
  EXISTS (SELECT 1 FROM monthly_plan_entry_links WHERE transaction_id = ${entryId})
  OR EXISTS (SELECT 1 FROM split_settlement_checkpoints WHERE matched_transaction_id = ${entryId})
  OR EXISTS (SELECT 1 FROM split_settlement_checkpoint_matches WHERE transaction_id = ${entryId})
  OR EXISTS (SELECT 1 FROM import_transfer_links WHERE transaction_id = ${entryId} OR counterpart_transaction_id = ${entryId})
)`;

type DetailRow = {
  id: string;
  category_name: string | null;
  note: string | null;
  has_uncarried_links: number;
};

type ShareRow = {
  split_expense_id: string;
  linked_transaction_id: string;
  payer_person_id: string;
  split_currency: string | null;
  refunds_split_expense_id: string | null;
  person_id: string;
  display_name: string;
  ratio_basis_points: number;
  amount_minor: number;
};

/**
 * What the preview shows for each pair: the entry's category, whether it
 * has a note, and the other person's share now and after the split follows
 * the bank's amount. Two reads sent together, only when there are pairs.
 * An entry with a link the replacement cannot carry is left out.
 */
export async function loadChargedAgainEntries(db: D1Database, input: {
  pairs: ChargedAgainPair[];
  replacedIds?: ReadonlySet<string>;
}): Promise<ImportChargedAgainEntryDto[]> {
  if (!input.pairs.length) {
    return [];
  }
  const ids = input.pairs.map((pair) => pair.entry.transaction_id);
  const placeholders = ids.map(() => "?").join(", ");
  const [details, shares] = await Promise.all([
    db
      .prepare(`
        SELECT t.id, categories.name AS category_name, t.note, ${UNCARRIED_LINK_EXISTS("t.id")} AS has_uncarried_links
        FROM transactions AS t
        LEFT JOIN categories ON categories.id = t.category_id
        WHERE t.household_id = ? AND t.id IN (${placeholders})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .all<DetailRow>(),
    // Shares in split-share people order, the order the amount follow uses.
    db
      .prepare(`
        SELECT split_expenses.id AS split_expense_id, split_expenses.linked_transaction_id, split_expenses.payer_person_id,
          split_expenses.currency AS split_currency, split_expenses.refunds_split_expense_id,
          split_expense_shares.person_id, people.display_name, split_expense_shares.ratio_basis_points, split_expense_shares.amount_minor
        FROM split_expenses
        INNER JOIN split_expense_shares ON split_expense_shares.split_expense_id = split_expenses.id
        INNER JOIN people ON people.id = split_expense_shares.person_id
        WHERE split_expenses.household_id = ?
          AND split_expenses.deleted_at IS NULL
          AND split_expenses.linked_transaction_id IN (${placeholders})
        ORDER BY split_expenses.id,
          CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END,
          people.created_at,
          people.id
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .all<ShareRow>()
  ]);
  const detailsById = new Map(details.results.map((row) => [row.id, row]));
  return input.pairs.flatMap(({ entry, row }) => {
    const detail = detailsById.get(entry.transaction_id);
    if (!detail || Number(detail.has_uncarried_links)) {
      return [];
    }
    const addedBy = entryAddedByFromReference(entry.external_reference);
    const split = describeSplit(shares.results.filter((share) => share.linked_transaction_id === entry.transaction_id), row.amountMinor);
    const choice: ImportChargedAgainChoice = input.replacedIds?.has(entry.transaction_id) ? "use_bank" : "keep_both";
    return [{
      transactionId: entry.transaction_id,
      accountId: entry.account_id,
      accountName: entry.account_name,
      ...(addedBy ? { addedBy } : {}),
      date: entry.transaction_date,
      description: entry.description,
      amountMinor: Number(entry.amount_minor),
      entryType: entry.entry_type,
      ...(detail.category_name ? { categoryName: detail.category_name } : {}),
      hasNote: Boolean(detail.note?.trim()),
      ...(split ? { split } : {}),
      row: { rowId: row.rowId, date: row.date, description: row.description, amountMinor: row.amountMinor },
      defaultChoice: "keep_both" as const,
      choice
    }];
  });
}

// The person other than the payer on the entry's one split, and their
// share now and once the split follows the bank's amount. Nothing when the
// entry is on more than one split, a refund, a travel split in another
// currency, or a split the follow rule cannot rescale.
function describeSplit(shares: ShareRow[], nextAmountMinor: number) {
  if (!shares.length || new Set(shares.map((share) => share.split_expense_id)).size !== 1 || shares.length !== 2) {
    return undefined;
  }
  const [first] = shares;
  if (first.refunds_split_expense_id || (first.split_currency ?? "SGD").toUpperCase() !== "SGD") {
    return undefined;
  }
  const others = shares.filter((share) => share.person_id !== first.payer_person_id);
  if (others.length !== 1) {
    return undefined;
  }
  const next = rebalanceSplitSharesForTotal(
    shares.map((share) => ({ ratioBasisPoints: share.ratio_basis_points, amountMinor: Math.abs(share.amount_minor) })),
    nextAmountMinor
  );
  const index = shares.indexOf(others[0]);
  return { personName: others[0].display_name, shareMinor: Math.abs(others[0].amount_minor), nextShareMinor: next[index].amountMinor };
}

// ---- Commit ----------------------------------------------------------------

export interface ChargedAgainReplacementRequest {
  transactionId: string;
  rowId: string;
}

// A replaced entry, saved whole for the rollback with what pointed at it.
type ReplacedEntrySnapshot = {
  transaction: Record<string, unknown>;
  // The bank's charge that took its place (this import's new entry).
  survivorEntryId?: string;
  splitExpenseIds: string[];
  splitSettlementIds: string[];
  tripEventId: string | null;
};

const STALE_MESSAGE = "An entry you chose to replace with the bank's charge has changed since the preview. Refresh the import preview and try again.";

// The import commit's removal of the entries the person replaced with the
// bank's charge. Every pair is checked again against the ledger as it is
// now and the rows being committed; anything that no longer holds stops the
// whole commit before anything is written. Each statement runs only while
// the entry is still the person's provisional entry that was checked.
// Returns the statements for the commit's batch, the months they change and
// the pairs for the carry (buildReplacedEntryCarryStatements).
export async function buildChargedAgainRemoval(db: D1Database, importId: string, input: {
  requests: ChargedAgainReplacementRequest[];
  committedRows: ImportPreviewRowDto[];
  // The entry each committed row becomes in this batch.
  survivorIdByRowId: ReadonlyMap<string, string>;
  sourceLabel: string;
}) {
  const statements: D1PreparedStatement[] = [];
  const months = new Set<string>();
  // `onlyIf` holds only once the entry's guarded removal ran in this batch:
  // what moves with it (split, settle-ups, trip, category, note) uses it, so
  // an entry edited since the reads keeps everything, as it keeps itself.
  const pairs: Array<{ removedEntryId: string; row: ImportPreviewRowDto; onlyIf: { sql: string; binds: unknown[] } }> = [];
  const requests = new Map(input.requests.map((request) => [request.transactionId, request]));
  if (!requests.size) {
    return { statements, months, pairs };
  }
  if (requests.size !== input.requests.length || new Set(input.requests.map((request) => request.rowId)).size !== input.requests.length) {
    throw new Error(STALE_MESSAGE);
  }
  const ids = [...requests.keys()];
  const placeholders = ids.map(() => "?").join(", ");
  const [found, splitExpenses, splitSettlements, tripLinks] = await Promise.all([
    db
      .prepare(`
        SELECT t.*, ${UNCARRIED_LINK_EXISTS("t.id")} AS has_uncarried_links
        FROM transactions AS t
        WHERE t.household_id = ? AND t.id IN (${placeholders})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .all<Record<string, unknown>>(),
    db
      .prepare(`SELECT id, linked_transaction_id FROM split_expenses WHERE household_id = ? AND linked_transaction_id IN (${placeholders})`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .all<{ id: string; linked_transaction_id: string }>(),
    db
      .prepare(`SELECT id, linked_transaction_id FROM split_settlements WHERE household_id = ? AND linked_transaction_id IN (${placeholders})`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .all<{ id: string; linked_transaction_id: string }>(),
    // An older database has no trips yet: then there is no trip to keep.
    db
      .prepare(`SELECT transaction_id, trip_event_id FROM trip_event_entries WHERE household_id = ? AND transaction_id IN (${placeholders})`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .all<{ transaction_id: string; trip_event_id: string }>()
      .catch(() => ({ results: [] as Array<{ transaction_id: string; trip_event_id: string }> }))
  ]);
  const entriesById = new Map(found.results.map((row) => [String(row.id), row]));
  const committedRowsById = new Map(input.committedRows.map((row) => [row.rowId, row]));
  const pairedIds = new Set(input.committedRows.flatMap((row) => row.reconciliationTargetTransactionId ? [row.reconciliationTargetTransactionId] : []));

  for (const request of requests.values()) {
    const snapshot = entriesById.get(request.transactionId);
    const row = committedRowsById.get(request.rowId);
    const survivorEntryId = input.survivorIdByRowId.get(request.rowId);
    if (!snapshot || !row || !survivorEntryId || pairedIds.has(request.transactionId) || Number(snapshot.has_uncarried_links)) {
      throw new Error(STALE_MESSAGE);
    }
    const { has_uncarried_links: _links, ...transaction } = snapshot;
    const entry: ChargedAgainLedgerRow = {
      import_id: (transaction.import_id as string | null) ?? null,
      source_type: transaction.import_id ? "csv" : "manual",
      transaction_id: String(transaction.id),
      account_id: String(transaction.account_id),
      account_name: "",
      transaction_date: String(transaction.transaction_date),
      post_date: (transaction.post_date as string | null) ?? null,
      description: String(transaction.description),
      amount_minor: Number(transaction.amount_minor),
      entry_type: transaction.entry_type as ChargedAgainLedgerRow["entry_type"],
      transfer_direction: (transaction.transfer_direction as "in" | "out" | null) ?? null,
      bank_certification_status: transaction.bank_certification_status as ChargedAgainLedgerRow["bank_certification_status"],
      transfer_group_id: (transaction.transfer_group_id as string | null) ?? null,
      original_currency: (transaction.original_currency as string | null) ?? null
    };
    const isStillTheSamePurchase = isOwnEntry(entry)
      && row.accountId === entry.account_id
      && row.amountMinor !== entry.amount_minor
      && row.commitStatus !== "skipped" && row.commitStatus !== "needs_review"
      && !row.reconciliationTargetTransactionId
      && findReplacementRows([{
        transactionId: entry.transaction_id,
        accountId: entry.account_id,
        date: entry.post_date ?? entry.transaction_date,
        description: entry.description,
        signedAmountMinor: signedAmount(entry)
      }], [{ ...row, commitStatus: "included" }]).get(entry.transaction_id) === row.rowId;
    if (!isStillTheSamePurchase) {
      throw new Error(STALE_MESSAGE);
    }
    const saved: ReplacedEntrySnapshot = {
      transaction,
      survivorEntryId,
      splitExpenseIds: splitExpenses.results.filter((split) => split.linked_transaction_id === entry.transaction_id).map((split) => split.id),
      splitSettlementIds: splitSettlements.results.filter((settlement) => settlement.linked_transaction_id === entry.transaction_id).map((settlement) => settlement.id),
      tripEventId: tripLinks.results.find((link) => link.transaction_id === entry.transaction_id)?.trip_event_id ?? null
    };
    const stillThere = `EXISTS (
      SELECT 1 FROM transactions AS t
      WHERE t.household_id = ? AND t.id = ? AND t.account_id = ? AND t.import_id IS NULL
        AND t.bank_certification_status = 'provisional' AND t.transfer_group_id IS NULL
        AND t.original_currency IS NULL AND t.amount_minor = ?
    )`;
    const guardBinds = [DEFAULT_HOUSEHOLD_ID, entry.transaction_id, entry.account_id, entry.amount_minor];
    statements.push(
      db
        .prepare(`
          INSERT INTO import_charged_again_entries (id, household_id, import_id, transaction_id, row_id, entry_snapshot_json)
          SELECT ?, ?, ?, ?, ?, ? WHERE ${stillThere}
        `)
        .bind(`charged-again-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, importId, entry.transaction_id, row.rowId, JSON.stringify(saved), ...guardBinds),
      db
        .prepare(`
          INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail)
          SELECT ?, ?, 'transaction', ?, 'entry_replaced_by_bank_charge', ? WHERE ${stillThere}
        `)
        .bind(
          `audit-${crypto.randomUUID()}`,
          DEFAULT_HOUSEHOLD_ID,
          entry.transaction_id,
          `Replaced ${entry.description} (${(entry.amount_minor / 100).toFixed(2)}) with the bank's charge ${row.description} (${(row.amountMinor / 100).toFixed(2)}) while importing ${input.sourceLabel}: the shop charged again at a different amount.`,
          ...guardBinds
        ),
      db
        .prepare(`UPDATE split_expenses SET linked_transaction_id = NULL WHERE household_id = ? AND linked_transaction_id = ? AND ${stillThere}`)
        .bind(DEFAULT_HOUSEHOLD_ID, entry.transaction_id, ...guardBinds),
      db
        .prepare(`UPDATE split_settlements SET linked_transaction_id = NULL WHERE household_id = ? AND linked_transaction_id = ? AND ${stillThere}`)
        .bind(DEFAULT_HOUSEHOLD_ID, entry.transaction_id, ...guardBinds),
      db
        .prepare(`
          DELETE FROM transactions
          WHERE household_id = ? AND id = ? AND account_id = ? AND import_id IS NULL
            AND bank_certification_status = 'provisional' AND transfer_group_id IS NULL
            AND original_currency IS NULL AND amount_minor = ?
        `)
        .bind(...guardBinds)
    );
    months.add(entry.transaction_date.slice(0, 7));
    if (entry.post_date) {
      months.add(entry.post_date.slice(0, 7));
    }
    pairs.push({
      removedEntryId: entry.transaction_id,
      row,
      onlyIf: {
        sql: `EXISTS (SELECT 1 FROM import_charged_again_entries WHERE household_id = ? AND import_id = ? AND transaction_id = ?)
          AND NOT EXISTS (SELECT 1 FROM transactions WHERE household_id = ? AND id = ?)`,
        binds: [DEFAULT_HOUSEHOLD_ID, importId, entry.transaction_id, DEFAULT_HOUSEHOLD_ID, entry.transaction_id]
      }
    });
  }
  return { statements, months, pairs };
}

// ---- Rollback --------------------------------------------------------------

// A later statement that superseded the bank's charge this import put in
// place of an entry (and took its split) must be rolled back first: this
// rollback would bring the entry back beside the statement's own row and
// pull the split off it, counting the purchase twice. Later exports are
// covered by findLaterNoLongerListedChange.
export async function hasLaterChargedAgainSurvivorChange(db: D1Database, importId: string) {
  let replaced: { results: Array<{ entry_snapshot_json: string }> };
  try {
    replaced = await db
      .prepare("SELECT entry_snapshot_json FROM import_charged_again_entries WHERE household_id = ? AND import_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, importId)
      .all<{ entry_snapshot_json: string }>();
  } catch {
    return false;
  }
  const survivorIds = replaced.results
    .map((row) => (JSON.parse(row.entry_snapshot_json) as ReplacedEntrySnapshot).survivorEntryId)
    .filter((id): id is string => Boolean(id));
  if (!survivorIds.length) {
    return false;
  }
  const found = await db
    .prepare(`
      SELECT 1 AS found
      FROM statement_reconciliation_certificates AS certificate
      INNER JOIN imports ON imports.id = certificate.import_id AND imports.status = 'completed'
      INNER JOIN json_each(?) AS survivor
      WHERE certificate.household_id = ?
        AND certificate.import_id != ?
        AND certificate.superseded_ledger_rows_json IS NOT NULL
        AND instr(certificate.superseded_ledger_rows_json, survivor.value) > 0
      LIMIT 1
    `)
    .bind(JSON.stringify(survivorIds), DEFAULT_HOUSEHOLD_ID, importId)
    .first<{ found: number }>();
  return Boolean(found);
}

// The rollback puts each replaced entry back whole, relinks its split (on
// its own amount again), settle-ups and trip, and forgets it. Runs before
// the import's own clean-up, which removes the bank's row.
export async function buildChargedAgainRestore(db: D1Database, importId: string) {
  const statements: D1PreparedStatement[] = [];
  const months = new Set<string>();
  const entryIds: string[] = [];
  let replaced: { results: Array<{ transaction_id: string; entry_snapshot_json: string }> };
  try {
    replaced = await db
      .prepare("SELECT transaction_id, entry_snapshot_json FROM import_charged_again_entries WHERE household_id = ? AND import_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, importId)
      .all<{ transaction_id: string; entry_snapshot_json: string }>();
  } catch {
    // A database from before this table replaced nothing.
    return { statements, months, entryIds };
  }
  for (const row of replaced.results) {
    const { transaction, splitExpenseIds, splitSettlementIds, tripEventId } = JSON.parse(row.entry_snapshot_json) as ReplacedEntrySnapshot;
    // The columns come from the saved row itself, never from a request.
    const columns = Object.keys(transaction).filter((column) => /^[a-z][a-z0-9_]*$/.test(column));
    entryIds.push(row.transaction_id);
    statements.push(db
      .prepare(`INSERT OR IGNORE INTO transactions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
      .bind(...columns.map((column) => transaction[column] ?? null)));
    statements.push(...await buildSplitRelinkStatements(db, {
      entry: {
        id: row.transaction_id,
        amountMinor: Number(transaction.amount_minor),
        currency: String(transaction.currency ?? "SGD"),
        entryType: String(transaction.entry_type)
      },
      splitExpenseIds,
      rolledBackImportId: importId
    }));
    for (const settlementId of splitSettlementIds) {
      statements.push(db
        .prepare("UPDATE split_settlements SET linked_transaction_id = ? WHERE household_id = ? AND id = ?")
        .bind(row.transaction_id, DEFAULT_HOUSEHOLD_ID, settlementId));
    }
    if (tripEventId) {
      statements.push(db
        .prepare(`
          INSERT INTO trip_event_entries (transaction_id, trip_event_id, household_id, added_by)
          SELECT ?, ?, ?, 'person'
          WHERE EXISTS (SELECT 1 FROM trip_events WHERE id = ? AND household_id = ?)
          ON CONFLICT (transaction_id) DO NOTHING
        `)
        .bind(row.transaction_id, tripEventId, DEFAULT_HOUSEHOLD_ID, tripEventId, DEFAULT_HOUSEHOLD_ID));
    }
    statements.push(db
      .prepare(`
        INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail)
        VALUES (?, ?, 'transaction', ?, 'entry_restored_by_import_rollback', ?)
      `)
      .bind(`audit-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, row.transaction_id, `Restored ${String(transaction.description ?? "")}, replaced with the bank's charge by import ${importId}.`));
    months.add(String(transaction.transaction_date).slice(0, 7));
    if (typeof transaction.post_date === "string") {
      months.add(transaction.post_date.slice(0, 7));
    }
  }
  if (replaced.results.length) {
    statements.push(db
      .prepare("DELETE FROM import_charged_again_entries WHERE household_id = ? AND import_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, importId));
  }
  return { statements, months, entryIds };
}
