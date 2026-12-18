import { CheckCircle2 } from "lucide-react";

import { importMessages } from "./copy/en-SG-imports";
import { describeIntakeItemLabel } from "./import-batch-model";
import { ImportAskFirst } from "./import-batch-bar";
import { describeWaitingFileArrival } from "./waiting-files-model";

// The files that look right (DOMAIN.md "Ready File"), above the files to
// look at one by one: one "Save all" saves each through its own commit.
// Each file can still be opened for its review. While Save all runs the
// button says how far it is; if it stops, the card says what was saved and
// what was not.
export function ImportReadyFilesSection({ items, checkingCount, saveState, hasUnsavedReviewWork = false, onSaveAll, onOpen }) {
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
                <div className="import-ready-main">
                  <strong>{item.fileName}</strong>
                  <span>{describeIntakeItemLabel(item)}</span>
                  {item.waitingFile ? <span className="import-ready-arrival">{describeWaitingFileArrival(item.waitingFile)}</span> : null}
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
        </>
      ) : null}
      {stopped ? (
        <p className="import-ready-stopped" role="alert">{importMessages.readyStopped(stopped)}</p>
      ) : null}
    </section>
  );
}
