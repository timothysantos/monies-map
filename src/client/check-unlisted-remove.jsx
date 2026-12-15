import { useEffect, useState } from "react";

import { postDeleteEntry } from "./check-api";
import { checkCopy } from "./copy/check-copy";
import { EntriesDeleteConfirmationDialog } from "./entry-delete-dialog";
import { readEntryLinkedSplit } from "./splits-api";

// "Remove" for an entry not in any bank file: the Entries delete question,
// with its split question when the entry is in Splits, and the Entries delete
// command. Loaded only when the person presses Remove.
export function CheckUnlistedRemove({ row, areTotalsVisible, onClose, onRemoved }) {
  const item = row.unlisted;
  // undefined while the split is read; null when the entry is in no split.
  const [linkedSplit, setLinkedSplit] = useState(undefined);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    // If the read fails the dialog asks the plain question; the delete itself
    // still refuses a settled split.
    readEntryLinkedSplit(item.entryId)
      .catch(() => null)
      .then((split) => {
        if (live) setLinkedSplit(split ?? null);
      });
    return () => {
      live = false;
    };
  }, [item.entryId]);

  if (linkedSplit === undefined) {
    return <p className="sr-only" role="status">{checkCopy.unlisted.loadingSplit}</p>;
  }

  const remove = async ({ withLinkedSplit }) => {
    setIsSubmitting(true);
    setError("");
    const result = await postDeleteEntry({ entryId: item.entryId, withLinkedSplit });
    setIsSubmitting(false);
    if (!result.ok) {
      setError(result.error || checkCopy.unlisted.removeFailed);
      return;
    }
    onRemoved({ splitChanged: withLinkedSplit && Boolean(linkedSplit) });
  };

  return (
    <EntriesDeleteConfirmationDialog
      confirmation={{
        kind: "entry",
        entry: {
          id: item.entryId,
          date: item.date,
          description: item.description,
          ...(areTotalsVisible && Number.isFinite(item.amountMinor) ? { totalAmountMinor: item.amountMinor } : {})
        },
        linkedSplit
      }}
      isSubmitting={isSubmitting}
      errorMessage={error}
      onCancel={onClose}
      onConfirm={() => void remove({ withLinkedSplit: true })}
      onKeepSplit={() => void remove({ withLinkedSplit: false })}
    />
  );
}
