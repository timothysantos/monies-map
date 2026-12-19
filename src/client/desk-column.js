import { useEffect, useRef } from "react";

import { PAGE_FLAG, holdPageFlag } from "./page-flags";

// A Radix dialog on the new look's desk is the right column beside the page
// (design.md "New Look", "Desktop"): not modal and with no backdrop, so the
// page stays usable. These two give it what the modal scope gave it: focus
// moved in as it opens, and given back to what had it as it closes. With
// nothing changed, Escape and a click on the page still close it (Radix's
// own dismiss); with changes, the sheet's swipe hook keeps it open and
// Escape asks first (sheet-swipe.jsx `deskColumn`).

/** onOpenAutoFocus: the dialog itself takes focus on the desk, unless a field in it already has it. */
export function focusDeskColumn(event, inDeskColumn) {
  event.preventDefault();
  const content = event.currentTarget;
  if (inDeskColumn && content instanceof HTMLElement && !content.contains(document.activeElement)) {
    content.focus({ preventScroll: true });
  }
}

/**
 * While open on the desk it marks the column as in use (page-flags.js
 * deskColumn: the column's note steps aside), and returns the
 * onCloseAutoFocus that gives focus back to what had it as the dialog
 * opened (a dialog that is not modal returns focus only to a visible
 * Dialog.Trigger by itself). Elsewhere it returns `onCloseAutoFocus` as is.
 */
export function useDeskReturnFocus(open, inDeskColumn, onCloseAutoFocus = undefined) {
  const openerRef = useRef(/** @type {Element | null} */ (null));
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") {
    openerRef.current = document.activeElement;
  }
  wasOpen.current = Boolean(open);
  const inColumnNow = Boolean(open) && inDeskColumn;
  useEffect(() => (inColumnNow ? holdPageFlag(PAGE_FLAG.deskColumn) : undefined), [inColumnNow]);
  if (!inDeskColumn) return onCloseAutoFocus;
  return (event) => {
    onCloseAutoFocus?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    const opener = openerRef.current;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  };
}
