import { getCurrentMonthKey } from "../lib/month";
import { buildLeadChangeNote, formatSummaryLeadRange } from "./summary-lead-model";
import { SpendLeadGroup } from "./ui/spend-lead-group";
import { useMoneyPrivacy } from "./money-privacy";
import { useMemo } from "react";
import { useIsMobileLayout } from "./use-viewport";
import { money } from "./formatters";
import { moneyToneClass } from "./money-tone-class";
import { summaryOverPlanCopy as overCopy } from "./copy/summary-over-plan-copy";

// The Summary top (design.md, "Lead · Support · Detail" and "Summary lead"):
// the lead card is spend against plan over the range, the full width of the
// Summary. Wider than a phone, Income and Saved are its stat strip (the
// Month lead's), beside the money jobs, and from a 960 px card the lead is
// two columns (summary-lead.css). A phone keeps them as soft pills under the
// card. Hidden money: the amounts are dots in plain ink, the bar keeps only
// its track, the percent and "under/over plan" go, and the figures lose
// their tone (the money-tone rule in styles.css). Until the cards arrive
// nothing shows (the old tile row scrolled sideways on a phone). `model` is
// buildSummaryLeadModel's, built by the panel; `view` is Plan or Simple
// (lead-view.js; Simple until the person chooses).
export function SummaryLead({ model, view, onViewChange, categoryShare, rangeStartMonth, rangeEndMonth, spendChange = undefined, overPlan = undefined }) {
  const phone = useIsMobileLayout();
  const { areTotalsVisible } = useMoneyPrivacy();
  // The same note, rule and words as under Spending mix's total (summary-lead-model.js).
  const changeNote = useMemo(() => buildLeadChangeNote(spendChange, { hidden: !areTotalsVisible }), [spendChange, areTotalsVisible]);
  if (!model) {
    return null;
  }
  return (
    <>
    <SpendLeadGroup
      model={model}
      view={view}
      onViewChange={onViewChange}
      categoryShare={categoryShare}
      changeNote={changeNote}
      inline={!phone}
      leadClassName="summary-lead"
      periodLabel={formatSummaryLeadRange(rangeStartMonth, rangeEndMonth)}
      period={{ startMonth: rangeStartMonth, endMonth: rangeEndMonth, inProgress: rangeEndMonth === getCurrentMonthKey() }}
    />
    {view === "plan" && areTotalsVisible && overPlan?.length ? <OverPlanLine rows={overPlan} month={rangeEndMonth} /> : null}
    </>
  );
}

// The categories over plan this month, under the lead (design.md "Summary
// lead", "Over plan"): one short line, the server's at most 3 (furthest over
// first, summary-over-plan.ts), each amount rose text and an openable plan
// figure (Open plan, Ask about this), as the Month wrap-up's over-plan lines.
// Plan only: Simple leaves the plan out. Hidden money: no line at all, since
// "over plan" tells which side of the plan the money fell.
function OverPlanLine({ rows, month }) {
  return (
    <p className="summary-over-plan" data-summary-over-plan data-fig-period={`${month}:${month}`} aria-label={overCopy.listLabel}>
      <span className="summary-over-plan-label">{overCopy.label}</span>
      {rows.map((row) => (
        <span key={row.id} className="summary-over-plan-item">
          {row.name}{" "}
          <span
            className={moneyToneClass("short")}
            data-fig="plan"
            data-fig-plan=""
            data-fig-name={row.name}
            role="button"
            tabIndex={0}
          >
            {money(row.actualMinor - row.plannedMinor)}
          </span>
        </span>
      ))}
    </p>
  );
}
