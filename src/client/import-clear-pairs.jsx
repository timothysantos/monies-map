// Card payments at import (docs/flows/imports-flow.md, "Card payments at
// import"): one line in the review's summary strip, which opens the ticked
// list of pairs the commit will link. The words and the list come from
// import-clear-pairs-model.js; this file only draws them.
import { moniesClient } from "./monies-client-service";
import { buildClearPairsView } from "./import-clear-pairs-model";

const { format: formatService } = moniesClient;

export function useClearPairsView(previewRows, accounts) {
  return buildClearPairsView({ previewRows, accounts, money: formatService.money });
}

export function ClearPairsStripItem({ view, isOpen, onToggle }) {
  return (
    <button
      type="button"
      className="import-summary-item is-success import-clear-pairs-toggle"
      aria-expanded={isOpen}
      aria-controls="import-clear-pairs"
      onClick={onToggle}
    >
      {view.stripLabel} <span aria-hidden="true">▾</span>
    </button>
  );
}

export function ClearPairsBox({ view, isSubmitting = false, onTickChange }) {
  return (
    <div id="import-clear-pairs" className="import-warning import-warning-review import-clear-pairs" data-import-target="clear-pairs">
      <strong>{view.title}</strong>
      <p className="lede compact">{view.text}</p>
      <ul className="import-clear-pairs-list">
        {view.pairs.map((pair) => (
          <li key={pair.rowId} className={pair.ticked ? undefined : "is-off"}>
            <label>
              <input
                type="checkbox"
                className="import-clear-pairs-tick"
                checked={pair.ticked}
                disabled={isSubmitting}
                onChange={(event) => onTickChange?.(pair.rowId, event.target.checked)}
              />
              <span>
                <span className="import-clear-pairs-amount">{pair.amount}</span>
                <span className="import-clear-pairs-when">{pair.line}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p className="lede compact">{view.foot}</p>
    </div>
  );
}
