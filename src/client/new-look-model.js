// The new look's shell rules (design.md "New look"), pure so they are tested
// on their own: the word bar's pages and order, what a sideways swipe means,
// the people row, the "everything · own only · shared only" words for the
// existing scopes, and what the ask field shows about Ask's threads.

// The word bar, in swipe order. Every word is an existing route; "trips"
// opens the trip on now (or the latest one), as no list page exists.
export const NEW_LOOK_PAGES = Object.freeze(["home", "entries", "splits", "month", "imports", "trips", "settings"]);

// The shell's tab ids (app-routing.js getSelectedTabId) as word-bar pages.
const PAGE_OF_TAB = {
  summary: "home",
  entries: "entries",
  splits: "splits",
  month: "month",
  imports: "imports",
  trip: "trips",
  settings: "settings"
};

// Pages reached from elsewhere (the Ask page, Help, Check my books) lead the
// bar under their own word, the seven pages following.
const OTHER_PAGE_WORDS = { ask: "ask", faq: "help", check: "check my books" };

/** The word-bar page a tab belongs to, or null for a page outside the bar. */
export function pageOfTab(tabId) {
  return PAGE_OF_TAB[tabId] ?? null;
}

/**
 * The word bar for a tab: the current page first (large and bold), then the
 * rest in order, wrapping round, running off the edge.
 * @returns {Array<{ page: string, word: string, current: boolean }>}
 */
export function wordBarWords(tabId) {
  const page = pageOfTab(tabId);
  if (!page) {
    const word = OTHER_PAGE_WORDS[tabId] ?? "";
    const rest = NEW_LOOK_PAGES.map((item) => ({ page: item, word: item, current: false }));
    return word ? [{ page: tabId, word, current: true }, ...rest] : rest;
  }
  const start = NEW_LOOK_PAGES.indexOf(page);
  return NEW_LOOK_PAGES.map((_, offset) => {
    const item = NEW_LOOK_PAGES[(start + offset) % NEW_LOOK_PAGES.length];
    return { page: item, word: item, current: offset === 0 };
  });
}

/** The page a sideways swipe moves to: "next" or "previous", wrapping round. */
export function stepPage(tabId, direction) {
  const index = NEW_LOOK_PAGES.indexOf(pageOfTab(tabId) ?? "");
  const count = NEW_LOOK_PAGES.length;
  if (index < 0) {
    return direction === "next" ? NEW_LOOK_PAGES[0] : NEW_LOOK_PAGES[count - 1];
  }
  const step = direction === "next" ? 1 : -1;
  return NEW_LOOK_PAGES[(index + step + count) % count];
}

// iPhone keeps the left edge for Back, so a swipe must start further in.
export const SWIPE_EDGE_PX = 24;
const SWIPE_MIN_PX = 56;
// Clearly sideways: the across distance well over the up-and-down one.
const SWIPE_SLOPE = 1.6;
const SWIPE_MAX_MS = 800;

/**
 * What one finger's movement means: "next" (moved left), "previous" (moved
 * right) or null (a scroll, a tap, a slow drag, or a start at the edge).
 * @param {{ startX: number, startY: number, endX: number, endY: number, elapsedMs: number }} move
 */
export function readSwipe({ startX, startY, endX, endY, elapsedMs }) {
  if (!(startX > SWIPE_EDGE_PX)) return null;
  if (!(elapsedMs >= 0 && elapsedMs <= SWIPE_MAX_MS)) return null;
  const dx = endX - startX;
  const dy = endY - startY;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < SWIPE_SLOPE * Math.abs(dy)) return null;
  return dx < 0 ? "next" : "previous";
}

// The existing scopes (DOMAIN.md "Scope") in the people row's words. The
// default says nothing after the name; a narrower one does ("ethan own only").
export const SCOPE_CHOICES = Object.freeze([
  Object.freeze({ key: "direct_plus_shared", word: "everything" }),
  Object.freeze({ key: "direct", word: "own only" }),
  Object.freeze({ key: "shared", word: "shared only" })
]);

/** The words after the bold name for a scope: "" for everything or an unknown key. */
export function scopeSuffix(scopeKey) {
  if (scopeKey === "direct_plus_shared") return "";
  return SCOPE_CHOICES.find((choice) => choice.key === scopeKey)?.word ?? "";
}

/**
 * The people row: the person (or household) being looked at first and bold,
 * the others after it in the household's order, Household last.
 * @param {{ people: Array<{ id: string, name: string }>, selectedViewId: string, householdLabel?: string, allowHousehold?: boolean }} input
 * @returns {Array<{ id: string, word: string, current: boolean }>}
 */
export function peopleRow({ people, selectedViewId, householdLabel = "household", allowHousehold = true }) {
  const everyone = [
    ...people.map((person) => ({ id: person.id, word: person.name })),
    ...(allowHousehold || selectedViewId === "household" ? [{ id: "household", word: householdLabel }] : [])
  ];
  const current = everyone.find((item) => item.id === selectedViewId) ?? everyone[0];
  if (!current) return [];
  return [
    { ...current, current: true },
    ...everyone.filter((item) => item !== current).map((item) => ({ ...item, current: false }))
  ];
}

// Ask's conversations as the tab keeps them (ask-conversation-store.js,
// sessionStorage "monies.askConversation.v1"), read without loading Ask.
export const ASK_THREADS_STORAGE_KEY = "monies.askConversation.v1";
const CHIP_MAX_CHARS = 24;

/**
 * How many threads have something the person said, and the first words of
 * the chat thread for the tucked-away chip ("↩ groceries so high?").
 * @param {string | null | undefined} text the stored JSON
 * @returns {{ count: number, chatFirstWords: string }}
 */
export function readAskThreads(text) {
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  const slots = data && data.v === 1 && Array.isArray(data.slots) ? data.slots : [];
  const said = (slot) => (Array.isArray(slot?.thread) ? slot.thread : []).filter((item) => item?.kind === "me" && typeof item.text === "string" && item.text.trim());
  const withWords = slots.filter((slot) => said(slot).length > 0);
  const chat = [...withWords].reverse().find((slot) => slot?.intent?.mode === "chat");
  return { count: withWords.length, chatFirstWords: chat ? shortenWords(said(chat)[0].text) : "" };
}

/** A sentence cut to whole words that fit the chip, with "…" when cut. */
export function shortenWords(text, max = CHIP_MAX_CHARS) {
  const words = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  let out = "";
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > max) return out ? `${out}…` : `${word.slice(0, max - 1)}…`;
    out = next;
  }
  return out;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The page title for a month: "December", or "December 2025" outside this year. */
export function monthTitleWords(month, today) {
  const [year, number] = String(month ?? "").split("-").map(Number);
  const name = MONTH_NAMES[number - 1];
  if (!year || !name) return "";
  return String(today ?? "").slice(0, 4) === String(year) ? name : `${name} ${year}`;
}
