// Every string for Ask's thread lists (owner redesign, 2026-12-18): the list
// of conversations by day and the Archived list. Plain words; listed for the
// owner's eyes with the new look.

const PAGE_NAMES = {
  summary: "Summary",
  month: "Month",
  entries: "Entries",
  splits: "Splits",
  imports: "Imports",
  settings: "Settings",
  ask: "Ask",
  plan: "Plan",
  check: "Check my books",
  faq: "FAQ",
  trips: "Entries"
};

export const askThreadsCopy = {
  listLabel: "Your conversations",
  archivedLabel: "Archived conversations",
  buckets: { today: "Today", thisWeek: "This week", earlier: "Earlier" },
  empty: "No conversations yet.",
  archivedEmpty: "Nothing archived. A conversation you have not opened for 7 days is put here, never deleted.",
  archive: "Archive",
  unarchive: "Unarchive",
  // "On Entries · 4 messages"
  meta: (route, count) => `On ${PAGE_NAMES[route] ?? "Ask"} · ${count === 1 ? "1 message" : `${count} messages`}`
};
