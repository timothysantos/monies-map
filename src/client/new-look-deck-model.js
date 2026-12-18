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
// nothing here reads who is looking. Like decisions are one card (owner
// change, 2026-12-18): "7 left in Other · file all by best guess", "2
// transfers to link", "4 usually shared · add to Splits", each with one yes
// and one Undo; a single one stays its own card. The deck folds to one line
// ("Later", or the card swiped down) on this device until tomorrow or until
// a new decision arrives. Pure, so the order, the grouping, the fold and the
// "either of you" rule are tested on their own.

const KIND_ORDER = { transfer: 0, files: 1, shared: 2, category: 3 };
// A deck is a short run, not a backlog: the rest wait for another visit.
export const DECK_MAX = 30;
// The newest entries in Other offered a best guess; one read per distinct
// shop among them, so at most this many reads.
export const DECK_GUESS_MAX = 8;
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
 * Every decision as its own card, best first: clear transfers, waiting
 * files, usually shared, then Other; newest first inside each kind.
 * @param {{
 *   otherEntries?: Array<{ entry: any, guess: string | null }>,
 *   clearPairs?: Array<{ fromEntryId: string, toEntryId: string, date: string, amountMinor: number, currency?: string, fromAccountName?: string, toAccountName?: string }>,
 *   sharedGroups?: any[],
 *   waitingFiles?: { count: number, newestDate?: string } | null
 * }} sources
 */
export function buildDeckItems({ otherEntries = [], clearPairs = [], sharedGroups = [], waitingFiles = null }) {
  const cards = [];
  for (const pair of clearPairs ?? []) {
    if (!pair?.fromEntryId || !pair?.toEntryId) continue;
    cards.push({
      key: `transfer:${pair.fromEntryId}:${pair.toEntryId}`,
      count: 1,
      kind: "transfer",
      title: "transfer",
      amountMinor: pair.amountMinor,
      currency: pair.currency ?? "SGD",
      date: pair.date,
      detail: [pair.fromAccountName, pair.toAccountName].filter(Boolean).join(" to "),
      owner: "",
      accountName: "",
      yesWords: "link them as one transfer",
      note: TRANSFER_NOTE,
      yesButton: "yes, link them",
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
      count: 1,
      fileCount: waitingFiles.count,
      date: waitingFiles.newestDate ?? "",
      detail: "",
      owner: "",
      accountName: "",
      yesWords: "open Imports to save them",
      yesButton: "yes, open Imports",
      yes: { kind: "open", pathname: "/imports" },
      other: { kind: "open", pathname: "/imports" }
    });
  }
  for (const group of sharedGroups ?? []) {
    for (const entry of group?.entries ?? []) {
      if (!entry?.id) continue;
      cards.push({
        key: `shared:${entry.id}`,
      count: 1,
        kind: "shared",
        title: group.shopName || entry.description,
        amountMinor: entry.amountMinor,
        currency: entry.currency ?? group.currency ?? "SGD",
        date: entry.date,
        detail: group.groupName && group.groupId !== "split-group-none" ? group.groupName : "",
        owner: entry.ownerName || group.ownerName || "",
        accountName: "",
        yesWords: `add to Splits, ${shareWords(group)}`,
        yesButton: "yes, add it",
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
      count: 1,
      kind: "category",
      title: entry.description,
      amountMinor: entry.amountMinor,
      currency: "SGD",
      date: entry.date,
      detail: "",
      owner: entry.ownershipType === "shared" ? "" : entry.ownerName ?? "",
      accountName: entry.accountName ?? "",
      yesWords: `file under ${guess}`,
      yesButton: "yes, file it",
      yes: { kind: "category", entryId: entry.id, categoryName: guess, month: String(entry.date).slice(0, 7) },
      other: { kind: "entry", entryId: entry.id, month: String(entry.date).slice(0, 7) }
    });
  }
  const seen = new Set();
  return cards
    .filter((card) => {
      if (seen.has(card.key)) return false;
      seen.add(card.key);
      return true;
    })
    .sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
      || String(right.date).localeCompare(String(left.date))
      || left.key.localeCompare(right.key))
    .slice(0, DECK_MAX);
}


// How a group of like decisions reads, and its one yes.
// Said before the tap: a link is not for ever (Check my books says the same).
export const TRANSFER_NOTE = "you can unlink them later from either entry's details";

const GROUP_WORDS = {
  transfer: (count) => ({ title: `${count} transfers to link`, yesWords: `link all ${count} pairs`, yesButton: `yes, link all ${count}` }),
  shared: (count) => ({ title: `${count} usually shared`, yesWords: `add all ${count} to Splits as usual`, yesButton: `yes, add all ${count}` }),
  category: (count) => ({ title: `${count} left in Other`, yesWords: `file all ${count} by best guess`, yesButton: `yes, file all ${count}` })
};

function groupYes(kind, items) {
  if (kind === "transfer") {
    return { kind: "link", pairs: items.map((item) => ({ fromEntryId: item.yes.fromEntryId, toEntryId: item.yes.toEntryId })) };
  }
  if (kind === "shared") {
    return { kind: "split", items: items.map((item) => ({ entryId: item.yes.entryId, splitGroupId: item.yes.splitGroupId, payerShareBasisPoints: item.yes.payerShareBasisPoints })) };
  }
  return {
    kind: "category",
    changes: items.map((item) => ({ entryId: item.yes.entryId, categoryName: item.yes.categoryName })),
    month: items[0]?.yes.month ?? ""
  };
}

/**
 * The deck as it is shown: like decisions in one card (two or more of a
 * kind), a single one as it is; the biggest groups first, then by urgency
 * (transfers, files, usually shared, Other) and the newest. `openKind` is a
 * group the person opened with "other": its decisions show one at a time.
 * @param {any[]} items buildDeckItems' cards
 * @param {{ openKind?: string }} [options]
 */
export function groupDeck(items, { openKind = "" } = {}) {
  const byKind = new Map();
  for (const item of items) {
    if (!byKind.has(item.kind)) byKind.set(item.kind, []);
    byKind.get(item.kind).push(item);
  }
  const cards = [];
  for (const [kind, list] of byKind) {
    if (list.length < 2 || !GROUP_WORDS[kind] || kind === openKind) {
      cards.push(...list);
      continue;
    }
    const total = list.reduce((sum, item) => sum + (Number.isFinite(item.amountMinor) ? item.amountMinor : 0), 0);
    cards.push({
      key: `group:${kind}:${list.map((item) => item.key).sort().join(",")}`,
      kind,
      group: true,
      count: list.length,
      ...GROUP_WORDS[kind](list.length),
      ...(kind === "transfer" ? { note: TRANSFER_NOTE } : {}),
      amountMinor: total,
      currency: list[0].currency ?? "SGD",
      date: list[0].date,
      detail: "",
      owner: "",
      accountName: "",
      itemKeys: list.map((item) => item.key),
      yes: groupYes(kind, list),
      other: { kind: "open-group", groupKind: kind }
    });
  }
  return cards.sort((left, right) => right.count - left.count
    || KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
    || String(right.date).localeCompare(String(left.date))
    || left.key.localeCompare(right.key));
}

/** The deck for the sources: grouped, best first. */
export function buildDeck(sources, options = {}) {
  return groupDeck(buildDeckItems(sources), options);
}

/** How many decisions a deck holds (a group counts each one). */
export function deckDecisionCount(cards) {
  return (cards ?? []).reduce((sum, card) => sum + (card.count ?? 1), 0);
}

/**
 * Whose the card is, and that either person may decide it: "Serene's UOB
 * One · either of you". Every card says it: the deck is the
 * household's.
 */
export function cardWhoseLine(card) {
  const owner = card?.owner ? `${card.owner}'s` : "";
  const whose = [owner, card?.accountName ?? ""].filter(Boolean).join(" ") || "the household's";
  return `${whose} · either of you`;
}

/**
 * Whether a person (or the household view) may act on a card: always, for
 * anyone in the household (owner instruction, 2026-12-18). The viewer is
 * deliberately not compared with the card's owner.
 */
export function canActOnCard(card, viewerId) {
  return Boolean(card) && typeof viewerId === "string" && viewerId.length > 0;
}

// ---- The fold: the deck as one line, on this device ----------------------

// A finger moved down this far on the card's handle folds the deck.
export const FOLD_SWIPE_PX = 60;

/**
 * Whether a finger's move folds the deck: it started on the card's handle,
 * the page was already at its top (so it is not a scroll), and it went down
 * more than 60px, mostly down. Anything else is a scroll or a tap.
 * @param {{ onHandle: boolean, scrollY: number, startX: number, startY: number, endX: number, endY: number }} move
 */
export function isFoldSwipe({ onHandle, scrollY, startX, startY, endX, endY }) {
  if (!onHandle || !(scrollY <= 1)) return false;
  const dy = endY - startY;
  return dy > FOLD_SWIPE_PX && dy > 1.5 * Math.abs(endX - startX);
}

export const DECK_FOLD_STORAGE_KEY = "monies-map:new-look-fold.v1";

/** The day after a "YYYY-MM-DD" day. */
export function dayAfter(day) {
  // Calendar arithmetic on the day itself (UTC midnight on both sides), never
  // a clock reading, so no time zone can move it.
  const [year, month, date] = String(day).split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  const pad = (value) => String(value).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

// Each decision the deck holds (a group's own decisions, not the group).
function decisionKeys(cards) {
  return (cards ?? []).flatMap((card) => card.itemKeys ?? [card.key]);
}

/** Folding the deck now: until tomorrow, for the decisions it holds now. */
export function foldDeck(cards, today) {
  return { until: dayAfter(today), keys: [...new Set(decisionKeys(cards))].sort() };
}

/**
 * Whether the deck stays folded: until the day after it was folded, and
 * only while every decision in it was already there when it was folded (a
 * new one opens it again). Decisions done since do not open it.
 */
export function isDeckFolded(fold, cards, today) {
  if (!fold || typeof fold.until !== "string" || !Array.isArray(fold.keys) || !(today < fold.until)) return false;
  const known = new Set(fold.keys);
  return decisionKeys(cards).every((key) => known.has(key));
}

/** The kept fold, or null when it cannot be read or its day has come. */
export function readFold(text, today) {
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!data || typeof data.until !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.until) || !(today < data.until) || !Array.isArray(data.keys)) return null;
  return { until: data.until, keys: data.keys.filter((key) => typeof key === "string") };
}
