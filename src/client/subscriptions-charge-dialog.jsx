import "./sheet-dialog.css";
import { useState } from "react";

import { subscriptionsCopy as copy, dayMonth, monthYear, ordinalDay, shortMonthName } from "./copy/subscriptions-copy";
import { PickerRow } from "./detail-field-rows";
import { money } from "./formatters";
import { PrivateMoney, useMoneyPrivacy } from "./money-privacy";
import { SheetDialog } from "./sheet-dialog";
import { useIsMobileLayout } from "./use-viewport";
import { DetailRow, DetailRows } from "./ui/lead-support-detail";
import { endsMonthOptions } from "./subscriptions-model";
import { useNewLookImportsStyles } from "./new-look-imports-styles";

// One charge of Subscriptions and bills, opened from its row (design.md
// "Subscriptions and bills"): what it usually costs, a price rise, the last
// 12 months, when it comes and where it is paid from, then the household's
// choices: keep it on the list, rename it, or say it is not a subscription
// or bill (Show again brings it back). A phone gets the bottom sheet, a
// wider screen the small dialog (SheetDialog). The choice is saved by the
// card, which offers Undo.
//
// Opened from an entry (the entry card's "Repeats" row, or Entries' quiet
// repeat mark on a row), the same sheet says how often the charge comes and
// when it ends (owner decision, 2026-12-02: said by hand beats the rules):
// the details when the charge is already on the list, then How often and
// Ends, Save, and "It doesn't repeat" once it was said by hand. The caller
// saves it (POST /api/repeating-charges/mark) and offers Undo.

const PERIODS = ["monthly", "quarterly", "half_yearly", "yearly"];

function SeriesDetails({ series }) {
  const { areTotalsVisible } = useMoneyPrivacy();
  const isLate = series.status === "late" || series.status === "stopped";
  const usual = series.kind === "varies" || isLate
    ? `${money(series.latest.amountMinor)} ${copy.lastOne}`
    : `${money(series.latest.amountMinor)} ${copy.per(series)}`;
  return (
    <>
      <DetailRow readOnly label={copy.usually} value={<PrivateMoney>{usual}</PrivateMoney>} />
      {series.wentUp ? (
        <DetailRow
          readOnly
          label={copy.wentUpLabel}
          value={areTotalsVisible
            ? `${money(series.wentUp.fromMinor)} → ${money(series.wentUp.toMinor)} in ${shortMonthName(series.wentUp.date.slice(0, 7))}`
            : copy.wentUpHidden(series.wentUp.date)}
        />
      ) : null}
      <DetailRow readOnly label={copy.lastYear} value={<PrivateMoney>{money(series.year.amountMinor)}</PrivateMoney>} />
      <DetailRow readOnly label={copy.comes} value={series.period !== "monthly" ? `around ${dayMonth(series.nextDate)}` : `around ${ordinalDay(series.usualDay)}`} />
      {series.account ? <DetailRow readOnly label={copy.paidFrom} value={series.account} /> : null}
    </>
  );
}

const nameOf = (series, money_) => (series.amountTag ? `${series.name} ${money_(series.amountTag)}` : series.name);

/**
 * @param {{ series: any, entry: { id: string, description: string, date: string }, today: string, saving: boolean, errorMessage: string, onMark: (action: string, mark?: { period: string, endsMonth: string | null }) => void, onClose: () => void }} props
 */
function EntryRepeatsDialog({ series, entry, today, saving, errorMessage, onMark, onClose }) {
  const { areTotalsVisible } = useMoneyPrivacy();
  const [period, setPeriod] = useState(series?.period ?? "monthly");
  const [endsMonth, setEndsMonth] = useState(series?.endsMonth ?? "");
  const [openPicker, setOpenPicker] = useState("");
  // A phone picks from a sheet; a wider screen from the row itself.
  const isSheet = useIsMobileLayout();
  const entryMonth = entry.date.slice(0, 7);
  const thisMonth = today.slice(0, 7);
  const fromMonth = entryMonth > thisMonth ? entryMonth : thisMonth;
  const handMarked = Boolean(series?.handMarked);
  const unchanged = handMarked && period === series.period && endsMonth === (series.endsMonth ?? "");
  const periodOptions = PERIODS.map((value) => ({ value, label: copy.every[value] }));
  const endsOptions = endsMonthOptions(fromMonth);
  const title = series ? nameOf(series, (minor) => (areTotalsVisible ? money(minor) : "")).trim() : entry.description;
  return (
    <SheetDialog
      className="subs-charge-dialog nl-imports-sheet"
      title={title}
      primaryLabel={copy.saveRepeats}
      primaryDisabled={saving || unchanged}
      isSubmitting={saving}
      isDirty={!unchanged && Boolean(series) && (period !== series.period || endsMonth !== (series.endsMonth ?? ""))}
      errorMessage={errorMessage}
      onSubmit={() => onMark("set", { period, endsMonth: endsMonth || null })}
      quietLabel={null}
      destructive={handMarked ? (
        <button type="button" className="lsd-quiet" disabled={saving} onClick={() => onMark("clear")}>{copy.notRepeatingHand}</button>
      ) : null}
      onClose={onClose}
    >
      <DetailRows label={title}>
        {series ? <SeriesDetails series={series} /> : null}
        <PickerRow
          isSheet={isSheet}
          rowKey="howOften"
          label={copy.howOften}
          valueLabel={copy.every[period]}
          value={period}
          options={periodOptions}
          open={openPicker === "howOften"}
          onOpenChange={(open) => setOpenPicker(open ? "howOften" : "")}
          onValueChange={setPeriod}
        />
        <PickerRow
          isSheet={isSheet}
          rowKey="ends"
          label={copy.ends}
          valueLabel={endsMonth ? monthYear(endsMonth) : copy.noEnd}
          value={endsMonth}
          options={endsOptions}
          open={openPicker === "ends"}
          onOpenChange={(open) => setOpenPicker(open ? "ends" : "")}
          onValueChange={setEndsMonth}
        />
      </DetailRows>
      <p className="subs-dialog-note">{series ? copy.found(series) : copy.repeatsNote}</p>
    </SheetDialog>
  );
}

/**
 * @param {{ series: any, entry?: any, today?: string, saving: boolean, errorMessage: string, onChoose?: (action: string, displayName?: string) => void, onMark?: (action: string, mark?: { period: string, endsMonth: string | null }) => void, onClose: () => void }} props
 */
export function SubscriptionsChargeDialog({ series, entry = null, today = "", saving, errorMessage, onChoose = () => {}, onMark = () => {}, onClose }) {
  // The new look's styles for this dialog, in before its first frame.
  useNewLookImportsStyles();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(series?.name ?? "");
  if (entry) {
    return <EntryRepeatsDialog series={series} entry={entry} today={today || entry.date} saving={saving} errorMessage={errorMessage} onMark={onMark} onClose={onClose} />;
  }
  const isTakenOff = series.status === "taken_off";

  if (naming) {
    return (
      <SheetDialog
        className="subs-charge-dialog nl-imports-sheet"
        title={copy.rename}
        primaryLabel={copy.saveName}
        primaryDisabled={saving || name.trim().length > copy.nameMax}
        isSubmitting={saving}
        isDirty={name !== series.name}
        errorMessage={errorMessage}
        onSubmit={() => onChoose("rename", name)}
        onQuiet={() => setNaming(false)}
        onClose={onClose}
      >
        <label className="subs-name-field">
          <span>{copy.nameLabel}</span>
          <input value={name} maxLength={copy.nameMax} onChange={(event) => setName(event.target.value)} />
        </label>
        <p className="subs-dialog-note">{copy.renameNote}</p>
      </SheetDialog>
    );
  }

  return (
    <SheetDialog
      className="subs-charge-dialog nl-imports-sheet"
      title={series.name}
      primaryLabel={isTakenOff ? copy.showAgain : series.kept ? null : copy.keep}
      hideSubmit={!isTakenOff && Boolean(series.kept)}
      isSubmitting={saving}
      errorMessage={errorMessage}
      onSubmit={() => onChoose(isTakenOff ? "show_again" : "keep")}
      quietLabel={null}
      secondary={(
        <button type="button" className="lsd-quiet" disabled={saving} onClick={() => setNaming(true)}>{copy.rename}</button>
      )}
      destructive={isTakenOff ? null : series.handMarked ? (
        // Said by hand: taking it back is the way off the list.
        <button type="button" className="lsd-quiet" disabled={saving} onClick={() => onMark("clear")}>{copy.notRepeatingHand}</button>
      ) : (
        <button type="button" className="lsd-quiet" disabled={saving} onClick={() => onChoose("take_off")}>{copy.notRepeating}</button>
      )}
      onClose={onClose}
    >
      <DetailRows label={series.name}>
        <SeriesDetails series={series} />
        {series.handMarked ? <DetailRow readOnly label={copy.repeats} value={copy.repeatsValue(series)} /> : null}
      </DetailRows>
      <p className="subs-dialog-note">{copy.found(series)}</p>
    </SheetDialog>
  );
}
