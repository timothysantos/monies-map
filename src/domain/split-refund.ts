// Split refunds (DOMAIN.md "Split Refund"). A refund of a shared purchase goes
// on Splits as a credit against that purchase: a split row whose total and
// shares are negative, in the same proportion as the purchase's shares, so
// each person gets back the part of the refund their share paid for. This
// file holds the rules; it is pure (no reads, no writes, no AI):
// - which purchase a refund looks like it refunds (findSplitRefundSuggestions),
//   the check on the Splits page's "Things to check" line, and
// - what the refund's shares are and when it is refused (planSplitRefund),
//   which the command (addRefundToSplitsRecord) applies.
// The page read (pages/usually-shared.ts) and the command load the inputs.

import { normalizeDescriptionForMatch } from "./app-repository-helpers";
import { rebalanceSplitSharesForTotal, type SplitShareAllocation } from "./split-allocation";
import { normalizeSplitCurrency } from "./split-currency";

export const SPLIT_REFUND_POLICY = Object.freeze({
  // How far back a refund may be to be offered on the check.
  refundDays: 120,
  // A refund counts only this long after the purchase it refunds.
  purchaseWindowDays: 180,
  // The pairs read (refund, purchase) is bounded; the newest refunds first.
  maxPairs: 400,
  // At most this many refunds are shown on the check.
  maxShown: 20
});

export const SPLIT_REFUND_TOO_LARGE = "This refund is more than what is left of the purchase it refunds on Splits.";

// Words a bank adds to a refund line that the purchase line does not have.
const REFUND_WORDS = new Set([
  "refund", "refunds", "refunded", "rfnd", "rfd", "reversal", "reversed", "rev", "credit", "cr",
  "return", "returned", "cancel", "cancelled", "canceled", "cancellation", "void", "adj", "adjustment"
]);

// The shop a refund or purchase line names: its first two words, without the
// refund words and long numbers (a booking or card number). "" when nothing
// usable is left.
export function refundShopKey(description: string | null | undefined): string[] {
  return normalizeDescriptionForMatch(description ?? "")
    .split(" ")
    .filter((token) => token && !REFUND_WORDS.has(token) && !/^\d{4,}$/.test(token) && /[a-z]/.test(token))
    .slice(0, 2);
}

// The same shop: the first words agree, as far as the shorter line goes, and
// the first word is a real word (3 letters or more).
export function sameRefundShop(refundDescription: string, purchaseDescription: string) {
  const refund = refundShopKey(refundDescription);
  const purchase = refundShopKey(purchaseDescription);
  const length = Math.min(refund.length, purchase.length);
  if (!length || refund[0].length < 3) return false;
  for (let index = 0; index < length; index += 1) {
    if (refund[index] !== purchase[index]) return false;
  }
  return true;
}

export interface SplitRefundPurchase {
  totalAmountMinor: number;
  currency: string;
  // Shares in split-share people order (owner, partner).
  shares: SplitShareAllocation[];
  // What earlier refunds already credited (a positive number).
  refundedMinor: number;
}

export type SplitRefundPlan =
  | { ok: true; totalAmountMinor: number; shares: SplitShareAllocation[] }
  | { ok: false; reason: string };

// The refund's split row: the purchase's own proportion applied to the refund
// amount (an even purchase gives an even refund), stored negative. A refund
// larger than what is left of the purchase (its total less earlier refunds),
// in another currency, or of a purchase with no amount is refused.
export function planSplitRefund(input: { purchase: SplitRefundPurchase; refundAmountMinor: number; refundCurrency: string }): SplitRefundPlan {
  const amount = Math.abs(Math.round(Number(input.refundAmountMinor ?? 0)));
  const { purchase } = input;
  if (!(amount > 0)) return { ok: false, reason: "This refund has no amount." };
  if (!(purchase.totalAmountMinor > 0) || purchase.shares.length !== 2) {
    return { ok: false, reason: "Only a shared purchase on Splits can take a refund." };
  }
  if (normalizeSplitCurrency(purchase.currency) !== normalizeSplitCurrency(input.refundCurrency)) {
    return { ok: false, reason: "This refund is in a different currency from the purchase it refunds." };
  }
  if (amount > purchase.totalAmountMinor - Math.max(0, purchase.refundedMinor)) {
    return { ok: false, reason: SPLIT_REFUND_TOO_LARGE };
  }
  const positive = rebalanceSplitSharesForTotal(purchase.shares, amount);
  return {
    ok: true,
    totalAmountMinor: -amount,
    shares: positive.map((share) => ({ ratioBasisPoints: share.ratioBasisPoints, amountMinor: -share.amountMinor }))
  };
}

// One (refund, purchase) pair the page read found: an entry of money in that
// is on no split, and a shared purchase on Splits before it in the same
// currency, no smaller than it.
export interface SplitRefundPairRow {
  refundEntryId: string;
  refundDate: string;
  refundDescription: string;
  refundAmountMinor: number;
  currency: string;
  purchaseSplitExpenseId: string;
  purchaseDate: string;
  purchaseDescription: string;
  purchaseTotalMinor: number;
  purchaseRefundedMinor: number;
  groupId: string | null;
  groupName: string | null;
  // The purchase's first person's share; the second person has the rest.
  firstBasisPoints: number;
  firstPersonName: string;
  secondPersonName: string;
}

export interface SplitRefundSuggestion {
  refundEntryId: string;
  refundDate: string;
  refundDescription: string;
  refundAmountMinor: number;
  currency: string;
  purchaseSplitExpenseId: string;
  purchaseDate: string;
  purchaseDescription: string;
  purchaseTotalMinor: number;
  groupId: string;
  groupName: string;
  firstBasisPoints: number;
  firstPersonName: string;
  secondPersonName: string;
}

// The check: each refund at most once, against the purchase it most likely
// refunds (the same shop, the latest purchase before it with room left for
// it). A refund already on Splits never reaches here (the read leaves it out).
export function findSplitRefundSuggestions(pairs: SplitRefundPairRow[]): SplitRefundSuggestion[] {
  const best = new Map<string, SplitRefundPairRow>();
  for (const pair of pairs) {
    if (pair.refundDate < pair.purchaseDate) continue;
    if (pair.refundAmountMinor > pair.purchaseTotalMinor - Math.max(0, pair.purchaseRefundedMinor)) continue;
    if (!sameRefundShop(pair.refundDescription, pair.purchaseDescription)) continue;
    const current = best.get(pair.refundEntryId);
    if (!current
      || pair.purchaseDate > current.purchaseDate
      || (pair.purchaseDate === current.purchaseDate && pair.purchaseSplitExpenseId < current.purchaseSplitExpenseId)) {
      best.set(pair.refundEntryId, pair);
    }
  }
  return [...best.values()]
    .sort((left, right) => right.refundDate.localeCompare(left.refundDate) || left.refundEntryId.localeCompare(right.refundEntryId))
    .slice(0, SPLIT_REFUND_POLICY.maxShown)
    .map((pair) => ({
      refundEntryId: pair.refundEntryId,
      refundDate: pair.refundDate,
      refundDescription: pair.refundDescription,
      refundAmountMinor: pair.refundAmountMinor,
      currency: normalizeSplitCurrency(pair.currency),
      purchaseSplitExpenseId: pair.purchaseSplitExpenseId,
      purchaseDate: pair.purchaseDate,
      purchaseDescription: pair.purchaseDescription,
      purchaseTotalMinor: pair.purchaseTotalMinor,
      groupId: pair.groupId ?? "split-group-none",
      groupName: pair.groupName ?? "Non-group expenses",
      firstBasisPoints: pair.firstBasisPoints,
      firstPersonName: pair.firstPersonName,
      secondPersonName: pair.secondPersonName
    }));
}
