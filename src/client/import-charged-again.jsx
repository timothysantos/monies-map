import { importMessages } from "./copy/en-SG-imports";
import { moniesClient } from "./monies-client-service";
import { chargedAgainDayGap, selectChargedAgainEntries } from "./import-charged-again-model";
import "./import-charged-again.css";

const { format: formatService } = moniesClient;

// Charged again at a different amount (DOMAIN.md "Charged Again"): each of
// the person's entries this file does not list, beside the bank's charge
// that replaces it, with the choice to use the bank's charge or keep both.
// Choosing changes the preview only; the import commit replaces the entry
// (after checking again) and rolling the import back brings it back.
export function ChargedAgainEntries({ preview, choices, isSubmitting, onChoose }) {
  const items = selectChargedAgainEntries(preview, choices);
  if (!items.length) {
    return null;
  }
  return (
    <div className="import-card charged-again-card" data-import-target="charged-again">
      <div className="charged-again-head">
        <strong>{importMessages.chargedAgainTitle}</strong>
        <span className="chip">{items.length}</span>
      </div>
      <div className="charged-again-list" aria-label={importMessages.chargedAgainListLabel}>
        {items.map((item) => (
          <ChargedAgainItem key={item.transactionId} item={item} isSubmitting={isSubmitting} onChoose={onChoose} />
        ))}
      </div>
    </div>
  );
}

function ChargedAgainItem({ item, isSubmitting, onChoose }) {
  const difference = item.row.amountMinor - item.amountMinor;
  const meta = [
    formatService.formatDateOnly(item.date),
    item.categoryName,
    item.split ? importMessages.chargedAgainSplitWith(item.split.personName) : null
  ].filter(Boolean).join(" · ");
  const isReplaced = item.choice === "use_bank";
  return (
    <div className="charged-again-item" data-charged-again-id={item.transactionId}>
      <div className="charged-again-pair">
        <div className="charged-again-side">
          <span className="charged-again-label">{importMessages.chargedAgainYourEntry[item.addedBy ?? "manual"] ?? importMessages.chargedAgainYourEntry.manual}</span>
          <strong>{importMessages.chargedAgainEntryLine(item.description, formatService.money(item.amountMinor))}</strong>
          <span className="charged-again-label">{meta}</span>
        </div>
        <svg className="charged-again-arrow" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
        <div className="charged-again-side">
          <span className="charged-again-label">{importMessages.chargedAgainBankCharge}</span>
          <strong>{importMessages.chargedAgainEntryLine(item.row.description, formatService.money(item.row.amountMinor))}</strong>
          <span className="charged-again-label">{formatService.formatDateOnly(item.row.date)}</span>
        </div>
      </div>
      <p className="charged-again-sentence">
        {importMessages.chargedAgainSentence({
          dayGap: chargedAgainDayGap(item),
          difference: formatService.money(Math.abs(difference)),
          isMore: difference > 0
        })}
      </p>
      <div className="charged-again-actions">
        <button
          type="button"
          className="dialog-primary charged-again-use-bank"
          aria-pressed={isReplaced}
          disabled={isSubmitting}
          onClick={() => onChoose?.(item.transactionId, "use_bank")}
        >
          {importMessages.chargedAgainUseBank}
        </button>
        <button
          type="button"
          className="charged-again-keep-both"
          aria-pressed={!isReplaced}
          disabled={isSubmitting}
          onClick={() => onChoose?.(item.transactionId, "keep_both")}
        >
          {importMessages.chargedAgainKeepBoth}
        </button>
      </div>
      <p className="charged-again-label">
        {importMessages.chargedAgainMoves({
          isTap: item.addedBy === "apple_pay_shortcut",
          hasSplit: Boolean(item.split),
          amount: formatService.money(item.row.amountMinor),
          personName: item.split?.personName,
          share: item.split ? formatService.money(item.split.nextShareMinor) : ""
        })}
      </p>
    </div>
  );
}
