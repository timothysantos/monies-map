// Names the owner retired because a non-technical reader stops on them
// (AGENTS.md, "Every visible name must be understandable to a non-technical
// person"; docs/audits/plain-names/README.md). They stay out of every
// visible string: Money insights copy (findAppJargon), Plan Studio copy, the
// in-app guides and the app's own source strings
// (tests/retired-names.test.mjs). Storage terms such as budget_buckets and
// planned_items are identifiers, not visible names, and do not match.
export const RETIRED_NAMES: ReadonlyArray<{ pattern: RegExp; retired: string; use: string }> = [
  { pattern: /overplanned/i, retired: "Overplanned", use: "Planned more than you earn" },
  { pattern: /\bto allocate\b/i, retired: "To allocate", use: "Not planned yet" },
  { pattern: /\bmoney jobs?\b/i, retired: "Money jobs", use: "Where your money goes" },
  { pattern: /\bwallets in view\b/i, retired: "Wallets in view", use: "Accounts" },
  { pattern: /\bintent (?:vs\.?|versus) outcome\b/i, retired: "Intent vs Outcome", use: "Plan vs actual" },
  { pattern: /\bbudget buckets?\b/i, retired: "Budget bucket", use: "Monthly budget" },
  { pattern: /\bplanned items?\b/i, retired: "Planned items", use: "Bills and dated payments" },
  { pattern: /\bfrom its statement\b/i, retired: "from its statement", use: "as the statement says" },
  // Purchases from another app (2026-11-28): a receipt is the paper or its
  // photo, which never reaches Monies Map; what is sent is a purchase.
  { pattern: /\breceipts from an assistant\b/i, retired: "Receipts from an assistant", use: "Purchases from another app" },
  { pattern: /\bwhere receipts come from\b/i, retired: "Where receipts come from", use: "Apps that may link back" },
  { pattern: /\bfrom a receipt · not checked\b/i, retired: "From a receipt · not checked", use: "From {app} · not checked" },
  // The two subscription categories (2026-12-02): a category says what the
  // money is for, Repeats says how often it comes. A household that still
  // has them sees their names from its own data (never a literal in the
  // source), and only retired-subscription-categories.ts names them, to
  // find them for the move.
  { pattern: /\bsubscriptions (?:mo|yr)\b/i, retired: "Subscriptions MO", use: "Apps and software" }
];

// Source files allowed to name a retired name, and which: the one module
// that finds the old subscription categories to move them.
export const RETIRED_NAME_SOURCES: Readonly<Record<string, string>> = Object.freeze({
  "retired-subscription-categories.ts": "Subscriptions MO"
});

// Returns the retired names a line uses, each with its replacement.
export function findRetiredNames(text: string): string[] {
  return RETIRED_NAMES.filter(({ pattern }) => pattern.test(text)).map(({ retired, use }) => `uses retired name "${retired}" (say "${use}")`);
}
