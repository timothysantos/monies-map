// The new look's shell rules (design.md "New look"), pure so they are tested
// on their own: the word bar's pages and order, what a sideways swipe means,
// the people row, the "everything · own only · shared only" words for the
// existing scopes, and what the ask field shows about Ask's threads.

// The word bar, in its fixed order (also the swipe order). Every word is an existing route; "trips"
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

// Pages reached from elsewhere (the Ask page, Help, Check my books) show
// their own word after the seven, so the seven never move.
const OTHER_PAGE_WORDS = { ask: "ask", faq: "help", check: "check my books" };

/** The word-bar page a tab belongs to, or null for a page outside the bar. */
export function pageOfTab(tabId) {
  return PAGE_OF_TAB[tabId] ?? null;
}

/**
 * The word bar for a tab (owner decision, 2026-12-18): always the same order,
 * home to settings, never rearranged; the current page is marked (bold, in
 * the accent). A page outside the bar adds its own word at the end.
 * @returns {Array<{ page: string, word: string, current: boolean }>}
 */
export function wordBarWords(tabId) {
  const page = pageOfTab(tabId);
  const words = NEW_LOOK_PAGES.map((item) => ({ page: item, word: item, current: item === page }));
  const other = page ? "" : OTHER_PAGE_WORDS[tabId] ?? "";
  return other ? [...words, { page: tabId, word: other, current: true }] : words;
}

// The rail on a computer (design.md "New Look", "Desktop") has room for the
// pages reached from elsewhere too: after the seven, always in this order.
const RAIL_EXTRA_PAGES = Object.freeze(["ask", "check", "faq"]);

/**
 * The word bar turned into the desk's rail: the seven in their fixed order,
 * then ask, check my books and help, the current page marked.
 * @returns {Array<{ page: string, word: string, current: boolean }>}
 */
export function railWords(tabId) {
  const page = pageOfTab(tabId) ?? tabId;
  return [...NEW_LOOK_PAGES, ...RAIL_EXTRA_PAGES].map((item) => ({
    page: item,
    word: OTHER_PAGE_WORDS[item] ?? item,
    current: item === page
  }));
}

/** The title word for a page with no month: its own word in the bar ("settings", "help"). */
export function pageTitleWord(tabId) {
  return wordBarWords(tabId).find((item) => item.current)?.word ?? "";
}

/**
 * The page a sideways swipe moves to: "next" or "previous" in the bar's
 * order, or null at either end (no wrap from settings to home or back). From
 * a page outside the bar, next is home and previous is settings.
 * @returns {string | null}
 */
export function stepPage(tabId, direction) {
  const index = NEW_LOOK_PAGES.indexOf(pageOfTab(tabId) ?? "");
  const count = NEW_LOOK_PAGES.length;
  if (index < 0) {
    return direction === "next" ? NEW_LOOK_PAGES[0] : NEW_LOOK_PAGES[count - 1];
  }
  return NEW_LOOK_PAGES[index + (direction === "next" ? 1 : -1)] ?? null;
}

/**
 * Where the word bar scrolls so the current word is in view, moving as
 * little as it can: unchanged when the word is already whole on screen,
 * else just far enough to show it with `pad` pixels to spare.
 * @param {{ scrollLeft: number, viewWidth: number, itemLeft: number, itemWidth: number, pad?: number }} box
 *   itemLeft is the word's offset from the start of the bar's content.
 */
export function wordBarScrollLeft({ scrollLeft, viewWidth, itemLeft, itemWidth, pad = 8 }) {
  const itemRight = itemLeft + itemWidth;
  if (itemLeft >= scrollLeft && itemRight <= scrollLeft + viewWidth) return scrollLeft;
  if (itemLeft < scrollLeft) return Math.max(0, itemLeft - pad);
  return Math.max(0, itemRight + pad - viewWidth);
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

// A pull down on the Ask layer's top that closes it: more than 60 px down
// and mostly down, not sideways (that is a page swipe).
const PULL_MIN_PX = 60;

/**
 * Whether one finger's movement is a pull down that closes the Ask layer.
 * @param {{ startX: number, startY: number, endX: number, endY: number }} move
 */
export function isPullDown({ startX, startY, endX, endY }) {
  const dx = endX - startX;
  const dy = endY - startY;
  return dy > PULL_MIN_PX && dy > 2 * Math.abs(dx);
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

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The page title for a month: "December", or "December 2025" outside this year. */
export function monthTitleWords(month, today) {
  const [year, number] = String(month ?? "").split("-").map(Number);
  const name = MONTH_NAMES[number - 1];
  if (!year || !name) return "";
  return String(today ?? "").slice(0, 4) === String(year) ? name : `${name} ${year}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long until the next calendar day starts in the household's time zone
 * (Singapore's), so the shell's "today" turns over at midnight. A second
 * past midnight, so the read lands on the new day.
 * @param {Date} now
 * @param {string} timeZone
 */
export function msUntilNextAppDay(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit"
  }).formatToParts(now).map((part) => [part.type, Number(part.value)]));
  const intoDay = ((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000 + now.getMilliseconds();
  return Math.max(1000, DAY_MS - intoDay + 1000);
}

// What sits over Ask's layer and takes Escape before it: one of Ask's
// sheets, a dialog, a menu or a picker opened from inside it.
const OVER_LAYER = "[role='dialog'], [role='alertdialog'], [role='menu'], [data-radix-popper-content-wrapper]";

/**
 * Whether something other than the layer itself is open over it.
 * @param {{ querySelectorAll?: (selector: string) => Iterable<Element> } | null | undefined} doc
 * @param {Element | null} layer
 */
export function overlayAboveAskLayer(doc, layer) {
  return [...(doc?.querySelectorAll?.(OVER_LAYER) ?? [])].some((node) => node !== layer);
}
