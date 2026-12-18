import { flowTone, signTone, spendTone } from "./money-tone";
import type { MetricCardDto, SummaryMonthDto } from "../types/dto";

// Summary's lead cards from its month rows: the range's (summary-projection.ts)
// or one month's (the month a default Summary opens on, summary-panel.jsx),
// by the same sums, so a month's lead is the one a one-month range would show.
type MonthSums = Pick<SummaryMonthDto, "plannedIncomeMinor" | "actualIncomeMinor" | "estimatedExpensesMinor" | "realExpensesMinor" | "savingsGoalMinor" | "realizedSavingsMinor">;

export function buildSummaryMetricCards(months: MonthSums[], plannedInvestTotalMinor: number): MetricCardDto[] {
  const sum = (key: keyof MonthSums) => months.reduce((total, month) => total + (month[key] ?? 0), 0);
  const plannedTotalMinor = sum("estimatedExpensesMinor");
  const actualTotalMinor = sum("realExpensesMinor");
  const actualIncomeTotalMinor = sum("actualIncomeMinor");
  const realizedSavingsMinor = sum("realizedSavingsMinor");
  return [
    { label: "Planned income", amountMinor: sum("plannedIncomeMinor"), tone: "plan" },
    { label: "Actual income", amountMinor: actualIncomeTotalMinor, tone: flowTone(actualIncomeTotalMinor) },
    { label: "Planned spend", amountMinor: plannedTotalMinor, tone: "plan" },
    { label: "Actual spend", amountMinor: actualTotalMinor, tone: spendTone(actualTotalMinor, plannedTotalMinor) },
    { label: "Savings target", amountMinor: sum("savingsGoalMinor"), tone: "plan" },
    { label: "Realized savings", amountMinor: realizedSavingsMinor, tone: signTone(realizedSavingsMinor) },
    { label: "Planned investments", amountMinor: plannedInvestTotalMinor, tone: "plan" }
  ];
}
