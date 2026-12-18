import { sheetSwipeCopy as copy } from "./copy/sheet-swipe-copy";

// What every sheet and dialog frame shares in the new look (design.md "New
// look", "Sheets, dialogs and buttons"; new-look-sheet.css draws it): the
// way out is a word at the top left instead of a round ×, and the sheet's
// first field takes focus when it opens, so typing starts at once. The
// frames (EntryMobileSheet, SheetDialog, PickerSheet) use these only while
// the new look is on; with it off they are as they were.

// The fields a sheet is for: one the sheet names (`data-autofocus`), else
// the first text field, number field or note. A choice (a select, a
// checkbox, a date) is not typed into, so it never takes focus on open; a
// search inside a list (role=combobox) is the list's own and stays as it is.
export const FIRST_FIELD_SELECTOR = [
  "[data-autofocus]",
  "input:not([type])",
  "input[type=text]",
  "input[type=number]",
  "input[type=email]",
  "input[type=tel]",
  "input[type=url]",
  "textarea"
].join(", ");

/**
 * Whether a field found by FIRST_FIELD_SELECTOR can take focus on open:
 * not disabled, not read-only, not hidden, not a list's search.
 * @param {{ disabled?: boolean, readOnly?: boolean, hidden?: boolean, role?: string | null, autofocus?: boolean, drawn?: boolean }} field
 */
export function canTakeOpenFocus(field) {
  if (!field || field.disabled || field.hidden || field.drawn === false) return false;
  if (field.autofocus) return true;
  if (field.readOnly) return false;
  return field.role !== "combobox";
}

/**
 * The first field in `root` that takes focus on open, or null.
 * @param {Element | null} root
 */
export function findFirstField(root) {
  if (!root) return null;
  for (const node of root.querySelectorAll(FIRST_FIELD_SELECTOR)) {
    if (!(node instanceof HTMLElement)) continue;
    const field = /** @type {HTMLInputElement} */ (node);
    if (canTakeOpenFocus({
      disabled: Boolean(field.disabled),
      readOnly: Boolean(field.readOnly),
      hidden: field.type === "hidden",
      role: field.getAttribute("role"),
      autofocus: field.hasAttribute("data-autofocus"),
      // Inside a closed fold (More details) or display: none: not drawn.
      drawn: field.getClientRects().length > 0
    })) {
      return field;
    }
  }
  return null;
}

/**
 * Focuses the sheet's first field, else the sheet itself (no ring: the
 * frame is not a control). Returns the element focused.
 * @param {HTMLElement} sheet
 * @param {Element | null} [body] where the fields are; the sheet by default
 */
export function focusFirstField(sheet, body = sheet) {
  const field = findFirstField(body);
  (field ?? sheet).focus({ preventScroll: true });
  return field ?? sheet;
}

/**
 * The way out of a sheet in the new look: a plain word at its top left.
 * Its name keeps the frame's close label ("Close edit entry"), which starts
 * with the word it shows.
 * @param {{ label: string, disabled?: boolean, onClose: () => void, className?: string }} props
 */
export function SheetCloseWord({ label, disabled = false, onClose, className = "" }) {
  return (
    <button
      type="button"
      className={`nl-sheet-close${className ? ` ${className}` : ""}`}
      aria-label={label}
      disabled={disabled}
      onClick={onClose}
    >
      {copy.closeWord}
    </button>
  );
}
