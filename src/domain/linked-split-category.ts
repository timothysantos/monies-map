// An entry's new category carries over to its linked split expense while the
// split still has the entry's previous category (owner decision, 2 Dec 2026;
// DOMAIN.md, the split-owned paragraph under "Split Expense"): the same
// follow rule as the event date, description and payer. A split whose
// category was set separately (in Splits, or by Entries' explicit "Save only
// this") keeps it, and an archived (deleted) split is left alone.

import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";

// SQL that is 1 when the entry (table alias `entry`) has an active linked
// split with the same category, i.e. a category change would carry over.
// Ask's change cards read it to list the split among what changes.
export function linkedSplitFollowsCategorySql(entry: string) {
  return `EXISTS (
    SELECT 1 FROM split_expenses AS follow_split
    WHERE follow_split.household_id = ${entry}.household_id
      AND follow_split.linked_transaction_id = ${entry}.id
      AND follow_split.deleted_at IS NULL
      AND follow_split.category_id IS ${entry}.category_id
  )`;
}

// D1 binds at most 100 values per statement.
const ENTRY_ID_CHUNK = 90;

export type LinkedSplitCategoryMove = { entryId: string; categoryId: string };

// Statements for the entry command's own batch, placed BEFORE the statements
// that write the entries' new categories: each compares the split with the
// entry's category as it still is in the database (its previous one), so
// nothing is read beforehand and a split changed meanwhile is never
// overwritten. Moves to the same category share a statement.
export function buildLinkedSplitCategoryFollowStatements(db: D1Database, moves: LinkedSplitCategoryMove[]) {
  const byCategory = new Map<string, string[]>();
  for (const move of moves) {
    if (!move.entryId || !move.categoryId) continue;
    byCategory.set(move.categoryId, [...(byCategory.get(move.categoryId) ?? []), move.entryId]);
  }
  const statements: D1PreparedStatement[] = [];
  for (const [categoryId, entryIds] of byCategory) {
    for (let index = 0; index < entryIds.length; index += ENTRY_ID_CHUNK) {
      const chunk = entryIds.slice(index, index + ENTRY_ID_CHUNK);
      statements.push(db
        .prepare(`
          UPDATE split_expenses SET category_id = ?
          WHERE household_id = ?
            AND deleted_at IS NULL
            AND linked_transaction_id IN (${chunk.map(() => "?").join(", ")})
            AND category_id IS (
              SELECT transactions.category_id FROM transactions
              WHERE transactions.household_id = split_expenses.household_id
                AND transactions.id = split_expenses.linked_transaction_id
            )
            AND category_id IS NOT ?
        `)
        .bind(categoryId, DEFAULT_HOUSEHOLD_ID, ...chunk, categoryId));
    }
  }
  return statements;
}
