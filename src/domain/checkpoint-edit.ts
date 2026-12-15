// What a person may change on a saved statement checkpoint (Settings ›
// Accounts › Reconcile › Edit checkpoint), checked before anything is
// written. The minimum payment and the payment due date are the
// statement's own terms; the import reads them, and a person corrects one
// the import read wrongly. Pure: no database.

export class CheckpointChangeRefused extends Error {}

// Undo of a save whose checkpoint is no longer what that save wrote (an
// import saved the month since, another save, or this Undo already ran).
export class CheckpointUndoConflict extends Error {
  constructor() {
    super("This statement checkpoint has changed since it was saved, so it was not put back.");
  }
}

// The marker a save or Undo writes as the row's updated_at: a millisecond
// time, never the database's second-only CURRENT_TIMESTAMP, so a later
// write by anything else (an import) never carries the same marker.
export const newCheckpointMarker = () => new Date().toISOString();

export function readCheckpointMarker(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new CheckpointChangeRefused("That checkpoint could not be put back.");
  }
  return value;
}

// A checkpoint as stored, for Undo: exactly what the save replaced.
export type CheckpointSnapshot = {
  statementStartDate: string | null;
  statementEndDate: string | null;
  // Stored as the account keeps it (card balances bank-facing), never
  // through the save's input sign rule again.
  statementBalanceMinor: number;
  paymentDueDate: string | null;
  minimumPaymentMinor: number | null;
  note: string | null;
};

// S$100 million: far past any card minimum, short of float trouble.
const MAX_AMOUNT_MINOR = 10_000_000_000;
const NOTE_MAX_LENGTH = 2000;

// YYYY-MM-DD that names a day on the calendar (no 30 February).
export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function readCheckpointMonth(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new CheckpointChangeRefused("The statement month must be a month, like 2026-12.");
  }
  return value;
}

// undefined: not sent, keep what is saved. null: cleared, save no value.
function readMinimum(value: unknown): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === "") {
    return null;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_AMOUNT_MINOR) {
    throw new CheckpointChangeRefused("The minimum payment must be an amount of zero or more.");
  }
  return value;
}

function readDueDate(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === "") {
    return null;
  }
  if (typeof value !== "string" || !isCalendarDate(value)) {
    throw new CheckpointChangeRefused("The payment due date must be a real date.");
  }
  return value;
}

export function readCheckpointTermsInput(input: { minimumPaymentMinor?: unknown; paymentDueDate?: unknown }) {
  return {
    minimumPaymentMinor: readMinimum(input.minimumPaymentMinor),
    paymentDueDate: readDueDate(input.paymentDueDate)
  };
}

export function readCheckpointBalanceMinor(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_AMOUNT_MINOR) {
    throw new CheckpointChangeRefused("The statement ending balance must be an amount.");
  }
  return Math.round(value);
}

// The snapshot Undo sends back: null (there was no checkpoint) or every
// field checked like a save. Anything else is refused.
export function readCheckpointSnapshot(value: unknown): CheckpointSnapshot | null {
  if (value === null) {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CheckpointChangeRefused("That checkpoint could not be put back.");
  }
  const snapshot = value as Record<string, unknown>;
  const balance = snapshot.statementBalanceMinor;
  if (typeof balance !== "number" || !Number.isInteger(balance) || Math.abs(balance) > MAX_AMOUNT_MINOR) {
    throw new CheckpointChangeRefused("That checkpoint could not be put back.");
  }
  const optionalDate = (field: unknown) => {
    if (field == null || field === "") return null;
    if (typeof field !== "string" || !isCalendarDate(field)) {
      throw new CheckpointChangeRefused("That checkpoint could not be put back.");
    }
    return field;
  };
  const note = snapshot.note;
  if (note != null && (typeof note !== "string" || note.length > NOTE_MAX_LENGTH)) {
    throw new CheckpointChangeRefused("That checkpoint could not be put back.");
  }
  const terms = readCheckpointTermsInput({
    minimumPaymentMinor: snapshot.minimumPaymentMinor ?? null,
    paymentDueDate: snapshot.paymentDueDate ?? null
  });
  return {
    statementStartDate: optionalDate(snapshot.statementStartDate),
    statementEndDate: optionalDate(snapshot.statementEndDate),
    statementBalanceMinor: balance,
    paymentDueDate: terms.paymentDueDate ?? null,
    minimumPaymentMinor: terms.minimumPaymentMinor ?? null,
    note: note ? note : null
  };
}
