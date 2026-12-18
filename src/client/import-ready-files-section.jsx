import { CheckCircle2 } from "lucide-react";

import { importMessages } from "./copy/en-SG-imports";
import { describeIntakeItemLabel } from "./import-batch-model";
import { ImportAskFirst } from "./import-batch-bar";
import { describeIntakeSource } from "./import-intake-model";
import { ImportQueueAccountLine } from "./import-queue-accounts";
import { describeWaitingFileArrival } from "./waiting-files-model";

// The files that look right (DOMAIN.md "Ready File"), above the files to
// look at one by one: one "Save all" saves each through its own commit.
// Each file can still be opened for its review. While Save all runs the
// button says how far it is; if it stops, the card says what was saved and
// what was not.
export function ImportReadyFilesSection({
  items,
  checkingCount,
  saveState,
  hasUnsavedReviewWork = false,
  accountResolutions = undefined,
  accounts = [],
  // With no file left to look at, the queue is not shown: its notes (files
  // left out of a folder) show here instead.
  notes = [],
  onSaveAll,
  onOpen,
  onRemove,
  onChangeAccount
}) {
  const isSaving = saveState?.status === "saving";
  const stopped = saveState?.status === "stopped" ? saveState : null;
  if (!items.length && !stopped && !isSaving) {
    return null;
  }
  return (
    <section className="panel-subsection import-ready-section" data-import-target="ready-files" aria-labelledby={items.length ? "import-ready-title" : undefined}>
      {items.length ? (
        <>
          <div className="import-ready-header">
            <div className="section-head">
              <h3 id="import-ready-title">
                <CheckCircle2 size={18} aria-hidden="true" />
                {importMessages.readyTitle(items.length)}
              </h3>
              <span className="panel-context">{importMessages.readyDetail}</span>
            </div>
          </div>
          <ul className="import-ready-list">
            {items.map((item) => (
              <li key={item.id} className="import-ready-row">
                {/* The queue row's own lines: what the file is, when it
                    came, and where it goes (with Change when remembered). */}
                <div className="import-intake-main">
                  <strong>{item.fileName}</strong>
                  <span>{describeIntakeItemLabel(item)}</span>
                  {item.waitingFile ? <span className="import-intake-arrival">{describeWaitingFileArrival(item.waitingFile)}</span> : null}
                  <ImportQueueAccountLine
                    item={item}
                    kindLabel={describeKind(item)}
                    resolutions={accountResolutions?.get(item.id) ?? []}
                    accounts={accounts}
                    onChangeAccount={onChangeAccount}
                  />
                </div>
                <div className="import-ready-actions">
                  <ImportAskFirst
                    question={hasUnsavedReviewWork ? importMessages.batchSwitchWarning(item.fileName) : null}
                    onConfirm={() => onOpen(item)}
                  >
                    {({ onClick }) => (
                      <button type="button" className="subtle-action" onClick={onClick} disabled={isSaving}>
                        {importMessages.intakeLoad}
                      </button>
                    )}
                  </ImportAskFirst>
                  <button type="button" className="subtle-action" onClick={() => onRemove(item)} disabled={isSaving}>
                    {importMessages.intakeRemove}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="import-ready-foot">
            <p className="import-ready-how">{importMessages.readyHow(items.length)}</p>
            <button type="button" className="import-commit-button" onClick={onSaveAll} disabled={isSaving}>
              {isSaving ? importMessages.readySaving(saveState.index + 1, saveState.total) : importMessages.readySaveAll(items.length)}
            </button>
          </div>
          {checkingCount ? <p className="import-ready-checking" aria-live="polite">{importMessages.readyChecking(checkingCount)}</p> : null}
          {notes.map((note) => <p key={note} className="import-intake-left-out">{note}</p>)}
        </>
      ) : null}
      {stopped ? (
        <p className="import-ready-stopped" role="alert">
          {importMessages.readyStopped(stopped)}
          {stopped.diagnosticHref ? (
            <>
              {" "}
              <a href={stopped.diagnosticHref} className="inline-link">{importMessages.openErrorDiagnostics}</a>
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

// "OCBC account activity export", as the queue row words it.
function describeKind(item) {
  const source = describeIntakeSource(item);
  return importMessages.intakeSourceKind[source.kind](source.bank);
}
