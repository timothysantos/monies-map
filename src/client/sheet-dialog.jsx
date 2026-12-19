import "./sheet-dialog.css";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { EntryMobileSheet } from "./entry-mobile-sheet";
import { useNewLook, useNewLookDesk } from "./new-look-switch";
import { SheetCloseWord, SheetPrimaryButton } from "./sheet-frame";
import { InlineError } from "./ui-states";
import { BottomActions, LeadCard } from "./ui-components";
import { useIsMobileLayout } from "./use-viewport";

// The one frame for the app's dialogs and small sheets (design.md, "Lead ·
// Support · Detail"). The caller gives it the copy, a lead, the rows or
// fields, and the actions; it gives them the layout of the phone or the wide
// screen, so every dialog reads the same:
// - phone: the shared EntryMobileSheet (grab handle, swipe down, "Discard
//   changes?" when `isDirty`, lifts above the keyboard) with the actions in
//   the sheet's own bottom bar, under the thumb;
// - wide screen: a centred Radix dialog with the same head, lead, rows and
//   actions bar.
// In the new look both take its one frame (sheet-frame.jsx,
// new-look-sheet.css): a "close" word at the top left, no ×.
// The dialog is mounted while it is open; callers render it conditionally.
// `onSubmit` is what the primary button and Enter do. A destructive
// confirmation passes `tone="danger"`: the primary button is rose, and the
// Cancel button sits first so it is the one under a thumb that slips.
//
// Props worth knowing:
// - `lead`: a LeadCard (or any node) for what the dialog is about.
// - `descriptionHidden`: the lead already says it; keep the description for
//   assistive tech only.
// - `quietLabel` / `onQuiet`: the action at the start of the bar. It is
//   Cancel unless a dialog sets it ("Close" on a dialog with nothing to save).
// - `destructive`: a ready node for a separate destructive action at the start.
// - `hideSubmit`: a dialog that only reads or acts through its own rows.

// The dialog is portalled out of the DOM, but React still bubbles its events
// through the component tree into whatever opened it (an entry form's submit,
// a list row's click and Enter). Stopping them here keeps what a dialog does
// to the dialog. Pointer-down is left alone: Radix dismisses on it.
const keepEventsInDialog = {
  onSubmit: (event) => event.stopPropagation(),
  onClick: (event) => event.stopPropagation(),
  onKeyDown: (event) => event.stopPropagation()
};

// The first field of the dialog takes focus on a wide screen, so typing starts
// at once and the close button does not show a focus ring. A dialog with no
// field (a confirmation) focuses the dialog itself.
function focusFirstField(event) {
  event.preventDefault();
  const content = event.currentTarget;
  if (!(content instanceof HTMLElement)) {
    return;
  }
  const field = content.querySelector("[data-autofocus], .sheet-dialog-body input:not([type=hidden]):not([disabled]), .sheet-dialog-body textarea:not([disabled]), .sheet-dialog-body select:not([disabled])");
  (field instanceof HTMLElement ? field : content).focus({ preventScroll: true });
}

/**
 * The danger-toned lead: a rose bubble, what is about to go, and what it was.
 * @param {{ icon?: any, title: any, subtitle?: any, amount?: any, tone?: string, chips?: any, neutral?: boolean, children?: any }} props
 */
export function ConfirmLead({ icon, title, subtitle = null, amount = null, tone = undefined, chips = null, neutral = false, children = null }) {
  return (
    <LeadCard
      className={neutral ? "sheet-dialog-lead" : "sheet-dialog-lead is-danger"}
      category={{ icon }}
      accentColor={neutral ? undefined : "var(--pastel-rose-ink)"}
      title={title}
      subtitle={subtitle}
      amount={amount}
      tone={tone}
      chips={chips}
    >
      {children}
    </LeadCard>
  );
}

/**
 * @param {{
 *   title: string, description?: any, descriptionHidden?: boolean, closeLabel?: string,
 *   className?: string, tone?: "danger", lead?: any, errorMessage?: string, errorContent?: any,
 *   children?: any, primaryLabel?: any, primaryDisabled?: boolean, onSubmit?: () => void,
 *   quietLabel?: any, onQuiet?: () => void, destructive?: any, secondary?: any, hideSubmit?: boolean,
 *   isSubmitting?: boolean, isDirty?: boolean, onClose: () => void, wide?: boolean, asSheet?: boolean, dismissible?: boolean,
 *   focusOnOpen?: "first-field", primaryBlockedReason?: any
 * }} props
 */
export function SheetDialog({
  title,
  description = null,
  descriptionHidden = false,
  // Not "Close {title}": a confirmation's title is also its button ("Delete
  // entry"), and the two must not share a name.
  closeLabel = "Close dialog",
  className = "",
  tone = undefined,
  lead = null,
  errorMessage = "",
  errorContent = null,
  children = null,
  primaryLabel = null,
  primaryDisabled = false,
  onSubmit = undefined,
  quietLabel = "Cancel",
  onQuiet = undefined,
  destructive = null,
  secondary = null,
  hideSubmit = false,
  isSubmitting = false,
  // Undefined: the dialog does not track changes (its primary never reads Done).
  isDirty = undefined,
  // A dialog that creates something focuses its first field on a phone too.
  focusOnOpen = undefined,
  primaryBlockedReason = null,
  onClose,
  wide = false,
  asSheet = undefined,
  dismissible = true
}) {
  // The phone layout by default; Month also opens its sheets on a portrait
  // tablet, which passes `asSheet`.
  const isPhoneLayout = useIsMobileLayout();
  const newLook = useNewLook();
  // The new look's desk opens every dialog as the sheet in its right column
  // (entry-mobile-sheet.jsx), beside the page.
  const inDeskColumn = useNewLookDesk();
  const isMobile = inDeskColumn || (asSheet ?? isPhoneLayout);
  const isDanger = tone === "danger";
  // A dialog that must be answered (Set up this login) has no close button,
  // ignores Escape and a tap outside, and cannot be swiped away.
  const isLocked = isSubmitting || !dismissible;
  const close = () => {
    if (!isLocked) {
      onClose();
    }
  };
  const submit = () => {
    if (!primaryDisabled && !isSubmitting) {
      void onSubmit?.();
    } else if (newLook && isDirty === false && !isSubmitting) {
      // Nothing changed: Enter is Done, as the button says.
      close();
    }
  };
  // The new look's accent button: Done (closes) with nothing changed, the
  // act once something has, disabled with a reason only when it cannot be
  // saved (sheet-frame.jsx).
  const primary = !hideSubmit && primaryLabel ? (
    <SheetPrimaryButton
      className={`lsd-primary dialog-primary${isDanger ? " is-danger" : ""}`}
      label={primaryLabel}
      disabled={primaryDisabled}
      // A save under way reads as the act in progress, never Done or the
      // reason it is blocked (the old look keeps its plain button).
      busy={newLook && isSubmitting}
      isDirty={isDirty}
      blockedReason={primaryBlockedReason}
      onDone={close}
    />
  ) : null;
  const actions = (barClass) => (
    <BottomActions
      className={barClass}
      destructive={destructive}
      quietLabel={dismissible ? quietLabel : null}
      quietDisabled={isSubmitting}
      onQuiet={onQuiet ?? close}
      secondary={secondary}
      primary={primary}
    />
  );
  const body = (
    <div className="sheet-dialog-body">
      {lead}
      {children}
    </div>
  );
  const frameClass = `sheet-dialog${isDanger ? " is-danger" : ""}${className ? ` ${className}` : ""}`;

  if (isMobile) {
    return (
      <EntryMobileSheet
        className={`is-dialog-sheet ${frameClass}`}
        title={title}
        description={description}
        descriptionClassName={descriptionHidden ? "lsd-sr-only" : ""}
        closeLabel={closeLabel}
        isolateEvents
        errorMessage={errorMessage}
        errorContent={errorContent}
        saveLabel={typeof primaryLabel === "string" ? primaryLabel : ""}
        isSaveDisabled={primaryDisabled || hideSubmit}
        hideClose={!dismissible}
        // The bar's quiet word closes the sheet unless the caller gave it
        // another job: then the close stays at the top.
        closeInBar={dismissible && Boolean(quietLabel) && !onQuiet}
        isSubmitting={isLocked}
        isDirty={isDirty}
        focusOnOpen={focusOnOpen}
        onClose={close}
        onSave={submit}
        footerContent={actions("is-sheet-bar")}
      >
        {body}
      </EntryMobileSheet>
    );
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="note-dialog-overlay" {...keepEventsInDialog} />
        <Dialog.Content
          className={`note-dialog-content ${frameClass}${wide ? " is-wide" : ""}`}
          onOpenAutoFocus={focusFirstField}
          {...keepEventsInDialog}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="note-dialog-head sheet-dialog-head">
              {newLook && dismissible ? (
                <SheetCloseWord label={closeLabel} disabled={isSubmitting} onClose={close} />
              ) : null}
              <div className="sheet-dialog-copy">
                <Dialog.Title>{title}</Dialog.Title>
                <Dialog.Description className={descriptionHidden ? "lsd-sr-only" : undefined}>{description}</Dialog.Description>
              </div>
              {dismissible && !newLook ? (
                <button
                  type="button"
                  className="icon-action subtle-cancel"
                  aria-label={closeLabel}
                  disabled={isSubmitting}
                  onClick={close}
                >
                  <X size={16} />
                </button>
              ) : null}
            </div>
            {errorContent ?? <InlineError message={errorMessage} />}
            {body}
            {actions("is-dialog-bar")}
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
