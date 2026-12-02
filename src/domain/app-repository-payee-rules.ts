// Storage and commands for payee rules (DOMAIN.md "Payee Rule"; on screen
// "Who you pay"; payee-rules.ts holds the rules). The table is additive
// (schema.sql "payee_rules"): every read tolerates it missing (the feature is
// then off: nothing is remembered, nothing is filed "as before"), and the
// save from Check my books still changes the payments it was shown.
//
// Commands are all-or-nothing (docs/code-spec.md "Persistence Atomicity
// Contract"): read and check first, then the entry changes, the rule, the
// audit event and the month refresh markers commit in one db.batch(); the
// month totals refresh after it.
//
// "Say what this is" acts on one Check my books card: the transfers out of
// one account with no other side, of one amount (unmatched-transfers.ts
// groups them). The series is worked out again on the ledger as it is now,
// and the save is refused when it no longer holds exactly the payments the
// person was shown. A statement-certified entry keeps its bank facts: only
// its type and category change (a transfer out and an expense have the same
// signed amount).

import { buildAuditEventStatement } from "./app-repository-audit";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildMonthlySnapshotRefreshMarkers, refreshMonthlySnapshotsAfterWrite } from "./app-repository-snapshots";
import { loadCategoryMatchRules } from "./app-repository-category-match-rules";
import { guessCategory } from "./category-guess";
import { loadTransferPairFacts } from "./ledger-checkup/loader";
import { detectUnmatchedTransfers } from "./ledger-checkup/unmatched-transfers";
import {
  NOT_SPENDING_CATEGORIES,
  isPayeeAnswer,
  payeeDisplayName,
  payeeMatchKey,
  payeeNameQuality,
  payeeOutcome,
  type PayeeAnswer,
  type PayeeNameQuality,
  type PayeeRule
} from "./payee-rules";
import { todayInAppTimeZone } from "../lib/app-calendar";

// Rules kept at most: a household pays a few dozen places.
const MAX_RULES = 500;
// D1 binds at most 100 values a statement.
const IDS_PER_STATEMENT = 90;

export class PayeeRuleError extends Error {
  constructor(message: string, readonly reason: "invalid" | "changed" | "missing" = "invalid") {
    super(message);
    this.name = "PayeeRuleError";
  }
}

export interface PayeeRuleRecord extends PayeeRule {
  accountName: string;
}

interface RuleRow {
  id: string;
  account_id: string;
  match_key: string;
  display_name: string;
  bank_words: string;
  answer: string;
  category_name: string | null;
  account_name: string | null;
}

// The household's rules, newest change first. `available: false` when the
// table does not exist yet (or cannot be read): callers treat that as the
// feature being off.
export async function loadPayeeRules(db: D1Database): Promise<{ available: boolean; rules: PayeeRuleRecord[] }> {
  try {
    const result = await db
      .prepare(`
        SELECT payee_rules.id, payee_rules.account_id, payee_rules.match_key, payee_rules.display_name, payee_rules.bank_words,
          payee_rules.answer, categories.name AS category_name, accounts.account_name
        FROM payee_rules
        LEFT JOIN categories ON categories.id = payee_rules.category_id
        LEFT JOIN accounts ON accounts.id = payee_rules.account_id
        WHERE payee_rules.household_id = ?
        ORDER BY payee_rules.updated_at DESC, payee_rules.id
        LIMIT ${MAX_RULES}
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<RuleRow>();
    const rules = result.results.flatMap((row): PayeeRuleRecord[] => (isPayeeAnswer(row.answer) ? [{
      id: row.id,
      accountId: row.account_id,
      matchKey: row.match_key,
      name: row.display_name,
      bankWords: row.bank_words,
      answer: row.answer,
      categoryName: row.answer === "spending" ? row.category_name : null,
      accountName: row.account_name ?? ""
    }] : []));
    return { available: true, rules };
  } catch {
    return { available: false, rules: [] };
  }
}

// The "own account" rules only, for the checks that skip those payments.
export async function loadRememberedOwnMoves(db: D1Database): Promise<Array<{ accountId: string; matchKey: string }>> {
  const { rules } = await loadPayeeRules(db);
  return rules.filter((rule) => rule.answer === "own_account").map((rule) => ({ accountId: rule.accountId, matchKey: rule.matchKey }));
}

export interface PayeeSeries {
  entryIds: string[];
  accountId: string;
  accountName: string;
  ownerPersonId: string | null;
  ownerName: string | null;
  latestDate: string;
  bankWords: string;
  name: string;
  quality: PayeeNameQuality;
  // The category the Spending answer starts on: the remembered one, else
  // the household's rule for these words; null when neither says.
  suggestedCategoryName: string | null;
  rule: PayeeRuleRecord | null;
}

// The Check my books card an entry is the latest of (or any of): the
// transfers out of its account with no other side, of its amount. Null when
// the entry is on no such card (any more).
export async function loadPayeeSeries(db: D1Database, entryId: string, today = todayInAppTimeZone()): Promise<PayeeSeries | null> {
  const [{ facts, context }, ownMoves] = await Promise.all([loadTransferPairFacts(db, today), loadRememberedOwnMoves(db)]);
  const finding = detectUnmatchedTransfers({ ...facts, rememberedOwnMoves: ownMoves }, context)
    .find((item) => item.tier === "note" && item.evidenceFacts.includes(entryId));
  if (!finding) return null;
  // The evidence facts are the tier, then the card's transfers, newest first.
  const entryIds = finding.evidenceFacts.slice(1).map(String);
  const transfers = entryIds.map((id) => facts.transfers.find((transfer) => transfer.id === id)).filter((transfer) => transfer !== undefined);
  const latest = transfers[0];
  if (!latest || latest.direction !== "out" || transfers.length !== entryIds.length) return null;
  const { rules } = await loadPayeeRules(db);
  const matchKey = payeeMatchKey(latest.description);
  const rule = rules.find((item) => item.accountId === latest.accountId && item.matchKey === matchKey) ?? null;
  const [owner, categories, categoryRules] = await Promise.all([
    latest.ownerPersonId
      ? db.prepare("SELECT display_name FROM people WHERE household_id = ? AND id = ?").bind(DEFAULT_HOUSEHOLD_ID, latest.ownerPersonId).first<{ display_name: string }>()
      : Promise.resolve(null),
    db.prepare("SELECT name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ name: string }>(),
    rule?.categoryName ? Promise.resolve([]) : loadCategoryMatchRules(db).catch(() => [])
  ]);
  const categoryNames = categories.results.map((row) => row.name).filter((name) => !NOT_SPENDING_CATEGORIES.has(name));
  const guess = rule?.categoryName
    ? rule.categoryName
    : guessCategory({ description: latest.description, categoryNames, rules: categoryRules, habit: null, history: [], today })?.categoryName ?? null;
  return {
    entryIds,
    accountId: latest.accountId,
    accountName: context.accounts.get(latest.accountId)?.name ?? "",
    ownerPersonId: latest.ownerPersonId ?? context.accounts.get(latest.accountId)?.ownerPersonId ?? null,
    ownerName: owner?.display_name ?? null,
    latestDate: latest.date,
    bankWords: latest.description,
    name: rule?.name ?? payeeDisplayName(latest.description),
    quality: payeeNameQuality(latest.description),
    suggestedCategoryName: guess,
    rule
  };
}

async function categoryIdFor(db: D1Database, answer: PayeeAnswer, spendingCategoryName: string | null) {
  const { categoryName } = payeeOutcome(answer, spendingCategoryName);
  if (answer === "spending" && (!categoryName || NOT_SPENDING_CATEGORIES.has(categoryName))) {
    throw new PayeeRuleError("Choose a spending category.");
  }
  const row = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, categoryName)
    .first<{ id: string }>();
  if (!row) {
    throw new PayeeRuleError(`There is no ${categoryName} category.`, "missing");
  }
  return { categoryId: row.id, categoryName };
}

// Plain words for the audit line: what was said, never an amount or an id.
function describeAnswer(answer: PayeeAnswer, categoryName: string) {
  if (answer === "spending") return `spending on ${categoryName}`;
  if (answer === "investing") return "investing";
  return "a move to another card or account of yours";
}

function ruleStatement(db: D1Database, input: { accountId: string; matchKey: string; name: string; bankWords: string; answer: PayeeAnswer; categoryId: string | null }) {
  return db
    .prepare(`
      INSERT INTO payee_rules (id, household_id, account_id, match_key, display_name, bank_words, answer, category_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (household_id, account_id, match_key) DO UPDATE SET
        display_name = excluded.display_name,
        bank_words = excluded.bank_words,
        answer = excluded.answer,
        category_id = excluded.category_id,
        updated_at = CURRENT_TIMESTAMP
    `)
    .bind(`payee-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, input.accountId, input.matchKey, input.name, input.bankWords, input.answer, input.categoryId);
}

export interface SavePayeeAnswerInput {
  // The card's entry the sheet was opened from, and every payment it showed.
  entryId: string;
  entryIds: string[];
  answer: unknown;
  categoryName?: unknown;
  remember?: unknown;
}

export async function savePayeeAnswer(db: D1Database, input: SavePayeeAnswerInput, today = todayInAppTimeZone()) {
  if (!isPayeeAnswer(input.answer)) {
    throw new PayeeRuleError("Choose what these payments are.");
  }
  const answer = input.answer;
  const series = await loadPayeeSeries(db, String(input.entryId ?? ""), today);
  const asked = new Set((input.entryIds ?? []).map(String));
  if (!series || asked.size !== series.entryIds.length || series.entryIds.some((id) => !asked.has(id))) {
    throw new PayeeRuleError("These payments changed since you looked. Check again.", "changed");
  }
  const spendingName = typeof input.categoryName === "string" ? input.categoryName.trim() : null;
  const { categoryId, categoryName } = await categoryIdFor(db, answer, spendingName);
  // A name the bank hides part of is never remembered, whatever was sent.
  const { available } = await loadPayeeRules(db);
  const remember = input.remember === true && series.quality !== "masked" && available;
  const matchKey = payeeMatchKey(series.bankWords);

  const dates = await db
    .prepare(`SELECT transaction_date FROM transactions WHERE household_id = ? AND id IN (SELECT value FROM json_each(?))`)
    .bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(series.entryIds))
    .all<{ transaction_date: string }>();
  const months = new Set(dates.results.map((row) => row.transaction_date.slice(0, 7)));

  const { entryType } = payeeOutcome(answer, categoryName);
  const statements: D1PreparedStatement[] = [];
  for (let index = 0; index < series.entryIds.length; index += IDS_PER_STATEMENT) {
    const chunk = series.entryIds.slice(index, index + IDS_PER_STATEMENT);
    // Only the type and category: the bank's date, amount and words stay. A
    // move of the household's own money stays a transfer out and leaves the
    // list of transfers waiting for their other side.
    statements.push(db
      .prepare(`
        UPDATE transactions
        SET entry_type = ?,
            transfer_direction = CASE WHEN ? = 'transfer' THEN transfer_direction ELSE NULL END,
            category_id = ?,
            transfer_review_dismissed_at = CASE WHEN ? = 'transfer' THEN CURRENT_TIMESTAMP ELSE transfer_review_dismissed_at END,
            updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ? AND entry_type = 'transfer' AND transfer_group_id IS NULL
          AND id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(entryType, entryType, categoryId, entryType, DEFAULT_HOUSEHOLD_ID, ...chunk));
  }
  if (remember) {
    statements.push(ruleStatement(db, {
      accountId: series.accountId,
      matchKey,
      name: series.name,
      bankWords: series.bankWords,
      answer,
      categoryId: answer === "spending" ? categoryId : null
    }));
  }
  const count = series.entryIds.length;
  statements.push(buildAuditEventStatement(db, {
    entityType: "payee_rule",
    entityId: `${series.accountId}:${matchKey}`,
    action: "payee_answer_saved",
    detail: `Filed ${count} ${count === 1 ? "payment" : "payments"} to ${series.name} as ${describeAnswer(answer, categoryName)}.${remember ? " Later payments are filed the same way." : ""}`
  }));
  statements.push(...buildMonthlySnapshotRefreshMarkers(db, months));
  await db.batch(statements);
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { changedCount: count, remembered: remember, months: [...months].sort() };
}

async function readRule(db: D1Database, id: string) {
  const { rules } = await loadPayeeRules(db);
  const rule = rules.find((item) => item.id === id);
  if (!rule) {
    throw new PayeeRuleError("This is no longer remembered.", "missing");
  }
  return rule;
}

// Settings, Who you pay: tap a row, choose again. Entries are not changed.
export async function updatePayeeRule(db: D1Database, input: { id: unknown; answer: unknown; categoryName?: unknown }) {
  if (!isPayeeAnswer(input.answer)) {
    throw new PayeeRuleError("Choose what these payments are.");
  }
  const answer = input.answer;
  const rule = await readRule(db, String(input.id ?? ""));
  const { categoryId, categoryName } = await categoryIdFor(db, answer, typeof input.categoryName === "string" ? input.categoryName.trim() : null);
  await db.batch([
    db.prepare(`
      UPDATE payee_rules SET answer = ?, category_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ? AND id = ?
    `).bind(answer, answer === "spending" ? categoryId : null, DEFAULT_HOUSEHOLD_ID, rule.id),
    buildAuditEventStatement(db, {
      entityType: "payee_rule",
      entityId: rule.id,
      action: "payee_rule_changed",
      detail: `Later payments to ${rule.name} are now filed as ${describeAnswer(answer, categoryName)}.`
    })
  ]);
  return { id: rule.id };
}

// Settings, Who you pay: ×, Forget this. Entries are not changed.
export async function forgetPayeeRule(db: D1Database, id: unknown) {
  const rule = await readRule(db, String(id ?? ""));
  await db.batch([
    db.prepare("DELETE FROM payee_rules WHERE household_id = ? AND id = ?").bind(DEFAULT_HOUSEHOLD_ID, rule.id),
    buildAuditEventStatement(db, {
      entityType: "payee_rule",
      entityId: rule.id,
      action: "payee_rule_forgotten",
      detail: `Forgot what later payments to ${rule.name} are. Entries were not changed.`
    })
  ]);
  return { id: rule.id };
}
