// Edit checkpoint's minimum payment and payment due fields (Settings ›
// Accounts › Reconcile): the draft, what a save sends (an empty field is no
// value, never 0), when the fields show, and the hint under each.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCheckpointTermsDraft,
  describeCheckpointTermsHints,
  readCheckpointTermsDraft,
  showsCheckpointTerms
} from "../src/client/checkpoint-terms-model.js";
import { buildReconciliationDialog } from "../src/client/settings-workflow.js";

const copy = { fromStatement: "From the statement", was: (value) => `Was ${value}` };
const format = { money: (minor) => `$${(minor / 100).toFixed(2)}`, date: (value) => `on ${value}` };

test("the dialog opens on the latest checkpoint's minimum and due date", () => {
  const dialog = buildReconciliationDialog({
    id: "acct-ocbc", name: "OCBC 365", kind: "credit_card", latestCheckpointMonth: "2026-12",
    checkpointHistory: [
      { month: "2026-11", minimumPaymentMinor: 5000, paymentDueDate: "2026-12-05", statementBalanceMinor: 0 },
      { month: "2026-12", minimumPaymentMinor: 491230, paymentDueDate: "2027-01-05", statementBalanceMinor: -84216 }
    ]
  }, (minor) => String(minor));
  assert.equal(dialog.minimumPayment, "4912.30");
  assert.equal(dialog.paymentDue, "2027-01-05");
  assert.deepEqual(dialog.savedTerms, { minimumPaymentMinor: 491230, paymentDueDate: "2027-01-05" });
});

test("unchanged fields say From the statement; a changed one says what it was", () => {
  const dialog = { accountKind: "credit_card", ...buildCheckpointTermsDraft({ minimumPaymentMinor: 491230, paymentDueDate: "2027-01-05" }) };
  assert.deepEqual(describeCheckpointTermsHints(dialog, copy, format), { minimum: "From the statement", due: "From the statement" });
  // The same amount typed differently is unchanged.
  assert.equal(describeCheckpointTermsHints({ ...dialog, minimumPayment: "4912.3" }, copy, format).minimum, "From the statement");
  assert.deepEqual(describeCheckpointTermsHints({ ...dialog, minimumPayment: "0.00", paymentDue: "2027-01-06" }, copy, format), {
    minimum: "Was $4912.30",
    due: "Was on 2027-01-05"
  });
  assert.equal(describeCheckpointTermsHints({ ...dialog, minimumPayment: "" }, copy, format).minimum, "Was $4912.30");
  // Nothing saved: no hint, whatever is typed.
  const empty = { accountKind: "credit_card", ...buildCheckpointTermsDraft(null), minimumPayment: "10" };
  assert.deepEqual(describeCheckpointTermsHints(empty, copy, format), { minimum: null, due: null });
});

test("a save sends the typed amount, 0 as 0, and an empty field as no value (null), never 0", () => {
  assert.deepEqual(readCheckpointTermsDraft({ minimumPayment: "4,912.30", paymentDue: "2027-01-05" }), { minimumPaymentMinor: 491230, paymentDueDate: "2027-01-05" });
  assert.deepEqual(readCheckpointTermsDraft({ minimumPayment: "0.00", paymentDue: "2027-01-05" }), { minimumPaymentMinor: 0, paymentDueDate: "2027-01-05" });
  assert.deepEqual(readCheckpointTermsDraft({ minimumPayment: "  ", paymentDue: "" }), { minimumPaymentMinor: null, paymentDueDate: null });
});

test("the two fields show for a card, or for any checkpoint that has either value; not for a bank account without them", () => {
  assert.equal(showsCheckpointTerms({ accountKind: "credit_card", ...buildCheckpointTermsDraft(null) }), true);
  assert.equal(showsCheckpointTerms({ accountKind: "bank", ...buildCheckpointTermsDraft(null) }), false);
  assert.equal(showsCheckpointTerms({ accountKind: "bank", ...buildCheckpointTermsDraft({ paymentDueDate: "2027-01-05" }) }), true);
  assert.equal(showsCheckpointTerms({ accountKind: "bank", ...buildCheckpointTermsDraft({ minimumPaymentMinor: 0 }) }), true);
});
