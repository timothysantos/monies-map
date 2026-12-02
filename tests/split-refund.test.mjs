// The pure split refund rules (src/domain/split-refund.ts, DOMAIN.md "Split
// Refund"): which purchase a refund looks like it refunds, the credit's
// shares, and when a refund is refused.
import assert from "node:assert/strict";
import test from "node:test";

import { findSplitRefundSuggestions, planSplitRefund, sameRefundShop, SPLIT_REFUND_TOO_LARGE } from "../src/domain/split-refund.ts";

test("a refund line matches its purchase's shop despite refund words and booking numbers", () => {
  assert.equal(sameRefundShop("SINGAPORE AIRLINES REFUND 6181234567", "SINGAPORE AIRLINES 6189999999"), true);
  assert.equal(sameRefundShop("IKEA TAMPINES CR", "IKEA Tampines"), true);
  assert.equal(sameRefundShop("REVERSAL GRAB*FOOD", "GRAB*FOOD 123456"), true);
  assert.equal(sameRefundShop("SCOOT TIGERAIR REFUND", "SINGAPORE AIRLINES"), false);
  assert.equal(sameRefundShop("IKEA ALEXANDRA", "IKEA TAMPINES"), false);
  // Nothing usable left: never a match.
  assert.equal(sameRefundShop("REFUND 123456", "REFUND 123456"), false);
});

const evenPurchase = {
  totalAmountMinor: 120_000,
  currency: "SGD",
  shares: [{ ratioBasisPoints: 5000, amountMinor: 60_000 }, { ratioBasisPoints: 5000, amountMinor: 60_000 }],
  refundedMinor: 0
};

test("a refund copies the purchase's proportion as a negative credit", () => {
  assert.deepEqual(planSplitRefund({ purchase: evenPurchase, refundAmountMinor: 80_001, refundCurrency: "sgd" }), {
    ok: true,
    totalAmountMinor: -80_001,
    shares: [{ ratioBasisPoints: 5000, amountMinor: -40_000 }, { ratioBasisPoints: 5000, amountMinor: -40_001 }]
  });
  const uneven = { ...evenPurchase, totalAmountMinor: 10_000, shares: [{ ratioBasisPoints: 7000, amountMinor: 7_000 }, { ratioBasisPoints: 3000, amountMinor: 3_000 }] };
  assert.deepEqual(planSplitRefund({ purchase: uneven, refundAmountMinor: 3_000, refundCurrency: "SGD" }).shares, [
    { ratioBasisPoints: 7000, amountMinor: -2_100 },
    { ratioBasisPoints: 3000, amountMinor: -900 }
  ]);
});

test("a refund larger than what is left, in another currency or of nothing is refused", () => {
  assert.deepEqual(planSplitRefund({ purchase: evenPurchase, refundAmountMinor: 120_001, refundCurrency: "SGD" }), { ok: false, reason: SPLIT_REFUND_TOO_LARGE });
  assert.deepEqual(planSplitRefund({ purchase: { ...evenPurchase, refundedMinor: 80_000 }, refundAmountMinor: 40_001, refundCurrency: "SGD" }), { ok: false, reason: SPLIT_REFUND_TOO_LARGE });
  assert.equal(planSplitRefund({ purchase: { ...evenPurchase, refundedMinor: 80_000 }, refundAmountMinor: 40_000, refundCurrency: "SGD" }).ok, true);
  assert.equal(planSplitRefund({ purchase: evenPurchase, refundAmountMinor: 1_000, refundCurrency: "JPY" }).ok, false);
  assert.equal(planSplitRefund({ purchase: evenPurchase, refundAmountMinor: 0, refundCurrency: "SGD" }).ok, false);
});

const pair = (overrides) => ({
  refundEntryId: "r1",
  refundDate: "2026-11-20",
  refundDescription: "SINGAPORE AIRLINES REFUND",
  refundAmountMinor: 6_000,
  currency: "sgd",
  purchaseSplitExpenseId: "p1",
  purchaseDate: "2026-10-01",
  purchaseDescription: "SINGAPORE AIRLINES",
  purchaseTotalMinor: 120_000,
  purchaseRefundedMinor: 0,
  groupId: null,
  groupName: null,
  firstBasisPoints: 5000,
  firstPersonName: "Tim",
  secondPersonName: "Joyce",
  ...overrides
});

test("the check names each refund once, against the latest matching purchase with room for it", () => {
  const found = findSplitRefundSuggestions([
    pair({ purchaseSplitExpenseId: "older", purchaseDate: "2026-09-01" }),
    pair({ purchaseSplitExpenseId: "latest", purchaseDate: "2026-10-15" }),
    pair({ purchaseSplitExpenseId: "full", purchaseDate: "2026-11-01", purchaseRefundedMinor: 118_000 }),
    pair({ purchaseSplitExpenseId: "other-shop", purchaseDate: "2026-11-10", purchaseDescription: "SCOOT" }),
    pair({ refundEntryId: "r2", refundDate: "2026-09-01", purchaseDate: "2026-10-01" })
  ]);
  assert.deepEqual(found.map((refund) => [refund.refundEntryId, refund.purchaseSplitExpenseId, refund.groupId, refund.groupName, refund.currency]), [
    ["r1", "latest", "split-group-none", "Non-group expenses", "SGD"]
  ]);
});
