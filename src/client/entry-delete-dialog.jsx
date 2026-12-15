import { Trash2 } from "lucide-react";

import { messages } from "./copy/en-SG";
import { entriesMessages } from "./copy/en-SG-entries";
import { describeEntryDeleteSplit } from "./entry-delete-split-model";
import { moniesClient } from "./monies-client-service";
import { ConfirmLead, SheetDialog } from "./sheet-dialog";

// The Entries delete dialog, on its own so Check my books can ask the same
// question before it removes an entry ("Not in any bank file", Remove).
// A refusal to remove a split shows inside the dialog, where the person is.
// An entry that is also in Splits asks about its split (owner, 2026-12-02):
// "Remove from both" (primary), "Keep it in Splits", Cancel; a settled split
// offers only "Keep it in Splits" (entry-delete-split-model.js).
export function EntriesDeleteConfirmationDialog({ confirmation, isSubmitting = false, errorMessage = "", onCancel, onConfirm, onKeepSplit }) {
  if (!confirmation) {
    return null;
  }
  const isEntryDelete = confirmation.kind === "entry";
  const splitChoice = isEntryDelete ? describeEntryDeleteSplit(confirmation.linkedSplit) : null;
  if (splitChoice) {
    return (
      <EntryAndSplitDeleteDialog
        entry={confirmation.entry}
        splitChoice={splitChoice}
        isSubmitting={isSubmitting}
        errorMessage={errorMessage}
        onCancel={onCancel}
        onRemoveBoth={onConfirm}
        onKeepSplit={onKeepSplit}
      />
    );
  }
  const entry = confirmation.entry;
  const amountMinor = entry ? moniesClient.entries.getTotalAmountMinor(entry) : null;
  const amountLabel = amountMinor == null ? null : moniesClient.format.money(amountMinor);
  const dateLabel = entry?.date ? moniesClient.format.formatDateOnly(entry.date) : "";
  const description = entry?.description || "this row";
  // Taking an entry off Splits says what the Splits row's menu said (owner,
  // 2026-10-20): Remove from Splits, and the entry itself stays.
  const editCopy = entriesMessages.editCard;
  const title = isEntryDelete ? "Delete entry?" : editCopy.removeFromSplitsTitle;
  const consequence = isEntryDelete ? "This removes the ledger entry." : editCopy.removeFromSplitsNote;

  return (
    <SheetDialog
      tone="danger"
      className="entry-delete-dialog"
      title={title}
      description={isEntryDelete
        ? `Delete ${[dateLabel, description].filter(Boolean).join(" - ")}? ${consequence}`
        : `Remove ${description} from Splits? ${consequence}`}
      descriptionHidden
      lead={(
        <ConfirmLead icon={Trash2} title={description} subtitle={dateLabel || null} amount={amountLabel}>
          <p className="lsd-note">{consequence}</p>
        </ConfirmLead>
      )}
      primaryLabel={isSubmitting ? messages.common.working : isEntryDelete ? "Delete entry" : editCopy.removeFromSplitsConfirm}
      primaryDisabled={isSubmitting}
      isSubmitting={isSubmitting}
      errorMessage={errorMessage}
      onSubmit={onConfirm}
      onClose={onCancel}
    />
  );
}

// The same "Delete entry?" lead, with the split question under it. An open
// split's primary removes both and the second button keeps the split; a
// settled split's only choice keeps it.
function EntryAndSplitDeleteDialog({ entry, splitChoice, isSubmitting, errorMessage, onCancel, onRemoveBoth, onKeepSplit }) {
  const amountMinor = entry ? moniesClient.entries.getTotalAmountMinor(entry) : null;
  const amountLabel = amountMinor == null ? null : moniesClient.format.money(amountMinor);
  const dateLabel = entry?.date ? moniesClient.format.formatDateOnly(entry.date) : "";
  const description = entry?.description || "this row";
  const hasSecondChoice = Boolean(splitChoice.secondaryLabel);

  return (
    <SheetDialog
      tone="danger"
      className={`entry-delete-dialog${hasSecondChoice ? " is-three-actions" : ""}`}
      title="Delete entry?"
      description={`Delete ${[dateLabel, description].filter(Boolean).join(" - ")}? ${splitChoice.note}`}
      descriptionHidden
      lead={(
        <ConfirmLead icon={Trash2} title={description} subtitle={dateLabel || null} amount={amountLabel}>
          <p className="lsd-note">{splitChoice.note}</p>
        </ConfirmLead>
      )}
      primaryLabel={isSubmitting ? messages.common.working : splitChoice.primaryLabel}
      primaryDisabled={isSubmitting}
      secondary={hasSecondChoice ? (
        <button type="button" className="lsd-secondary" disabled={isSubmitting} onClick={onKeepSplit}>
          {splitChoice.secondaryLabel}
        </button>
      ) : null}
      isSubmitting={isSubmitting}
      errorMessage={errorMessage}
      onSubmit={splitChoice.settled ? onKeepSplit : onRemoveBoth}
      onClose={onCancel}
    />
  );
}
