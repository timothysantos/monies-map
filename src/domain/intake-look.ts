// A purchase another app sent that was not saved and waits for the person
// ("needs a look"; DOMAIN.md "Assistant Intake"): its one plain line and its
// one action, shared by the trip page's Needs a look (trip-page-model.js)
// and, for one on no trip, Check my books (ledger-checkup/sent-purchases.ts),
// so both say and do the same. Pure; no React.

export type IntakeLookWhyCode = "several" | "weak" | "waiting_tap" | "unsure" | "no_wallet";

export interface IntakeLookItem {
  date: string;
  why?: string;
  count?: number;
  entryIds?: string[];
  tapId?: string;
  sourceLink?: { label: string } | null;
}

const WHY = new Set<string>(["several", "weak", "waiting_tap", "unsure", "no_wallet"]);

export const INTAKE_LOOK_ACTIONS = { several: "See them", weak: "See it", waiting_tap: "Add the details", no_wallet: "Choose a cash wallet", other: "Open Entries" } as const;

export function intakeLookWhy(item: Pick<IntakeLookItem, "why" | "count" | "sourceLink">): string {
  const sent = `A purchase was sent from ${item.sourceLink?.label || "another app"}`;
  const count = item.count ?? 0;
  switch (item.why) {
    case "several": return count > 1 ? `${sent}, but ${count === 2 ? "two" : count} payments could be it.` : `${sent}, but more than one payment could be it.`;
    case "weak": return `${sent}, but the payment that may be it doesn't match closely enough.`;
    case "waiting_tap": return `${sent}, but it isn't clear which waiting Apple Pay payment it belongs to.`;
    case "unsure": return `${sent}, but part of it was marked unsure, so it wasn't saved. Send it again once it is checked.`;
    case "no_wallet": return `${sent}, but there is no cash wallet to put it on.`;
    default: return `${sent}, but no payment matches it surely.`;
  }
}

/**
 * The line's one action and where it goes (an app path with its query), or
 * null when the fix is in the sending app (a purchase marked unsure). The
 * entries that could be it (they may be on any trip, so no trip filter), the
 * waiting payment, Payment ways for a missing cash wallet, else Entries at
 * the purchase's month.
 */
export function intakeLookAction(item: IntakeLookItem): { label: string; path: string } | null {
  const why = item.why && WHY.has(item.why) ? item.why as IntakeLookWhyCode : null;
  if (why === "unsure") return null;
  if (why === "no_wallet") return { label: INTAKE_LOOK_ACTIONS.no_wallet, path: "/settings?settings_section=paymentWays" };
  const next = new URLSearchParams({ view: "household", month: item.date.slice(0, 7) });
  let label: string = INTAKE_LOOK_ACTIONS.other;
  if (why === "waiting_tap" && item.tapId) {
    next.set("waiting_tap", item.tapId);
    label = INTAKE_LOOK_ACTIONS.waiting_tap;
  } else if ((why === "several" || why === "weak") && item.entryIds?.length) {
    next.set("scope", "direct_plus_shared");
    next.set("entries_scope", "direct_plus_shared");
    for (const id of item.entryIds) next.append("entry_id", id);
    label = INTAKE_LOOK_ACTIONS[why];
  }
  return { label, path: `/entries?${next.toString()}` };
}
