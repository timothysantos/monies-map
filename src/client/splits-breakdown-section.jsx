import { useMemo, useState } from "react";

import { SpendingMixChart } from "./category-visuals";
import { messages } from "./copy/en-SG";
import { entriesMessages } from "./copy/en-SG-entries";
import { splitsMessages } from "./copy/en-SG-splits";
import { EmptyState } from "./ui-states";
import {
  getDonutItemId,
  getVisibleDonutData,
  sumDonutValueMinor,
  toggleHiddenDonutItemIds
} from "./donut-visibility";
import { moniesClient } from "./monies-client-service";
import { CategoryGlyph } from "./ui-components";
import { PrivateMoney } from "./money-privacy";
import { SplitsLeadCard } from "./splits-lead-card";
import { useSplitGroupTrip } from "./use-split-group-trip";
import { SplitsDonutModeSwitch } from "./splits-donut-mode-switch";
import { createDonutModeStore, resolveDonutMode } from "./splits-donut-mode";
import { paletteColour } from "./palette-colour";
import { rowMotionProps } from "./row-motion";

const { format: formatService } = moniesClient;

export function SplitsBreakdownSection({
  showBreakdown,
  // The active group's currency: its balance and spend are in that currency.
  currency = "SGD",
  lead,
  activeGroup,
  donutRows,
  donutChart,
  wholeGroupDonutChart = donutChart,
  wholeGroupDonutRows = donutRows,
  // The household reading has one chart, so no switch.
  isHousehold = false,
  categories,
  onToggleBreakdown,
  onAddExpense,
  searchControl = null,
  leadControls,
  onOpenHistory,
  isRefreshingDerived = false,
  readOnly = false
}) {
  const [hiddenCategoryIds, setHiddenCategoryIds] = useState(() => new Set());
  // The trip this group belongs to, for the lead's link back (existing data).
  const trip = useSplitGroupTrip(isHousehold ? "" : activeGroup?.id ?? "");
  // "Your share" or "Whole group", kept on this device and across groups.
  const modeStore = useMemo(() => createDonutModeStore(), []);
  const [storedMode, setStoredMode] = useState(() => modeStore.read());
  const mode = resolveDonutMode(storedMode, isHousehold);
  const isWholeGroup = mode === "group";
  const shownChart = isWholeGroup ? wholeGroupDonutChart : donutChart;
  const shownRows = isWholeGroup ? wholeGroupDonutRows : donutRows;
  const centreLabel = isWholeGroup && !isHousehold
    ? lead?.wholeGroupDonutLabel
    : lead?.donutLabel;
  const visibleDonutChart = useMemo(
    () => getVisibleDonutData(shownChart, hiddenCategoryIds),
    [shownChart, hiddenCategoryIds]
  );

  function chooseMode(next) {
    setStoredMode(next);
    modeStore.write(next);
  }
  const visibleTotalMinor = sumDonutValueMinor(visibleDonutChart);

  function toggleCategoryVisibility(item) {
    setHiddenCategoryIds((current) => toggleHiddenDonutItemIds(current, getDonutItemId(item)));
  }

  return (
    <>
      {lead ? <SplitsLeadCard
        lead={lead}
        groupId={activeGroup?.id}
        iconKey={activeGroup?.iconKey}
        currency={currency}
        readOnly={readOnly}
        showBreakdown={showBreakdown}
        onToggleBreakdown={onToggleBreakdown}
        onOpenHistory={onOpenHistory}
        onAddExpense={onAddExpense}
        trip={trip}
        {...leadControls}
      /> : null}
      {isRefreshingDerived ? (
        <div className="split-derived-refreshing" role="status" aria-live="polite">
          <span className="app-spinner" aria-hidden="true" />
          <span>Group balances and shared totals are updating.</span>
        </div>
      ) : null}

      {showBreakdown ? (
        <section className="split-donut-panel">
          {donutRows.length ? (
            <>
            {isHousehold ? null : <SplitsDonutModeSwitch mode={mode} onChange={chooseMode} />}
            <div className="entries-breakdown-panel split-breakdown-panel">
              <div className="entries-breakdown-chart">
                <SpendingMixChart
                  data={visibleDonutChart}
                  categories={categories}
                  totalMinor={visibleTotalMinor}
                  totalLabel={centreLabel ?? entriesMessages.totalSpend}
                  currency={currency}
                  compact
                  height={300}
                  innerRadius={58}
                  outerRadius={96}
                />
                {hiddenCategoryIds.size ? (
                  <button type="button" className="subtle-action donut-reset-action" onClick={() => setHiddenCategoryIds(new Set())}>
                    {messages.common.resetHiddenCategories(hiddenCategoryIds.size)}
                  </button>
                ) : null}
              </div>
              <div className="entries-breakdown-list category-list">
                {shownRows.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`category-row category-row-button motion-row ${hiddenCategoryIds.has(getDonutItemId(item)) ? "is-hidden-from-donut" : ""}`}
                    {...rowMotionProps({ name: item.label, iconKey: item.theme.iconKey, color: item.theme.color })}
                    aria-pressed={!hiddenCategoryIds.has(getDonutItemId(item))}
                    onClick={() => toggleCategoryVisibility(item)}
                  >
                    <div className="category-key">
                      <span className="category-icon category-icon-static" style={{ "--category-color": paletteColour(item.theme.color) }}>
                        <CategoryGlyph iconKey={item.theme.iconKey} />
                      </span>
                      <div>
                        <strong>{item.label}</strong>
                        <p><PrivateMoney>{formatService.moneyWithCurrency(item.valueMinor, currency)}</PrivateMoney> • {item.entryCount} {item.entryCount === 1 ? "entry" : "entries"} • {hiddenCategoryIds.has(getDonutItemId(item)) ? messages.common.hiddenFromChart : messages.common.shownInChart}</p>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
            </>
          ) : (
            <EmptyState>{splitsMessages.noEntries}</EmptyState>
          )}
        </section>
      ) : null}
      {searchControl}
    </>
  );
}
