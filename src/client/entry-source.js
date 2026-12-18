import { entriesMessages } from "./copy/en-SG-entries";

// Added by (DOMAIN.md): the server sends `addedBy` ("apple_pay_shortcut" or
// "ask") for an entry an in-app tool saved, never the reference behind it.
// These turn it into the words and glyph each surface shows.
const copy = entriesMessages.source;

const PROVISIONAL_LABELS = {
  apple_pay_shortcut: copy.applePayProvisional,
  ask: copy.askProvisional
};

const ADDED_BY_LABELS = {
  apple_pay_shortcut: copy.applePayShortcut,
  ask: copy.ask
};

const GLYPHS = {
  apple_pay_shortcut: { kind: "apple-pay", label: copy.addedWithApplePay },
  ask: { kind: "ask", label: copy.addedInAsk }
};

/**
 * The bank state chip's words: a provisional entry a tool saved names the
 * tool ("Apple Pay · not checked yet"); a certified one and any other entry
 * keep their bank state label ("Statement certified", "Not checked by the
 * bank yet").
 * @param {{ addedBy?: string, bankCertificationStatus?: string, sourceLink?: { label: string } }} entry
 * @param {string} bankStateLabel
 */
export function bankStateChipLabel(entry, bankStateLabel) {
  if (entry?.bankCertificationStatus === "statement_certified") {
    return bankStateLabel;
  }
  // Purchases from another app (DOMAIN.md "Assistant Intake"): named after
  // the sender when its link back was kept.
  if (entry?.addedBy === "receipt") {
    return copy.fromAppProvisional(entry.sourceLink?.label ?? "");
  }
  return PROVISIONAL_LABELS[entry?.addedBy] ?? bankStateLabel;
}

/**
 * "Apple Pay shortcut", "Ask", the sending app's name (or "Another app"), or
 * null when the source is not known.
 * @param {string | null | undefined} addedBy
 * @param {{ label: string } | null} [sourceLink]
 */
export function addedByLabel(addedBy, sourceLink = null) {
  if (addedBy === "receipt") return copy.fromApp(sourceLink?.label ?? "");
  return ADDED_BY_LABELS[addedBy] ?? null;
}

/**
 * The Edit entry card's folded More details hint: the rows it holds, with
 * "added by" when the entry has an Added by row. A statement-certified
 * entry's date and wallet are locked chips, so they are not folded there.
 * @param {{ locked?: boolean, addedBy?: string | null }} options
 */
export function moreDetailsSummary({ locked = false, addedBy = null }) {
  const editCopy = entriesMessages.editCard;
  if (addedByLabel(addedBy)) {
    return locked ? editCopy.moreDetailsLockedAddedBy : editCopy.moreDetailsOpenAddedBy;
  }
  return locked ? editCopy.moreDetailsLocked : editCopy.moreDetailsOpen;
}

/** The list row glyph ({ kind, label }), or null. */
export function addedByGlyph(addedBy) {
  return GLYPHS[addedBy] ?? null;
}
