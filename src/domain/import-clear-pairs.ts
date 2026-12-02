// Clear transfer pairs at import: a row of this file that is the other side of
// a transfer already in the ledger (a card statement's "PAYMENT RECEIVED" and
// the bank's bill payment, or the other way round). The pair rule is Check
// my books' own (`findClearTransferPairs`, ledger-checkup/clear-transfer-
// pairs.ts), run over the check-up's transfer read with this file's rows
// added to the facts, so import and Check never disagree about what is
// clear. A matched row gets `transferMatch` with basis "clear_pair"; the
// commit links it in its own batch (import-transfer-links.ts), unless the
// person unticked it (`transferMatchDeclined`, sent back as the raw row's
// `leaveUnlinked` on a refreshed preview). Nothing here writes.
//
// Only a pair with one side in this file and one in the ledger is offered:
// two rows of the same file are both new, so they stay for Check. Every row
// of the file that will be saved counts as a possible match (a rival), and so
// does every unlinked ledger entry of the same amount within the rule's week
// of a row of this file, so a lookalike the check-up's read would not see
// still keeps a pair out.
import { findClearTransferPairs } from "./ledger-checkup/clear-transfer-pairs";
import { loadTransferPairFacts } from "./ledger-checkup/loader";
import { PARTNER_WINDOW_DAYS, type TransferCandidateFact, type TransferFact } from "./ledger-checkup/unmatched-transfers";
import { daysBetween } from "./transfer-candidates";
import { todayInAppTimeZone } from "../lib/app-calendar";
import type { ImportPreviewRowDto } from "../types/dto";

interface ClearPairLedgerRow {
  transaction_id: string;
  account_id: string;
  account_name: string;
  transaction_date: string;
  description: string;
  amount_minor: number;
  currency: string;
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  transfer_group_id: string | null;
}

const FILE_ROW_PREFIX = "import-row:";
// Import rows are saved in SGD (the commit's INSERT).
const IMPORT_CURRENCY = "SGD";

// The raw row key a refreshed preview carries for an unticked pair.
export const LEAVE_UNLINKED_RAW_KEY = "leaveUnlinked";

// A row this commit will insert as a new entry.
function savesNewEntry(row: ImportPreviewRowDto) {
  return row.commitStatus === "included" && !row.reconciliationTargetTransactionId && !row.isStatementMatchResolved;
}

function fileRowFact(row: ImportPreviewRowDto): TransferCandidateFact {
  return {
    id: `${FILE_ROW_PREFIX}${row.rowId}`,
    accountId: row.accountId ?? "",
    date: row.date,
    description: row.description,
    amountMinor: row.amountMinor,
    currency: IMPORT_CURRENCY,
    direction: row.entryType === "transfer" ? row.transferDirection ?? null : null,
    ownerPersonId: null,
    entryType: row.entryType
  };
}

export async function attachClearPairTransferMatches(db: D1Database, input: {
  previewRows: ImportPreviewRowDto[];
  ledgerRows: ClearPairLedgerRow[];
  accountsById: Map<string, { id: string; kind: string }>;
  today?: string;
}) {
  const saved = input.previewRows.filter((row) => savesNewEntry(row) && row.accountId && row.amountMinor > 0);
  const offerable = saved.filter((row) => (
    row.entryType === "transfer"
    && row.transferDirection
    && !row.transferMatch
    && input.accountsById.get(row.accountId!)?.kind !== "investment"
  ));
  // No transfer to pair: no read at all.
  if (!offerable.length) {
    return;
  }
  const { facts, context } = await loadTransferPairFacts(db, input.today ?? todayInAppTimeZone());

  const fileFacts = saved.map(fileRowFact);
  const fileTransfers: TransferFact[] = fileFacts
    .filter((fact) => fact.entryType === "transfer" && fact.direction)
    .map(({ entryType: _entryType, ...fact }) => fact);
  // Ledger entries near a row of this file: the row's possible matches.
  const nearFileRows = input.ledgerRows
    .filter((entry) => !entry.transfer_group_id && saved.some((row) => (
      entry.amount_minor === row.amountMinor
      && (entry.currency ?? IMPORT_CURRENCY) === IMPORT_CURRENCY
      && entry.account_id !== row.accountId
      && Math.abs(daysBetween(row.date, entry.transaction_date)) <= PARTNER_WINDOW_DAYS
    )))
    .map((entry): TransferCandidateFact => ({
      id: entry.transaction_id,
      accountId: entry.account_id,
      date: entry.transaction_date,
      description: entry.description,
      amountMinor: entry.amount_minor,
      currency: entry.currency ?? IMPORT_CURRENCY,
      direction: entry.entry_type === "transfer" ? entry.transfer_direction : null,
      ownerPersonId: null,
      entryType: entry.entry_type
    }));
  const candidates = new Map<string, TransferCandidateFact>();
  for (const candidate of [...facts.candidates, ...nearFileRows, ...fileFacts]) {
    candidates.set(candidate.id, candidate);
  }
  const pairs = findClearTransferPairs(
    { transfers: [...facts.transfers, ...fileTransfers], candidates: [...candidates.values()], unreliableIds: facts.unreliableIds },
    context
  );

  const rowsById = new Map(offerable.map((row) => [`${FILE_ROW_PREFIX}${row.rowId}`, row]));
  const ledgerById = new Map(input.ledgerRows.map((entry) => [entry.transaction_id, entry]));
  for (const pair of pairs) {
    const fromRow = rowsById.get(pair.fromEntryId);
    const toRow = rowsById.get(pair.toEntryId);
    // One side in this file, the other in the ledger.
    const row = fromRow && !pair.toEntryId.startsWith(FILE_ROW_PREFIX) ? fromRow : toRow && !pair.fromEntryId.startsWith(FILE_ROW_PREFIX) ? toRow : undefined;
    const ledger = row ? ledgerById.get(row === fromRow ? pair.toEntryId : pair.fromEntryId) : undefined;
    if (!row || !ledger) {
      continue;
    }
    row.transferMatch = {
      transactionId: ledger.transaction_id,
      accountId: ledger.account_id,
      accountName: ledger.account_name,
      date: ledger.transaction_date,
      description: ledger.description,
      amountMinor: ledger.amount_minor,
      basis: "clear_pair"
    };
    if (row.rawRow?.[LEAVE_UNLINKED_RAW_KEY] === "1") {
      row.transferMatchDeclined = true;
    }
  }
}
