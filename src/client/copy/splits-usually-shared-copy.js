// "Usually shared, not on Splits yet" (the Splits page's lazy section,
// splits-usually-shared.jsx; DOMAIN.md "Usually Shared"). Plain words: what
// the person did with their money, then the count. It ships with the lazy
// Splits route, never with the first screen.
import { countOf } from "./wording";

const entries = (count) => countOf(count, "entry", "entries");

export const usuallySharedCopy = {
  title: "Usually shared, not on Splits yet",
  summary: (entryCount, shopCount) => `You usually share these: ${entries(entryCount)} at ${countOf(shopCount, "shop")}.`,
  review: "Review",
  hide: "Hide",
  sheetTitle: "Usually shared",
  sheetHint: "Past purchases at shops you usually split. Untick any you paid for alone, then add the rest.",
  close: "Close",
  entriesCount: entries,
  // The small tag on a shop's card: who paid.
  paid: (name) => `${name} paid`,
  // "Usually half each in Baby River." / "Usually Tim 70% and Joyce 30% in Baby River."
  // Half each names no one: the card's tag says who paid.
  usually: ({ ownerName, otherPersonName, groupName, basisPoints, inGroup }) => {
    const percent = Math.round(basisPoints / 100);
    const share = percent === 50 ? "half each" : `${ownerName} ${percent}% and ${otherPersonName} ${100 - percent}%`;
    return `Usually ${share}${inGroup ? ` in ${groupName}` : ""}.`;
  },
  evidence: ({ evidenceCount, matchedCount, matchedBy }) => (
    matchedBy === "category"
      ? `Shared ${evidenceCount} of ${matchedCount} similar purchases.`
      : `Shared ${evidenceCount} of ${matchedCount} times.`
  ),
  add: (count) => `Add ${count}`,
  confirmAll: (count) => `Yes, add all ${count}`,
  confirmHint: (count) => `This puts ${entries(count)} on Splits at once.`,
  cancel: "Cancel",
  adding: "Adding...",
  includeEntry: (description, date) => `Include ${description} on ${date}`,
  added: (count) => `Added ${entries(count)} to Splits.`,
  undo: "Undo",
  undoing: "Taking back...",
  undone: "Taken back off Splits.",
  notAdded: (count) => `${entries(count)} could not be added.`,
  failed: "These could not be added to Splits. Nothing was changed.",
  undoFailed: "These could not be taken back off Splits. Nothing was changed.",
  loadFailed: "The usual list could not be loaded.",
  // Refunds of shared purchases, not on Splits yet (DOMAIN.md "Split Refund").
  // NEW WORDING: waiting for the owner's approval.
  refundsTitle: "Refunds not on Splits yet",
  refundsSummary: (count) => `${countOf(count, "refund")} of shared purchases. Add ${count === 1 ? "it" : "them"} so each of you gets your part back.`,
  // "Refund of SINGAPORE AIRLINES on 23 Oct, shared half each." /
  // "Refund of IKEA on 2 Nov, shared Tim 70% and Joyce 30%."
  refundOf: ({ purchaseDescription, purchaseDate, firstPersonName, secondPersonName, firstBasisPoints }) => {
    const percent = Math.round(firstBasisPoints / 100);
    const share = percent === 50 ? "half each" : `${firstPersonName} ${percent}% and ${secondPersonName} ${100 - percent}%`;
    return `Refund of ${purchaseDescription} on ${purchaseDate}, shared ${share}.`;
  },
  addRefund: "Add to Splits",
  refundAdded: "Added the refund to Splits.",
  refundFailed: "This refund could not be added to Splits. Nothing was changed."
};
