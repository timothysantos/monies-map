// Words for moving the two old subscription categories (Settings >
// Categories; retired-categories-panel.jsx). Lazy with the panel. The old
// categories' names are never written here: they come from the household's
// own data, so a household that renamed one sees its own name.

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const both = (names) => names.join(" and ");

export const retiredCategoriesCopy = {
  title: (names) => `Move entries out of ${both(names)}`,
  detail: (names) => `${both(names)} ${names.length === 1 ? "says" : "say"} how often a charge comes. Repeats shows that now, so each charge can go to the category it is for. Check where each one goes, then move them. Nothing changes until you do.`,
  entries: (count) => plural(count, "entry", "entries"),
  payeeLabel: (name, count) => `${name} · ${plural(count, "entry", "entries")}`,
  planLabel: (count) => `Your plan in ${plural(count, "month")}`,
  planOpenLabel: "Hide your plan",
  planNote: "Planned amounts move with the charges. Each month's total stays the same.",
  // A card's reward rules name a category as a whole, so they cannot follow
  // each charge.
  rewardCard: (card, names) => `The reward settings for ${card} use ${both(names)}. After the move they use Apps and software instead. You can change that in Cards and rewards.`,
  before: "Now",
  after: "After",
  partsLine: (parts) => parts.map((part) => `${part.categoryName} ${part.amount}`).join(" · "),
  move: (count) => `Move ${plural(count, "entry", "entries")}`,
  confirmTitle: (count) => `Move ${plural(count, "entry", "entries")}?`,
  confirmLead: (entries, lines) => `${plural(entries, "entry", "entries")}${lines ? `, ${plural(lines, "plan line")}` : ""}`,
  confirmWhat: (names) => `Each entry goes to the category shown, its matching rules and plan lines go with it, and ${both(names)} ${names.length === 1 ? "is" : "are"} then removed. Month totals stay the same.`,
  confirmUndo: "This can't be undone in one tap. You can still change any entry's category by hand.",
  confirmButton: "Move them",
  moving: "Moving…",
  done: (count, names) => `Moved ${plural(count, "entry", "entries")}. ${both(names)} ${names.length === 1 ? "is" : "are"} gone.`,
  loadFailed: "This list could not load. Close Categories and open it again.",
  moveFailed: "Nothing was moved. Try again."
};
