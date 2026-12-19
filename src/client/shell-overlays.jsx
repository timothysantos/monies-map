import { useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";

// The shell's overlays, loaded after the first screen (shell-overlays-loader.js).
// Each is controlled by its first-screen owner, which also renders the
// trigger button itself, so the button reads the same before and after this
// chunk arrives. The new look draws both with its one sheet frame
// (new-look-sheet.css): `shell-popover` and the dialog's own classes.

// The new look is on (new-look-switch.js marks <html>); read from the page
// so this chunk keeps importing nothing of the first screen.
function newLookOn() {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-new-look");
}

/**
 * A popover under the shell's trigger: the month pickers and "More pages".
 * @param {{ open: boolean, onOpenChange: (open: boolean) => void, modal?: boolean, trigger: import("react").ReactElement, className: string, align: "start" | "center" | "end", children: import("react").ReactNode }} props
 */
export function ShellPopover({ open, onOpenChange, modal = false, trigger, className, align, children }) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={newLookOn() ? `shell-popover ${className}` : className} sideOffset={10} align={align}>
          {children}
          <Popover.Arrow className="category-popover-arrow" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The phone's View and scope dialog behind the floating bar's trigger.
 * @param {{ open: boolean, onOpenChange: (open: boolean) => void, trigger: import("react").ReactElement, deskColumn?: boolean, children: import("react").ReactNode }} props
 */
export function MobileContextDialog({ open, onOpenChange, trigger, deskColumn = false, children }) {
  // On the new look's desk (App passes `deskColumn`) it is the right column
  // beside the page, opened from Entries' Filters row: not modal, focused as
  // it opens, focus given back to what had it as it closes (as
  // desk-column.js does for the others; this chunk imports nothing, which
  // keeps the first screen's files as they are). Its note steps aside
  // through new-look-desk.css.
  const openerRef = useRef(/** @type {Element | null} */ (null));
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") openerRef.current = document.activeElement;
  wasOpen.current = Boolean(open);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={!deskColumn}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        {deskColumn ? null : <Dialog.Overlay className="note-dialog-overlay" />}
        <Dialog.Content
          className="note-dialog-content split-dialog-content mobile-context-dialog"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (deskColumn && event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={deskColumn ? (event) => {
            event.preventDefault();
            const opener = openerRef.current;
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
          } : undefined}
          data-desk-column={deskColumn ? "" : undefined}
        >
          <div className="note-dialog-head mobile-context-dialog-head">
            <div>
              <Dialog.Title>View and scope</Dialog.Title>
              <Dialog.Description className="sr-only">
                Change the active household view without scrolling back to the top.
              </Dialog.Description>
            </div>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
