// "Who you pay" in the import review (DOMAIN.md "Payee Rule"): a row the
// preview filed as the person said before keeps its "as before" cue only
// while it is still filed that way; a row they changed is theirs.

/** @param {{ filedAsBefore?: { entryType: string, categoryName: string }, entryType?: string, categoryName?: string, commitStatus?: string }} row */
export function isFiledAsBefore(row) {
  const filed = row?.filedAsBefore;
  return Boolean(filed) && row.entryType === filed.entryType && row.categoryName === filed.categoryName;
}

/** How many rows that will be imported are filed as before. */
export function countFiledAsBefore(rows = []) {
  return rows.filter((row) => row.commitStatus !== "skipped" && isFiledAsBefore(row)).length;
}
