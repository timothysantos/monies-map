// The new look's decision cards on Home (design.md "New look", "Cards
// waiting"). Each card is one thing the household's own data already asks
// for, with a "yes" that runs an existing command:
//
// - a clear transfer pair (Check my books' clear pairs): yes links it
//   through POST /api/ledger-checkup/clear-pairs;
// - bank files waiting (the share sheet's waiting files): yes opens Imports,
//   where Save all is;
// - an entry that is usually shared (Splits' "Usually shared"): yes adds it
//   to Splits with the usual split through POST /api/splits/expenses/add-usual;
// - an entry left in Other with a best guess (the Category Guess): yes files
//   it there through POST /api/entries/update-category.
//
// Cards are the household's, not one person's (owner instruction,
// 2026-12-18): either person can decide any card, whoever's money it is, so
// nothing here reads who is looking. "Later" puts a card away on this device
// until tomorrow, like the reminders' Later. Pure, so the order, the
// sources and the "either of you" rule are tested on their own.

const KIND_ORDER = { transfer: 0, files: 1, shared: 2, category: 3 };
// A deck is a short run, not a backlog: the rest wait for another visit.
export const DECK_MAX = 30;
export const DECK_GUESS_MAX = 5;
export const OTHER_CATEGORY = "Other";

/** An entry that sits in Other and is spending (the Other cards' source). */
export function isLeftInOther(entry) {
  return Boolean(entry)
    && entry.categoryName === OTHER_CATEGORY
    && entry.entryType === "expense"
    && Number(entry.amountMinor) > 0;
}

/** The newest entries left in Other, at most `limit`, for the guesses. */
export function entriesLeftInOther(entries, limit = DECK_GUESS_MAX) {
  return (Array.isArray(entries) ? entries : [])
    .filter(isLeftInOther)
    .sort((left, right) => String(right.date).localeCompare(String(left.date)) || String(left.id).localeCompare(String(right.id)))
    .slice(0, limit);
}

function shareWords(group) {
  if (group.basisPoints === 5000) return `half each with ${group.otherPersonName}`;
  const own = Math.round(group.basisPoints / 100);
  return `${group.ownerName} ${own}%, ${group.otherPersonName} ${100 - own}%`;
}

/**
 * The cards, best first: clear transfers, waiting files, usually shared,
 * then Other. Newest first inside each kind. A card put away until a day
 * after today does not show.
 * @param {{
 *   otherEntries?: Array<{ entry: any, guess: string | null }>,
 *   clearPairs?: Array<{ fromEntryId: string, toEntryId: string, date: string, amountMinor: number, currency?: string, fromAccountName?: string, toAccountName?: string }>,
 *   sharedGroups?: any[],
 *   waitingFiles?: { count: number, newestDate?: string } | null,
 *   later?: Record<string, string>,
 *   today: string
 * }} sources
 */
export function buildDeck({ otherEntries = [], clearPairs = [], sharedGroups = [], waitingFiles = null, later = {}, today }) {
  const cards = [];
  for (const pair of clearPairs ?? []) {
    if (!pair?.fromEntryId || !pair?.toEntryId) continue;
    cards.push({
      key: `transfer:${pair.fromEntryId}:${pair.toEntryId}`,
      kind: "transfer",
      title: "transfer",
      amountMinor: pair.amountMinor,
      currency: pair.currency ?? "SGD",
      date: pair.date,
      detail: [pair.fromAccountName, pair.toAccountName].filter(Boolean).join(" to "),
      owner: "",
      accountName: "",
      yesWords: "link them as one transfer",
      yes: { kind: "link", fromEntryId: pair.fromEntryId, toEntryId: pair.toEntryId },
      other: { kind: "open", pathname: "/check" }
    });
  }
  if (waitingFiles && waitingFiles.count > 0) {
    cards.push({
      key: `files:${waitingFiles.newestDate ?? ""}:${waitingFiles.count}`,
      kind: "files",
      title: "bank files",
      amountMinor: null,
      count: waitingFiles.count,
      date: waitingFiles.newestDate ?? "",
      detail: "",
      owner: "",
      accountName: "",
      yesWords: "open Imports to save them",
      yes: { kind: "open", pathname: "/imports" },
      other: { kind: "open", pathname: "/imports" }
    });
  }
  for (const group of sharedGroups ?? []) {
    for (const entry of group?.entries ?? []) {
      if (!entry?.id) continue;
      cards.push({
        key: `shared:${entry.id}`,
        kind: "shared",
        title: group.shopName || entry.description,
        amountMinor: entry.amountMinor,
        currency: entry.currency ?? group.currency ?? "SGD",
        date: entry.date,
        detail: group.groupName && group.groupId !== "split-group-none" ? group.groupName : "",
        owner: entry.ownerName || group.ownerName || "",
        accountName: "",
        yesWords: `add to Splits, ${shareWords(group)}`,
        yes: {
          kind: "split",
          entryId: entry.id,
          splitGroupId: group.groupId,
          payerShareBasisPoints: group.payerShareBasisPoints
        },
        other: { kind: "open", pathname: "/splits" }
      });
    }
  }
  for (const item of otherEntries ?? []) {
    const entry = item?.entry;
    const guess = typeof item?.guess === "string" ? item.guess.trim() : "";
    // No best guess, or a guess of Other again: there is no yes to offer.
    if (!isLeftInOther(entry) || !guess || guess === OTHER_CATEGORY) continue;
    cards.push({
      key: `category:${entry.id}`,
      kind: "category",
      title: entry.description,
      amountMinor: entry.amountMinor,
      currency: "SGD",
      date: entry.date,
      detail: "",
      owner: entry.ownershipType === "shared" ? "" : entry.ownerName ?? "",
      accountName: entry.accountName ?? "",
      yesWords: guess,
      yes: { kind: "category", entryId: entry.id, categoryName: guess, month: String(entry.date).slice(0, 7) },
      other: { kind: "entry", entryId: entry.id, month: String(entry.date).slice(0, 7) }
    });
  }
  const seen = new Set();
  return cards
    .filter((card) => {
      if (seen.has(card.key)) return false;
      seen.add(card.key);
      return !isPutAway(later, card.key, today);
    })
    .sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
      || String(right.date).localeCompare(String(left.date))
      || left.key.localeCompare(right.key))
    .slice(0, DECK_MAX);
}

/**
 * Whose the card is, and that either person may decide it: "Serene's UOB
 * One · either of you can decide". Every card says it: the deck is the
 * household's.
 */
export function cardWhoseLine(card) {
  const owner = card?.owner ? `${card.owner}'s` : "";
  const whose = [owner, card?.accountName ?? ""].filter(Boolean).join(" ") || "the household's";
  return `${whose} · either of you can decide`;
}

/**
 * Whether a person (or the household view) may act on a card: always, for
 * anyone in the household (owner instruction, 2026-12-18). The viewer is
 * deliberately not compared with the card's owner.
 */
export function canActOnCard(card, viewerId) {
  return Boolean(card) && typeof viewerId === "string" && viewerId.length > 0;
}

// ---- Later: put away on this device until tomorrow -------------------------

export const DECK_LATER_STORAGE_KEY = "monies-map:new-look-later.v1";

/** The day after a "YYYY-MM-DD" day. */
export function dayAfter(day) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function isPutAway(later, key, today) {
  const until = later?.[key];
  return typeof until === "string" && today < until;
}

/** The kept Later choices, without the ones whose day has come. */
export function readLater(text, today) {
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  const kept = {};
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const [key, until] of Object.entries(data)) {
      if (typeof until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(until) && today < until) kept[key] = until;
    }
  }
  return kept;
}

/** Later on a card: away until tomorrow. */
export function putAway(later, key, today) {
  return { ...readLater(JSON.stringify(later ?? {}), today), [key]: dayAfter(today) };
}
