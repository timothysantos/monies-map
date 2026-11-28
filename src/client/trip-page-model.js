// The trip page's readings that need a little work in the browser
// (DOMAIN.md "Trip page"; trip-panel.jsx). Pure, so the figure tests run
// them on the page DTO exactly as the panel does.

import { tripPageCopy as copy } from "./copy/en-SG-trip";

const LOOK_WHY = new Set(["several", "weak", "waiting_tap", "unsure", "no_wallet"]);

// How firm Spent is (money-figures.ts `tripPageFigures` byFirmness): the
// parts in the server's order, each with every entry id behind it. The
// server sends the part with the most entries without its ids; they are
// the days' ids less the other parts' (the days hold every entry Spent
// counts, and each is in exactly one part).
// Where a "Needs a look" line's one action goes: the place that already
// fixes it. A payment with no amount opens its card at the top of Entries
// (the trip view does not show that card); an entry opens its editor in the
// household's trip view, whose lead's "Open <trip>" is the way back; two
// that may be one purchase open the trip view with just the two. The URL's
// month stays.
export function needsLookTarget(item, { tripId, search = "", entriesOnly = false }) {
  const current = new URLSearchParams(search);
  const next = new URLSearchParams({ view: "household" });
  if (item.reason === "no_amount") {
    next.set("month", item.date.slice(0, 7));
    next.set("waiting_tap", item.id);
    return { pathname: "/entries", search: `?${next.toString()}` };
  }
  if (item.reason === "receipt_unsure" || entriesOnly) {
    // An assistant's purchase that was not saved: the entries that could be
    // it (they may be off the trip, so no trip filter), the waiting payment,
    // Payment ways for a missing cash wallet, else Entries at that month.
    if (item.why === "no_wallet") return { pathname: "/settings", search: "?settings_section=paymentWays" };
    next.set("month", item.date.slice(0, 7));
    if (item.why === "waiting_tap" && item.tapId) {
      next.set("waiting_tap", item.tapId);
    } else if ((item.why === "several" || item.why === "weak") && item.entryIds?.length) {
      next.set("scope", "direct_plus_shared");
      next.set("entries_scope", "direct_plus_shared");
      for (const id of item.entryIds) next.append("entry_id", id);
    }
    return { pathname: "/entries", search: `?${next.toString()}` };
  }
  const month = current.get("month");
  if (month) next.set("month", month);
  next.set("scope", "direct_plus_shared");
  next.set("entries_scope", "direct_plus_shared");
  next.set("entry_trip", tripId);
  if (item.reason === "maybe_copy") {
    next.append("entry_id", item.id);
    next.append("entry_id", item.otherId);
  } else {
    next.set("editing_entry", item.id);
  }
  return { pathname: "/entries", search: `?${next.toString()}` };
}

// A "Needs a look" line as the page shows it: the name, why (one plain
// sentence), and its one action with where it goes (null when the fix is
// not something this app can do, such as a receipt marked unsure). A reason
// the page has no words for, or a line missing what its action needs, is
// the generic line, never nothing.
export function needsLookLine(item, { tripId, search = "", groupName = "" }) {
  const bare = item.reason === "no_amount" && !item.name;
  const name = bare ? copy.lookBareName : item.name ?? "";
  const entriesAtDay = () => (item.date ? needsLookTarget({ ...item, reason: "other" }, { tripId, search, entriesOnly: true }) : null);
  if (item.reason === "receipt_unsure") {
    const why = LOOK_WHY.has(item.why) ? item.why : "";
    const entryIds = item.entryIds ?? [];
    let action = copy.lookAction.receipt_unsure.other;
    let target = entriesAtDay();
    if ((why === "several" || why === "weak") && entryIds.length) {
      action = copy.lookAction.receipt_unsure[why];
      target = needsLookTarget(item, { tripId, search });
    } else if (why === "waiting_tap" && item.tapId) {
      action = copy.lookAction.receipt_unsure.waiting_tap;
      target = needsLookTarget(item, { tripId, search });
    } else if (why === "no_wallet") {
      action = copy.lookAction.receipt_unsure.no_wallet;
      target = needsLookTarget(item, { tripId, search });
    } else if (why === "unsure") {
      action = null;
      target = null;
    }
    return { name, why: copy.lookWhy.receipt_unsure({ ...item, why }), action, target: action ? target : null };
  }
  if (item.reason === "unknown" || !copy.lookWhy[item.reason]) {
    return { name, why: copy.lookWhy.unknown(), action: copy.lookAction.unknown, target: entriesAtDay() };
  }
  const action = bare ? copy.lookBareAction : copy.lookAction[item.reason];
  return { name, why: copy.lookWhy[item.reason](item, groupName), action, target: needsLookTarget(item, { tripId, search }) };
}

export function firmnessParts(page) {
  const parts = page?.firmness?.parts ?? [];
  const named = new Set(parts.flatMap((part) => part.entryIds ?? []));
  const rest = (page?.days ?? []).flatMap((day) => day.entryIds).filter((id) => !named.has(id));
  return parts.map((part) => ({ part: part.part, amountMinor: part.amountMinor, entryIds: part.entryIds ?? rest }));
}
