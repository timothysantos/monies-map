// The split an entry is in, as the Entries delete dialog needs it (owner
// decision, 2026-12-02: "This entry is also in Splits (Okaeri, half each).
// Remove it from Splits too?"). Read-only: the group's name, the payer's
// share and whether a settlement holds the split. A settled split (an active
// simplified settlement or a closed group settle-up, the same lock every
// Splits write checks; split-settlement-lock.ts) is never removed with its
// entry, so the dialog offers only to keep it, and the delete itself refuses
// `withLinkedSplit` for it.

import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { findSplitSettlementLock } from "./split-settlement-lock";

export interface EntryLinkedSplit {
  splitExpenseId: string;
  // Null for a split in no group (Non-group expenses).
  groupName: string | null;
  // The payer's share in basis points; null when the split has more than two
  // shares, so the dialog names only the group.
  payerShareBasisPoints: number | null;
  settled: boolean;
}

export class EntryNotFoundError extends Error {
  constructor() {
    super("Entry not found.");
    this.name = "EntryNotFoundError";
  }
}

export async function readEntryLinkedSplit(db: D1Database, entryId: string): Promise<EntryLinkedSplit | null> {
  const [entry, split] = await Promise.all([
    db.prepare("SELECT id FROM transactions WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, entryId)
      .first<{ id: string }>(),
    db.prepare(`
        SELECT split_expenses.id, split_expenses.split_group_id, split_expenses.payer_person_id, split_groups.group_name
        FROM split_expenses
        LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
        WHERE split_expenses.household_id = ? AND split_expenses.linked_transaction_id = ? AND split_expenses.deleted_at IS NULL
        ORDER BY split_expenses.rowid
        LIMIT 1
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, entryId)
      .first<{ id: string; split_group_id: string | null; payer_person_id: string; group_name: string | null }>()
  ]);
  if (!entry) throw new EntryNotFoundError();
  if (!split) return null;

  const [shares, lock] = await Promise.all([
    db.prepare("SELECT person_id, ratio_basis_points FROM split_expense_shares WHERE split_expense_id = ?")
      .bind(split.id)
      .all<{ person_id: string; ratio_basis_points: number }>(),
    findSplitSettlementLock(db, "expense", split.id)
  ]);
  const payerShare = shares.results.length === 2
    ? shares.results.find((share) => share.person_id === split.payer_person_id)
    : undefined;

  return {
    splitExpenseId: split.id,
    groupName: split.split_group_id ? split.group_name : null,
    payerShareBasisPoints: payerShare ? Number(payerShare.ratio_basis_points) : null,
    settled: Boolean(lock)
  };
}
