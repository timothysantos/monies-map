// The new file row that replaces an entry an import removes (the owner's
// Dec 2026 audit: two Citi charges lost their splits when a statement
// replaced their export entries). A removed entry is often the same
// purchase as one new row of the file at its final amount: a
// foreign-currency charge an export listed at an interim amount and the
// statement at the settled one, or a pending hold a later export posts at a
// slightly different amount. Exactly one new row on the same account and in
// the same direction, a few days away, at the same shop and within a tenth
// of the amount is its replacement, and the commit moves the entry's split,
// trip or event, category and note to it. Anything less clear names no
// replacement, and the entry's split is left for the person, as before.
import { compareDescriptionSimilarity, daysBetween, getSignedLedgerAmountMinor } from "./app-repository-helpers";
import { isCardMerchantPrefixMatch } from "./statement-row-matching";
import type { ImportPreviewRowDto } from "../types/dto";

const REPLACEMENT_MAX_DAYS = 7;
const REPLACEMENT_AMOUNT_SHARE = 0.1;
const REPLACEMENT_MIN_AMOUNT_MINOR = 10;
const REPLACEMENT_MIN_DESCRIPTION_SIMILARITY = 0.6;

export interface RemovedEntry {
  transactionId: string;
  accountId: string;
  // The day the bank cleared it (its posted date, else its own date).
  date: string;
  description: string;
  signedAmountMinor: number;
}

/** Removed entry id to the preview row id that replaces it. */
export function findReplacementRows(removed: RemovedEntry[], previewRows: ImportPreviewRowDto[]) {
  const newRows = previewRows.filter((row) => row.commitStatus === "included" && !row.reconciliationTargetTransactionId);
  const isSamePurchase = (entry: RemovedEntry, row: ImportPreviewRowDto) => {
    if (row.accountId !== entry.accountId) {
      return false;
    }
    const rowSignedMinor = getSignedLedgerAmountMinor({ entry_type: row.entryType, transfer_direction: row.transferDirection ?? null, amount_minor: row.amountMinor });
    if (Math.sign(rowSignedMinor) !== Math.sign(entry.signedAmountMinor)) {
      return false;
    }
    const room = Math.max(Math.round(Math.abs(entry.signedAmountMinor) * REPLACEMENT_AMOUNT_SHARE), REPLACEMENT_MIN_AMOUNT_MINOR);
    if (Math.abs(rowSignedMinor - entry.signedAmountMinor) > room) {
      return false;
    }
    if (Math.abs(daysBetween(row.date, entry.date)) > REPLACEMENT_MAX_DAYS) {
      return false;
    }
    return compareDescriptionSimilarity(row.description, entry.description) >= REPLACEMENT_MIN_DESCRIPTION_SIMILARITY
      || isCardMerchantPrefixMatch(row.description, entry.description);
  };
  const links = removed.flatMap((entry) => newRows.filter((row) => isSamePurchase(entry, row)).map((row) => ({ entry, row })));
  const replacements = new Map<string, string>();
  for (const link of links) {
    if (links.filter((other) => other.entry === link.entry || other.row === link.row).length === 1) {
      replacements.set(link.entry.transactionId, link.row.rowId);
    }
  }
  return replacements;
}
