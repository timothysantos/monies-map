// Charged again at a different amount (DOMAIN.md "Charged Again"): the
// preview names the person's own entries the shop charged again at another
// amount (preview.chargedAgainEntries); the person picks "Use the bank's
// charge" or "Keep both" for each. Keeping both is the default because it
// is what an import did before: nothing of the person's is removed unless
// they ask. `choices` maps an entry id to the person's pick.

/**
 * The entries the preview found, each with the choice that will be
 * committed. Other screens (the visit summary) read them from here.
 * @param {{ chargedAgainEntries?: Array<{ transactionId: string, defaultChoice: "use_bank" | "keep_both", row: { rowId: string } }> } | null | undefined} preview
 * @param {Record<string, "use_bank" | "keep_both">} [choices]
 */
export function selectChargedAgainEntries(preview, choices = {}) {
  return (preview?.chargedAgainEntries ?? []).map((item) => ({
    ...item,
    choice: choices[item.transactionId] ?? item.defaultChoice
  }));
}

// What the commit sends: the entries to replace with their bank's charge.
export function selectChargedAgainReplacements(preview, choices = {}) {
  return selectChargedAgainEntries(preview, choices)
    .filter((item) => item.choice === "use_bank")
    .map((item) => ({ transactionId: item.transactionId, rowId: item.row.rowId }));
}

// The ids a statement's check leaves out of its balance (preview request).
export function chargedAgainReplacedIds(choices = {}) {
  return Object.entries(choices).filter(([, choice]) => choice === "use_bank").map(([id]) => id);
}

// Days from the entry to the bank's charge (negative when the bank's day is
// earlier), for the "a day later" wording.
export function chargedAgainDayGap(item) {
  const from = Date.parse(`${item.date}T00:00:00Z`);
  const to = Date.parse(`${item.row.date}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

// How many entries the commit removes, for the commit bar and the done card.
// A statement counts only the entries replaced with the bank's charge (its
// superseded rows are counted from its own check); an activity file also
// counts the dropped entries and the wrong-card copies.
export function countEntriesRemovedOnCommit({ isStatement, noLongerListedCount = 0, wrongCardCount = 0, chargedAgainReplacements = [] }) {
  return (isStatement ? 0 : noLongerListedCount + wrongCardCount) + chargedAgainReplacements.length;
}
