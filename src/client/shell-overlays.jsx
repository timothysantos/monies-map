import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";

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
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="note-dialog-overlay" />
        <Dialog.Content
          className="note-dialog-content split-dialog-content mobile-context-dialog"
          onOpenAutoFocus={(event) => event.preventDefault()}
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
