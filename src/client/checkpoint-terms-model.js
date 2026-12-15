// The statement's own terms on Edit checkpoint (Settings › Accounts ›
// Reconcile): the minimum payment and the payment due date. Pure: the
// draft fields, what a save sends, and the hint under each field.
//
// Shown for a card, or for any checkpoint that already has either value
// (an account that is not a card does not get two empty fields).

import { formatMinorInput, parseDraftMoneyInput } from "./formatters";

/**
 * The draft fields for a checkpoint, and what it had when the dialog
 * opened (the hints compare against it).
 * @param {{ minimumPaymentMinor?: number | null, paymentDueDate?: string | null } | null | undefined} checkpoint
 */
export function buildCheckpointTermsDraft(checkpoint) {
  const minimumPaymentMinor = checkpoint?.minimumPaymentMinor ?? null;
  const paymentDueDate = checkpoint?.paymentDueDate ?? null;
  return {
    minimumPayment: minimumPaymentMinor == null ? "" : formatMinorInput(minimumPaymentMinor),
    paymentDue: paymentDueDate ?? "",
    savedTerms: { minimumPaymentMinor, paymentDueDate }
  };
}

/** What a save sends: an empty field is no value (null), never 0. */
export function readCheckpointTermsDraft(dialog) {
  const minimum = String(dialog?.minimumPayment ?? "").trim();
  return {
    minimumPaymentMinor: minimum ? parseDraftMoneyInput(minimum) : null,
    paymentDueDate: dialog?.paymentDue ? dialog.paymentDue : null
  };
}

export function showsCheckpointTerms(dialog) {
  const saved = dialog?.savedTerms;
  return dialog?.accountKind === "credit_card" || saved?.minimumPaymentMinor != null || saved?.paymentDueDate != null;
}

/**
 * The line under each field: "Was {old value}" once changed in the field;
 * nothing while it holds what was saved, or when nothing was saved. (No
 * "from the statement" line: after a hand correction it would be untrue.)
 * @param {any} dialog
 * @param {{ was: (value: string) => string }} copy
 * @param {{ money: (minor: number) => string, date: (value: string) => string }} format
 */
export function describeCheckpointTermsHints(dialog, copy, format) {
  const saved = dialog?.savedTerms ?? { minimumPaymentMinor: null, paymentDueDate: null };
  const draft = readCheckpointTermsDraft(dialog);
  const hint = (savedValue, draftValue, shown) => {
    if (savedValue == null) {
      return null;
    }
    return savedValue === draftValue ? null : copy.was(shown(savedValue));
  };
  return {
    minimum: hint(saved.minimumPaymentMinor, draft.minimumPaymentMinor, format.money),
    due: hint(saved.paymentDueDate, draft.paymentDueDate, format.date)
  };
}
