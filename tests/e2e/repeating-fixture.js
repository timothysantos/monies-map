import { postJson } from "./helpers";

// Subscriptions and bills that the repeating charge engine lists (owner
// decision, 2026-12-02: Money insights' "Subscriptions and bills" is the
// card's own figure, so a single charge no longer counts): Netflix $15.98
// every month January to May 2026, and StarHub TV $64.20 every 3 months
// (November, February, May). May ($80.18) differs from April ($15.98), so
// May's Summary leads with it. Near-real statement lines.
export async function addRepeatingSubscriptions(page, ownerName = "Tim") {
  const add = (date, description, amountMinor, categoryName) => postJson(page, "/api/entries/create", {
    date, description, accountName: "UOB One", categoryName, amountMinor, entryType: "expense", ownershipType: "direct", ownerName
  });
  for (const month of ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]) {
    await add(`${month}-15`, "NETFLIX.COM 866-579-7172", 1_598, "Entertainment");
  }
  for (const month of ["2025-11", "2026-02", "2026-05"]) {
    await add(`${month}-02`, "STARHUB TV QUARTERLY 8812345", 6_420, "Bills");
  }
}

// May 2026 at those figures, as Money insights words it.
export const MAY_SUBSCRIPTIONS_WORDS = /\$80\.18|\$962|\$2\.64/;
