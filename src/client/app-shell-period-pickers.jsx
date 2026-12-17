import { useRef, useState } from "react";

import { useOverlayTriggerFallback, useShellOverlays } from "./shell-overlays-loader";

const MONTH_PICKER_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// One period picker: a trigger showing the current value, a year strip and
// that year's months. App owns which months exist, the selection rules and
// the URL updates. `closeOnSelect` closes after a pick (single month); range
// endpoints stay open so both ends can be adjusted.
export function PeriodMonthPicker({
  triggerLabel,
  disabled = false,
  modal = false,
  title,
  hint,
  yearsAriaLabel,
  years,
  activeYear,
  onYearChange,
  months,
  selectedMonth,
  isMonthDisabled = (_month) => false,
  closeOnSelect = false,
  onSelect
}) {
  const [open, setOpen] = useState(false);
  const overlays = useShellOverlays(open);
  const buttonRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const fallbackProps = useOverlayTriggerFallback({ open, onOpen: () => setOpen(true), loaded: Boolean(overlays), buttonRef });
  const trigger = (
    <button ref={buttonRef} type="button" className="period-range-segment" disabled={disabled} {...(overlays ? {} : fallbackProps)}>
      {triggerLabel}
    </button>
  );
  if (!overlays) return trigger;
  return (
    <overlays.ShellPopover open={open} onOpenChange={setOpen} modal={modal} trigger={trigger} className="period-picker-popover" align="center">
      <div className="period-picker-head">
        <strong>{title}</strong>
        <span>{hint}</span>
      </div>
      <div className="period-picker-years" role="tablist" aria-label={yearsAriaLabel}>
        {years.map((year) => (
          <button
            key={year}
            type="button"
            className={`period-picker-year ${activeYear === year ? "is-active" : ""}`}
            onClick={() => onYearChange(year)}
          >
            {year}
          </button>
        ))}
      </div>
      <div className="period-picker-months">
        {months.map((month) => {
          const monthIndex = Number(month.slice(5, 7)) - 1;
          return (
            <button
              key={month}
              type="button"
              className={`period-picker-month ${month === selectedMonth ? "is-active" : ""}`}
              disabled={isMonthDisabled(month)}
              onClick={() => {
                onSelect(month);
                if (closeOnSelect) setOpen(false);
              }}
            >
              {MONTH_PICKER_LABELS[monthIndex]}
            </button>
          );
        })}
      </div>
    </overlays.ShellPopover>
  );
}
