import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";

import { focusDeskColumn, useDeskReturnFocus } from "./desk-column";
import { useNewLookDesk } from "./new-look-switch";

// The shell's overlays, loaded after the first screen (shell-overlays-loader.js).
// Each is controlled by its first-screen owner, which also renders the
// trigger button itself, so the button reads the same before and after this
// chunk arrives. The new look draws both with its one sheet frame
// (new-look-sheet.css): `shell-popover` and the dialog's own classes.

/**
 * A popover under the shell's trigger: the month pickers and "More pages".
 * @param {{ open: boolean, onOpenChange: (open: boolean) => void, modal?: boolean, trigger: import("react").ReactElement, className: string, align: "start" | "center" | "end", children: import("react").ReactNode }} props
 */
export function ShellPopover({ open, onOpenChange, modal = false, trigger, className, align, children }) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={`shell-popover ${className}`} sideOffset={10} align={align}>
          {children}
          <Popover.Arrow className="category-popover-arrow" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The phone's View and scope dialog behind the floating bar's trigger.
 * @param {{ open: boolean, onOpenChange: (open: boolean) => void, trigger: import("react").ReactElement, children: import("react").ReactNode }} props
 */
export function MobileContextDialog({ open, onOpenChange, trigger, children }) {
  // On the new look's desk it is the right column beside the page, opened
  // from Entries' Filters row (desk-column.js).
  const inDeskColumn = useNewLookDesk();
  const returnFocus = useDeskReturnFocus(open, inDeskColumn);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={!inDeskColumn}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        {inDeskColumn ? null : <Dialog.Overlay className="note-dialog-overlay" />}
        <Dialog.Content
          className="note-dialog-content split-dialog-content mobile-context-dialog"
          onOpenAutoFocus={(event) => focusDeskColumn(event, inDeskColumn)}
          onCloseAutoFocus={returnFocus}
          data-desk-column={inDeskColumn ? "" : undefined}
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
