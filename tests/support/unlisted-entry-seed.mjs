// "Not in any bank file": an Apple Pay tap saved on one card whose saved
// statement does not list it, and the bank's own row of the same purchase on
// another card. New accounts, so the demo household's own statements are
// untouched. Everything is invented.
import { categoryId, daysAgo, insertAccount, insertEntry, insertImport, insertSplitExpense, seedStatementMonths } from "./ledger-checkup-seed.mjs";

// The month two months back: its statement is in and its days have posted.
export function coveredMonth() {
  return daysAgo(70).slice(0, 7);
}

export async function seedUnlistedTap(db, { amountMinor = 6_017, note = "Lunch with Joyce", withSplit = true } = {}) {
  const month = coveredMonth();
  const tapCard = await insertAccount(db, { name: "Test Lady's Card", kind: "credit_card" });
  const bankCard = await insertAccount(db, { name: "Test One Card", kind: "credit_card" });
  const [year, number] = month.split("-").map(Number);
  const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
  await seedStatementMonths(db, tapCard, [month, next]);
  const food = await categoryId(db, "Food & Drinks");
  const tapId = await insertEntry(db, {
    account: tapCard, date: `${month}-10`, amountMinor, description: "Sabai Sabai", externalReference: `shortcut:tap-${amountMinor}`, categoryId: food, owner: "person-tim"
  });
  await db.prepare("UPDATE transactions SET note = ? WHERE id = ?").bind(note, tapId).run();
  const importId = await insertImport(db, { type: "pdf", label: "One Card statement" });
  const bankId = await insertEntry(db, { account: bankCard, date: `${month}-11`, amountMinor, description: "SABAI SABAI", importId, certified: true });
  const splitId = withSplit ? await insertSplitExpense(db, { date: `${month}-10`, amountMinor, description: "Sabai Sabai", linkedTransactionId: tapId }) : null;
  return { month, tapCard, bankCard, tapId, bankId, splitId, food };
}
