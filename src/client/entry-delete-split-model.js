import { entriesMessages } from "./copy/en-SG-entries";

const copy = entriesMessages.editCard.deleteLinkedSplit;

// What the Entries delete dialog says about the split an entry is in (owner,
// 2026-12-02). `linkedSplit` is the server's read (POST
// /api/entries/linked-split), or the entry's own split fields when that read
// failed; null means the entry is in no split and the dialog is the plain
// "Delete entry?".
//
// Returns the note under the entry and which choices it offers:
// - open split: "Remove from both" (primary) and "Keep it in Splits";
// - settled split: only "Keep it in Splits", so a settled balance never
//   changes with a delete.

/**
 * @param {{ groupName?: string | null, payerShareBasisPoints?: number | null, settled?: boolean } | null | undefined} linkedSplit
 */
export function describeEntryDeleteSplit(linkedSplit) {
  if (!linkedSplit) {
    return null;
  }
  const label = linkedSplitLabel(linkedSplit);
  return linkedSplit.settled
    ? { settled: true, note: copy.settled(label), primaryLabel: copy.keepInSplits, secondaryLabel: null }
    : { settled: false, note: copy.question(label), primaryLabel: copy.removeBoth, secondaryLabel: copy.keepInSplits };
}

// "Okaeri, half each", "Okaeri, 70/30", "half each" (no group), "Okaeri"
// (more than two shares or the share unknown).
/**
 * @param {{ groupName?: string | null, payerShareBasisPoints?: number | null }} linkedSplit
 */
export function linkedSplitLabel(linkedSplit) {
  const groupName = linkedSplit.groupName && linkedSplit.groupName !== "Non-group expenses" ? linkedSplit.groupName : "";
  const basisPoints = linkedSplit.payerShareBasisPoints;
  const percent = typeof basisPoints === "number" && Number.isFinite(basisPoints) ? Math.round(basisPoints / 100) : null;
  const share = percent == null ? "" : percent === 50 ? copy.halfEach : copy.shareLabel(percent);
  return [groupName, share].filter(Boolean).join(", ");
}
