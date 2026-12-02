// Settings > Categories: moving the two old subscription categories (owner
// decision, 2026-12-02; DOMAIN.md "Repeating Charge", "Moving the old
// subscription categories"; design.md "Moving the old subscription
// categories"). Shown only while the household still has either. It lists,
// payee by payee, where each charge would go (changeable from the one
// category list), what happens to the plan (months folded away), and moves
// everything in one go on Confirm. Nothing moves before that. Lazy: the
// Settings route imports it only for a household that has them.
import { ArrowRightLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { categoryPickOptions } from "./category-pick-options";
import { retiredCategoriesCopy as copy } from "./copy/retired-categories-copy";
import { PickerRow } from "./detail-field-rows";
import { formatMonthLabel, money } from "./formatters";
import { confirmRetiredMove, requestRetiredMove } from "./retired-categories-api";
import { ConfirmLead, SheetDialog } from "./sheet-dialog";
import { DetailRows, MetaChip, MoreDetails } from "./ui-components";
import { planRetiredMove } from "../domain/retired-subscription-categories";

/**
 * @param {{ categories: Array<{ name: string, iconKey?: string, colorHex?: string }>, onMoved: () => Promise<void> | void }} props
 */
export default function RetiredCategoriesPanel({ categories, onMoved }) {
  const [move, setMove] = useState(/** @type {any} */ (null));
  const [loadError, setLoadError] = useState("");
  const [choices, setChoices] = useState(/** @type {Record<string, string>} */ ({}));
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(/** @type {null | { count: number, names: string[] }} */ (null));
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    requestRetiredMove({ signal: controller.signal })
      .then((next) => {
        setMove(next);
        setLoadError("");
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setLoadError(copy.loadFailed);
        void reason;
      });
    return () => controller.abort();
  }, [reload]);

  const destinationOf = (key) => choices[key] ?? move?.payees.find((payee) => payee.key === key)?.suggested ?? "";
  const plan = useMemo(
    () => (move ? planRetiredMove(move.planLines, move.weights, (key) => choices[key] ?? move.payees.find((payee) => payee.key === key)?.suggested ?? "") : null),
    [move, choices]
  );
  const options = useMemo(
    () => categoryPickOptions(categories, { without: move?.oldCategories ?? [] }),
    [categories, move]
  );

  if (done) {
    return (
      <section className="settings-attention-panel settings-retired-move-panel" aria-live="polite">
        <p className="settings-hint settings-retired-move-done">{copy.done(done.count, done.names)}</p>
      </section>
    );
  }
  if (loadError) {
    return <p className="settings-hint" role="alert">{loadError}</p>;
  }
  if (!move) {
    return null;
  }

  const names = move.oldCategories;
  async function submit() {
    setSaving(true);
    setError("");
    const destinations = Object.fromEntries(move.payees.map((payee) => [payee.key, destinationOf(payee.key)]));
    const result = await confirmRetiredMove({ token: move.token, destinations }).catch(() => ({ ok: false, error: "", stale: false, movedEntries: 0, removed: names }));
    setSaving(false);
    if (!result.ok) {
      setError(result.error || copy.moveFailed);
      if (result.stale) {
        // Show the new list: the person looks again before moving.
        setConfirming(false);
        setChoices({});
        setReload((count) => count + 1);
      }
      return;
    }
    setConfirming(false);
    setDone({ count: result.movedEntries ?? 0, names: result.removed ?? names });
    await onMoved();
  }

  return (
    <section className="settings-attention-panel settings-retired-move-panel" aria-label={copy.title(names)}>
      <div className="settings-panel-head">
        <strong>{copy.title(names)}</strong>
        <MetaChip tone="sky">{copy.entries(move.entryCount)}</MetaChip>
      </div>
      <p className="settings-hint">{copy.detail(names)}</p>
      <DetailRows className="settings-retired-move-payees">
        {move.payees.map((payee) => (
          <PickerRow
            key={payee.key}
            isSheet={false}
            rowKey={`retired-${payee.key}`}
            label={copy.payeeLabel(payee.name, payee.entryCount)}
            valueLabel={destinationOf(payee.key)}
            value={destinationOf(payee.key)}
            options={options}
            categoryPick={{ description: payee.name }}
            onValueChange={(next) => setChoices((current) => ({ ...current, [payee.key]: next }))}
          />
        ))}
      </DetailRows>
      {plan?.months.length ? (
        <DetailRows className="settings-retired-move-plan">
          <MoreDetails label={copy.planLabel(plan.months.length)} openLabel={copy.planOpenLabel}>
            <div className="settings-detail-block">
              <p className="settings-hint">{copy.planNote}</p>
              <ul className="settings-retired-move-months">
                {plan.months.map((month) => (
                  <li key={month.month}>
                    <strong>{formatMonthLabel(month.month)}</strong>
                    <span><span className="settings-retired-move-when">{copy.before}</span> {copy.partsLine(month.before.map((part) => ({ categoryName: part.categoryName, amount: money(part.plannedMinor) })))}</span>
                    <span><span className="settings-retired-move-when">{copy.after}</span> {copy.partsLine(month.after.map((part) => ({ categoryName: part.categoryName, amount: money(part.plannedMinor) })))}</span>
                  </li>
                ))}
              </ul>
            </div>
          </MoreDetails>
        </DetailRows>
      ) : null}
      {(move.rewardCards ?? []).map((reward) => <p key={reward.card} className="settings-hint">{copy.rewardCard(reward.card, reward.names)}</p>)}
      {error && !confirming ? <p className="settings-hint settings-error-text" role="alert">{error}</p> : null}
      <div className="settings-actions">
        <button type="button" className="subtle-action" onClick={() => { setError(""); setConfirming(true); }}>
          {copy.move(move.entryCount)}
        </button>
      </div>
      {confirming ? (
        <SheetDialog
          className="settings-retired-move-dialog"
          title={copy.confirmTitle(move.entryCount)}
          description={copy.confirmWhat(names)}
          descriptionHidden
          closeLabel="Close"
          lead={(
            <ConfirmLead neutral icon={ArrowRightLeft} title={copy.confirmLead(move.entryCount, move.planLines.length)}>
              <p className="lsd-note">{copy.confirmWhat(names)}</p>
              <p className="lsd-note">{copy.confirmUndo}</p>
            </ConfirmLead>
          )}
          errorMessage={error}
          primaryLabel={saving ? copy.moving : copy.confirmButton}
          primaryDisabled={saving}
          isSubmitting={saving}
          onSubmit={() => void submit()}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </section>
  );
}
