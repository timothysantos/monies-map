// A household as production is before the move (owner decision, 2026-12-02):
// both old subscription categories, with charges filed under them, plan
// lines (one matched to its charge, budgets that are not, a month with a
// line and no charges), a matching rule and an Ask habit. New installs no
// longer have these categories, so tests and screenshots add them here.
// Near-real statement lines, sanitized. `post(path, body)` sends one request
// to the Worker and returns its JSON (the unit api or the browser's request).

export const RETIRED_SEED = Object.freeze({
  monthly: "Subscriptions MO",
  yearly: "Subscriptions YR",
  months: ["2026-02", "2026-03", "2026-04"],
  emptyPlanMonth: "2026-05"
});

const charge = (date, description, amountMinor, categoryName, ownerName = "Tim", accountName = "UOB One") => ({
  date, description, amountMinor, categoryName, ownerName, accountName, entryType: "expense", ownershipType: "direct"
});

export async function seedRetiredCategories(post, get) {
  const { monthly, yearly, months, emptyPlanMonth } = RETIRED_SEED;
  const categoryIds = {};
  for (const [name, slug, colorHex] of [[monthly, "subscriptions-mo", "#E96A7A"], [yearly, "subscriptions-yr", "#F08FA0"]]) {
    const created = await post("/api/categories/create", { name, slug, iconKey: "washing-machine", colorHex });
    categoryIds[name] = created.categoryId;
  }

  const entries = {};
  const add = async (key, input) => {
    const created = await post("/api/entries/create", input);
    entries[key] = [...(entries[key] ?? []), created.entryId];
  };
  for (const month of months) {
    await add("netflix", charge(`${month}-09`, "NETFLIX.COM LOS GATOS NL", 1_898, monthly));
    await add("apple", charge(`${month}-03`, "APPLE.COM/BILL ITUNES.COM SG", 448, monthly));
    await add("spotify", charge(`${month}-07`, "SPOTIFY SINGAPORE", 1_198, monthly, "Joyce", "UOB Lady's"));
    await add("anywheel", charge(`${month}-15`, "ANYWHEEL SG", 799, monthly));
  }
  await add("prime", charge(`${months[2]}-19`, "Amazon Prime*2K4LH81Q3 Amzn.com/billWA", 4_900, yearly, "Joyce", "UOB Lady's"));
  await add("googleOne", charge(`${months[1]}-28`, "GOOGLE *Google One g.co/helppay#", 1_390, yearly));
  await add("notion", charge(`${months[1]}-11`, "NOTION LABS INC", 1_400, monthly));

  const lines = {};
  const line = async (key, input) => {
    const rowId = `retired-${key}`;
    await post("/api/month-plan/save", {
      rowId, note: "", ownershipType: "direct", accountName: "UOB One", ...input
    });
    lines[key] = rowId;
  };
  // March: Netflix's own line, matched to its charge.
  await line("netflix", { month: months[1], sectionKey: "planned_items", categoryName: monthly, label: "Netflix", planDate: `${months[1]}-09`, plannedMinor: 1_898, ownerName: "Tim" });
  await post("/api/month-plan/links", { rowId: lines.netflix, month: months[1], transactionIds: [entries.netflix[1]] });
  // A monthly budget for the rest, each month, Tim's.
  for (const month of [...months, emptyPlanMonth]) {
    await line(`budget-${month}`, { month, sectionKey: "budget_buckets", categoryName: monthly, label: "Apps and streaming", plannedMinor: 4_000, ownerName: "Tim" });
  }
  // Joyce's yearly line in April.
  await line("yearly", { month: months[2], sectionKey: "budget_buckets", categoryName: yearly, label: "Yearly renewals", plannedMinor: 6_000, ownerName: "Joyce", accountName: "UOB Lady's" });

  const rule = await post("/api/category-match-rules/save", { pattern: "SPOTIFY SINGAPORE", categoryId: categoryIds[monthly], priority: 20 });

  // UOB Lady's chosen bonus category was the monthly one, beside dining,
  // and the yearly one earned nothing.
  let rewardAccountId = null;
  if (get) {
    const { cards } = await get("/api/card-rewards/rules");
    const card = cards.find((item) => item.name === "UOB Lady's");
    const rules = card.rules;
    await post("/api/card-rewards/rules", {
      action: "save",
      accountId: card.accountId,
      rules: {
        ...rules,
        bonuses: rules.bonuses.map((bonus, index) => (index === 0 ? { ...bonus, categories: [monthly, ...bonus.categories] } : bonus)),
        excludedCategories: [yearly, ...rules.excludedCategories]
      }
    });
    rewardAccountId = card.accountId;
  }
  return { categoryIds, entries, lines, ruleId: rule.ruleId, rewardAccountId };
}
