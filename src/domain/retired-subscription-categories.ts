// Retiring the two subscription categories (owner decision, 2026-12-02:
// "Category says what the money is for. Repeating says how it behaves. Only
// categories get a budget."; DOMAIN.md "Repeating Charge", "Moving the old
// subscription categories"). Their names said how often a charge comes, which
// Repeats now says. New installs never have them; a household that still has
// either sees a proposal in Settings and nothing moves until it confirms
// (app-repository-retired-categories.ts writes it, in one batch).
//
// This module is pure: it names the two categories (the one source file that
// may: src/domain/retired-names.ts), guesses each payee's real home, and
// works out what happens to the plan, so the panel's preview and the
// server's write are the same arithmetic.

export const RETIRED_SUBSCRIPTION_CATEGORY_NAMES: readonly string[] = Object.freeze(["Subscriptions MO", "Subscriptions YR"]);
export const APPS_AND_SOFTWARE = "Apps and software";

const RETIRED_KEYS = new Set(RETIRED_SUBSCRIPTION_CATEGORY_NAMES.map((name) => name.toLowerCase()));

export function isRetiredSubscriptionCategory(name: string | null | undefined): boolean {
  return RETIRED_KEYS.has(String(name ?? "").trim().toLowerCase());
}

// Where a charge that was filed by its rhythm belongs by what it is for. The
// first match wins; a payee none of these name is an app or a service.
const HOMES: ReadonlyArray<{ pattern: RegExp; categoryName: string }> = [
  { pattern: /NETFLIX|\bHBO|YOUTUBE|DISNEY|SPOTIFY|\bVIU\b/, categoryName: "Entertainment" },
  { pattern: /JOSEPH ?PRINCE/, categoryName: "Church" },
  { pattern: /ANYWHEEL|ANYWHERE|HELLO ?RIDE/, categoryName: "Public Transport" },
  { pattern: /AMAZON PRIME|AMZN PRIME|PRIME VIDEO/, categoryName: "Shopping" },
  { pattern: /APPLE\.COM\/BILL|ITUNES|ICLOUD|OPENAI|CHATGPT|CURSOR|CAPCUT|CLOUDFLARE|GOOGLE ?ONE|GOOGLE ?STORAGE/, categoryName: APPS_AND_SOFTWARE }
];

/**
 * The category a charge filed under an old subscription category should move
 * to, by its description (or a rule's or habit's text): one of the homes
 * above when the household has that category, else Apps and software.
 */
export function guessHome(text: string | null | undefined, categoryNames: readonly string[] = []): string {
  const upper = String(text ?? "").toUpperCase();
  const home = HOMES.find((item) => item.pattern.test(upper))?.categoryName ?? APPS_AND_SOFTWARE;
  if (!categoryNames.length || home === APPS_AND_SOFTWARE) {
    return home;
  }
  const own = categoryNames.find((name) => name.toLowerCase() === home.toLowerCase());
  return own ?? APPS_AND_SOFTWARE;
}

export interface RetiredMoveWeight {
  month: string;
  personId: string | null;
  payeeKey: string;
  // Spending in the month (expenses only), in cents.
  amountMinor: number;
}

export interface RetiredMovePlanLine {
  id: string;
  month: string;
  personId: string | null;
  categoryName: string;
  label: string;
  plannedMinor: number;
  // The charges the line was matched to: the line follows them. A charge in
  // another category already (`categoryName`) stays there.
  linked: Array<{ payeeKey: string; amountMinor: number; categoryName?: string }>;
}

export interface RetiredMovePart {
  categoryName: string;
  plannedMinor: number;
}

export interface RetiredMoveLineResult {
  id: string;
  month: string;
  parts: RetiredMovePart[];
}

export interface RetiredMoveMonth {
  month: string;
  before: RetiredMovePart[];
  after: RetiredMovePart[];
}

// Splits a whole amount by weights to the cent: largest remainder, ties to
// the earlier name, so the parts always add back to the whole.
export function splitByWeights(totalMinor: number, weights: Map<string, number>): RetiredMovePart[] {
  const entries = [...weights.entries()].filter(([, weight]) => weight > 0).sort((left, right) => left[0].localeCompare(right[0]));
  const sum = entries.reduce((total, [, weight]) => total + weight, 0);
  if (!entries.length || sum <= 0) {
    return [];
  }
  const sign = totalMinor < 0 ? -1 : 1;
  const whole = Math.abs(totalMinor);
  const raw = entries.map(([categoryName, weight]) => ({ categoryName, exact: (whole * weight) / sum }));
  const parts = raw.map((item) => ({ categoryName: item.categoryName, plannedMinor: Math.floor(item.exact) }));
  let left = whole - parts.reduce((total, part) => total + part.plannedMinor, 0);
  const order = raw
    .map((item, index) => ({ index, remainder: item.exact - Math.floor(item.exact) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index].plannedMinor += 1;
    left -= 1;
  }
  return parts.filter((part) => part.plannedMinor !== 0).map((part) => ({ ...part, plannedMinor: part.plannedMinor * sign }));
}

function addTo(map: Map<string, number>, key: string, amount: number) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

/**
 * What happens to each plan line in an old category: a line matched to
 * charges follows them, whole, to where most of their money goes (it stays
 * one line, with its matches); any other line follows how its month's
 * charges move (the person's own when they have some, else the household's),
 * split to the cent; a month with no charges at all puts it in Apps and
 * software. The parts always add back to the line's amount.
 */
export function planRetiredMove(
  lines: readonly RetiredMovePlanLine[],
  weights: readonly RetiredMoveWeight[],
  destinationOf: (payeeKey: string) => string
): { lines: RetiredMoveLineResult[]; months: RetiredMoveMonth[] } {
  const weigh = (list: Array<{ payeeKey: string; amountMinor: number; categoryName?: string }>) => {
    const map = new Map<string, number>();
    for (const item of list) {
      if (item.amountMinor > 0) addTo(map, item.categoryName ?? destinationOf(item.payeeKey), item.amountMinor);
    }
    return map;
  };
  const results: RetiredMoveLineResult[] = lines.map((line) => {
    const byLinks = [...weigh(line.linked).entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
    if (byLinks.length) {
      return { id: line.id, month: line.month, parts: [{ categoryName: byLinks[0][0], plannedMinor: line.plannedMinor }] };
    }
    const monthWeights = weights.filter((weight) => weight.month === line.month);
    const own = weigh(monthWeights.filter((weight) => line.personId && weight.personId === line.personId));
    const chosen = [own, weigh(monthWeights)].find((map) => map.size > 0);
    const parts = chosen ? splitByWeights(line.plannedMinor, chosen) : [];
    return { id: line.id, month: line.month, parts: parts.length ? parts : [{ categoryName: APPS_AND_SOFTWARE, plannedMinor: line.plannedMinor }] };
  });

  const byMonth = new Map<string, { before: Map<string, number>; after: Map<string, number> }>();
  lines.forEach((line, index) => {
    const month = byMonth.get(line.month) ?? { before: new Map(), after: new Map() };
    addTo(month.before, line.categoryName, line.plannedMinor);
    for (const part of results[index].parts) addTo(month.after, part.categoryName, part.plannedMinor);
    byMonth.set(line.month, month);
  });
  const list = (map: Map<string, number>) => [...map.entries()]
    .map(([categoryName, plannedMinor]) => ({ categoryName, plannedMinor }))
    .sort((left, right) => right.plannedMinor - left.plannedMinor || left.categoryName.localeCompare(right.categoryName));
  const months = [...byMonth.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([month, { before, after }]) => ({ month, before: list(before), after: list(after) }));
  return { lines: results, months };
}

// A short fingerprint of what the proposal was built from (each entry in the
// old categories and its category, each plan line and its amount), so a
// confirm made on a stale proposal is refused before anything is written.
export function moveFingerprint(entries: ReadonlyArray<{ id: string; categoryId: string }>, lines: ReadonlyArray<{ id: string; plannedMinor: number; categoryName: string }>) {
  const text = [
    ...entries.map((entry) => `e:${entry.id}:${entry.categoryId}`).sort(),
    ...lines.map((line) => `p:${line.id}:${line.plannedMinor}:${line.categoryName}`).sort()
  ].join("|");
  // FNV-1a, 32 bit, plus the counts: enough to tell two states apart here.
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${entries.length}.${lines.length}.${hash.toString(36)}`;
}

// A card's reward rules name categories as a whole (a bonus's categories,
// the ones it leaves out, the ones that earn nothing), so they cannot follow
// each charge. Each old name becomes Apps and software (once in a list), and
// Settings says so in plain words. Returns null when the rules name neither.
export function moveRewardRuleNames(rules: unknown): unknown | null {
  if (!rules || typeof rules !== "object") return null;
  let changed = false;
  const fix = (list: unknown) => {
    if (!Array.isArray(list)) return list;
    if (!list.some((name) => isRetiredSubscriptionCategory(String(name)))) return list;
    changed = true;
    const next = list.map((name) => (isRetiredSubscriptionCategory(String(name)) ? APPS_AND_SOFTWARE : name));
    return next.filter((name, index) => next.findIndex((other) => String(other).toLowerCase() === String(name).toLowerCase()) === index);
  };
  const source = rules as { bonuses?: unknown; excludedCategories?: unknown };
  const next = {
    ...source,
    ...(Array.isArray(source.bonuses) ? { bonuses: source.bonuses.map((bonus) => (bonus && typeof bonus === "object"
      ? { ...bonus, categories: fix((bonus as { categories?: unknown }).categories), exceptCategories: fix((bonus as { exceptCategories?: unknown }).exceptCategories) }
      : bonus)) } : {}),
    ...("excludedCategories" in source ? { excludedCategories: fix(source.excludedCategories) } : {})
  };
  return changed ? next : null;
}
