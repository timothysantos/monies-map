// "Who you pay" in an import preview (DOMAIN.md "Payee Rule"): a payment
// out of an account that the person said what it is before is filed the same
// way, and says so ("as before"). Only the preview changes; nothing is saved
// until the person commits, and a row they change is theirs.
//
// - Only a transfer out the bank filed (a PayNow, a bill payment): an
//   expense or money in is left as the file has it.
// - Never a row that is already the other side of a transfer in the books
//   (`transferMatch`): the pair wins.
// - On a preview read again (the person changed another row), a row that
//   was filed before keeps its cue while it is still filed that way
//   (`rawRow.filedAsBefore`); one the person changed stays as they made it.
import { matchPayeeRule, payeeOutcome, type PayeeRule } from "./payee-rules";
import type { ImportPreviewRowDto } from "../types/dto";

export const FILED_AS_BEFORE_RAW_KEY = "filedAsBefore";

export function applyPayeeRulesToPreviewRows(
  previewRows: ImportPreviewRowDto[],
  rules: ReadonlyArray<Pick<PayeeRule, "accountId" | "matchKey" | "name" | "answer" | "categoryName">>,
  categoryNames: ReadonlySet<string>
) {
  if (!rules.length) return;
  for (const row of previewRows) {
    if (row.transferMatch) continue;
    const rule = matchPayeeRule(rules, row.accountId, row.description);
    if (!rule) continue;
    const outcome = payeeOutcome(rule.answer, rule.categoryName);
    if (!outcome.categoryName || !categoryNames.has(outcome.categoryName)) continue;
    const filed = { name: rule.name, answer: rule.answer, entryType: outcome.entryType, categoryName: outcome.categoryName };
    if (row.entryType === "transfer" && row.transferDirection === "out") {
      row.entryType = outcome.entryType;
      row.transferDirection = outcome.entryType === "transfer" ? "out" : undefined;
      row.categoryName = outcome.categoryName;
      row.filedAsBefore = filed;
    } else if (row.rawRow?.[FILED_AS_BEFORE_RAW_KEY] === "1" && row.entryType === outcome.entryType && row.categoryName === outcome.categoryName) {
      row.filedAsBefore = filed;
    }
  }
}
