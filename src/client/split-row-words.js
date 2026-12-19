import { splitsMessages } from "./copy/en-SG-splits";

// The new look's Splits activity row, as words (design.md "New look", the
// row; owner decision 2026-12-19): for a plain split expense seen by one of
// its people, the big amount is what they lent (+) or borrowed (-), the
// whole bill sits beside it ("of $22.55"), and the second line says who
// paid ("you paid", "Joyce paid"), with no amount. A refund, a settle-up, a
// correction and the household view keep their own words. Pure, so it is
// tested without a page.

/**
 * @param {{ kind: string, refundOf?: any, correction?: any, paidByPersonName?: string, shares?: Array<{ personId: string, personName: string }>, viewerTone?: string }} item
 * @param {string} viewId
 * @param {{ showDirection: boolean }} options  the viewer's side may show (money shown, not read-only)
 * @returns {{ paidLine: string | null, sign: "" | "+" | "-", showTotal: boolean, isPlainExpense: boolean }}
 */
export function splitRowWords(item, viewId, { showDirection }) {
  const isPlainExpense = item.kind === "expense" && !item.refundOf && !item.correction;
  if (!isPlainExpense) {
    return { paidLine: null, sign: "", showTotal: false, isPlainExpense };
  }
  const payer = item.shares?.find((share) => share.personName === item.paidByPersonName);
  const viewerPaid = Boolean(viewId && viewId !== "household" && payer && payer.personId === viewId);
  const paidLine = viewerPaid ? splitsMessages.rowYouPaid : splitsMessages.rowPaid(item.paidByPersonName ?? "");
  const sign = !showDirection ? "" : item.viewerTone === "in" ? "+" : item.viewerTone === "short" ? "-" : "";
  return { paidLine, sign, showTotal: Boolean(sign), isPlainExpense };
}
