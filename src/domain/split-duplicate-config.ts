// "Entered twice in Splits" (the check-up's duplicate_split finding) beyond
// the exact same day and amount: a record typed by hand or sent by another
// app next to the bank-linked record of the same purchase. Every figure the
// wider check uses lives here or is reused from the receipt rules, so a
// change is one line.
import {
  RECEIPT_MATCH_ESTIMATE_MIN_MINOR,
  RECEIPT_MATCH_ESTIMATE_OVER,
  RECEIPT_MATCH_ESTIMATE_UNDER
} from "./receipt-batch-config";

// How many days apart the two records may be dated. A receipt is dated the
// day of the meal or the check-out, while the card can charge the hotel at
// check-in: the real case was a hotel typed on 19 Nov whose bank row is 15 Nov.
export const SPLIT_TWIN_MAX_DAY_DISTANCE = 4;

// How far the bank-linked record's amount may sit from the hand-typed one's:
// the Foreign Currency Estimate tolerance (DOMAIN.md), because the typed
// record is the receipt's amount at a guessed rate and the bank's is what was
// charged (at most 5% over, 2% under, at least 10 cents either way).
export const SPLIT_TWIN_AMOUNT_OVER = RECEIPT_MATCH_ESTIMATE_OVER;
export const SPLIT_TWIN_AMOUNT_UNDER = RECEIPT_MATCH_ESTIMATE_UNDER;
export const SPLIT_TWIN_AMOUNT_MIN_MINOR = RECEIPT_MATCH_ESTIMATE_MIN_MINOR;

// Two records split between the same people "the same way" when each
// person's part of the total differs by at most this many basis points
// (1%: the cent a rounding moves on a small total, or a share rebuilt from
// a slightly different amount).
export const SPLIT_TWIN_SHARE_TOLERANCE_BASIS_POINTS = 100;
