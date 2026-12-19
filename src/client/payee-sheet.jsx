import { useEffect, useId, useState } from "react";

import "./payee-sheet.css";
import { categoryPickOptions } from "./category-pick-options";
import { checkCopy } from "./copy/check-copy";
import { payeeCopy } from "./copy/payee-copy";
import { PickerRow } from "./detail-field-rows";
import { requestPayeeSeries } from "./payee-api";
import { SheetDialog } from "./sheet-dialog";
import { DetailRows, LeadCard, MetaChip } from "./ui-components";
import { useNewLook } from "./new-look-switch";
import { useIsMobileLayout } from "./use-viewport";

const copy = payeeCopy.sheet;

// Categories the Spending answer cannot pick (payee-rules.ts keeps the same
// list): they are not spending.
const NOT_SPENDING = ["Transfer", "Income", "Other - Income"];

function shortDay(isoDate) {
  const [year, month, day] = String(isoDate ?? "").split("-").map(Number);
  if (!year || !month || !day) return String(isoDate ?? "");
  const label = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-SG", { day: "numeric", month: "short", timeZone: "UTC" });
  return year === new Date().getFullYear() ? label : `${label} ${year}`;
}

/**
 * "Say what this is" (docs/flows/check-flow.md "Say what this is"; DOMAIN.md
 * "Payee Rule"): what payments with no other side are, Spending (in a
 * category from the one category list), Investing or Another card or account
 * of yours, and whether later payments from the same account with the same
 * bank words are filed the same way. Loaded only when opened.
 *
 * Two uses:
 * - Check my books: `entryId` is the card's latest payment; the card is read
 *   fresh, and `onSave(body)` runs the save command for its payments.
 * - Settings, Who you pay: `rule` is the remembered row; there are no
 *   payments to change, so the switch and the note are left out, and
 *   `onSave(body)` changes only what is remembered.
 */
export function PayeeSheet({ entryId = null, rule = null, categories = [], onSave, onClose }) {
  const isSheet = useIsMobileLayout();
  const switchId = useId();
  const [series, setSeries] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [answer, setAnswer] = useState(rule?.answer ?? "spending");
  const [categoryName, setCategoryName] = useState(rule?.categoryName ?? "");
  const [remember, setRemember] = useState(true);
  const [openRow, setOpenRow] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Any choice the person made (an answer, a category, the switch): the new
  // look's accent then stays Save, blocked with its reason while the choice
  // is incomplete, never a Done that would drop it. The old look keeps the
  // sheet as it was (nothing to lose on a swipe).
  const newLook = useNewLook();
  const [touched, setTouched] = useState(false);
  const choose = (setter) => (next) => {
    setTouched(true);
    setter(next);
  };

  useEffect(() => {
    if (!entryId) return undefined;
    const controller = new AbortController();
    requestPayeeSeries(entryId, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        if (!next) {
          setLoadFailed(true);
          return;
        }
        setSeries(next);
        setAnswer(next.rule?.answer ?? "spending");
        setCategoryName(next.rule?.categoryName ?? next.suggestedCategoryName ?? "");
        // A name the bank hides part of is never remembered; a lone first
        // name starts off, with a warning.
        setRemember(next.quality === "ok");
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [entryId]);

  const isRuleEdit = Boolean(rule);
  const ready = isRuleEdit || Boolean(series);
  const count = series?.entryIds.length ?? 1;
  const name = rule?.name ?? series?.name ?? "";
  const bankWords = rule?.bankWords ?? series?.bankWords ?? "";
  const canSave = ready && !saving && (answer !== "spending" || Boolean(categoryName));

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setError("");
    const body = isRuleEdit
      ? { id: rule.id, answer, categoryName: answer === "spending" ? categoryName : undefined }
      : { entryId, entryIds: series.entryIds, answer, categoryName: answer === "spending" ? categoryName : undefined, remember: series.quality !== "masked" && remember };
    const saved = await onSave(body);
    setSaving(false);
    if (!saved) {
      setError(checkCopy.inPlace.fixFailed);
    }
  }

  const switchHint = !series ? "" : series.quality === "masked"
    ? copy.maskedHint(count)
    : series.quality === "first_name_only"
      ? copy.firstNameHint(name, series.accountName)
      : copy.rememberHint(series.accountName);

  const lead = ready ? (
    <LeadCard
      className="sheet-dialog-lead payee-sheet-lead"
      title={name}
      subtitle={isRuleEdit ? payeeCopy.settings.line(rule) : copy.lead(count, series.accountName, shortDay(series.latestDate))}
      chips={isRuleEdit ? null : [
        series.ownerName ? <MetaChip key="owner" person={series.ownerName}>{series.ownerName}</MetaChip> : null,
        <MetaChip key="type">{copy.transferChip}</MetaChip>
      ].filter(Boolean)}
    />
  ) : null;

  const choice = (value, label, hint, extra = null) => (
    <div className={`payee-choice${answer === value ? " is-on" : ""}`}>
      <button
        type="button"
        role="radio"
        aria-checked={answer === value}
        className="payee-choice-button"
        data-answer={value}
        onClick={() => choose(setAnswer)(value)}
      >
        <span className="payee-choice-dot" aria-hidden="true" />
        <strong>{label}</strong>
        <small>{hint}</small>
      </button>
      {extra}
    </div>
  );

  return (
    <SheetDialog
      className="payee-sheet"
      title={copy.title(isRuleEdit ? 2 : count)}
      description={bankWords}
      descriptionHidden
      closeLabel={copy.cancel}
      lead={lead}
      errorMessage={loadFailed ? checkCopy.inPlace.transfer.loadFailed : error}
      primaryLabel={copy.save}
      primaryDisabled={!canSave}
      hideSubmit={!ready}
      isSubmitting={saving}
      isDirty={newLook && touched}
      quietLabel={copy.cancel}
      onSubmit={save}
      onClose={onClose}
    >
      {ready ? (
        <div className="payee-sheet-body">
          <p className="payee-sheet-hint">{copy.bankWords}<span className="payee-bank-words">{bankWords}</span></p>
          <div className="payee-choices" role="radiogroup" aria-label={copy.choices}>
            {choice("spending", copy.spending, copy.spendingHint, answer === "spending" ? (
              <DetailRows className="payee-choice-rows">
                <PickerRow
                  isSheet={isSheet}
                  rowKey="category"
                  label={copy.category}
                  valueLabel={categoryName || copy.chooseCategory}
                  value={categoryName}
                  options={categoryPickOptions(categories, { without: NOT_SPENDING })}
                  categoryPick={{}}
                  onValueChange={choose(setCategoryName)}
                  open={openRow === "category"}
                  onOpenChange={(open) => setOpenRow(open ? "category" : null)}
                />
              </DetailRows>
            ) : null)}
            {choice("investing", copy.investing, copy.investingHint)}
            {choice("own_account", copy.ownAccount, copy.ownAccountHint)}
          </div>
          {isRuleEdit ? null : (
            <>
              <div className="payee-remember">
                <div className="settings-habit-toggle-copy">
                  <label htmlFor={switchId}>{copy.remember(name)}</label>
                  <p className="settings-hint">{switchHint}</p>
                </div>
                <button
                  id={switchId}
                  type="button"
                  role="switch"
                  aria-checked={series.quality !== "masked" && remember}
                  className="settings-switch"
                  disabled={series.quality === "masked" || saving}
                  data-payee-remember
                  onClick={() => choose(setRemember)((current) => !current)}
                >
                  <span className="sr-only">{copy.rememberShort}</span>
                </button>
              </div>
              <p className="payee-sheet-hint">{copy.note(count)}</p>
            </>
          )}
        </div>
      ) : null}
    </SheetDialog>
  );
}
