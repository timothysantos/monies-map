// Moving the two old subscription categories (DOMAIN.md "Repeating Charge",
// "Moving the old subscription categories"; retired-subscription-categories.ts
// holds the rules). Settings shows the proposal (loadRetiredCategoryMove) and
// nothing moves until the person confirms. The confirm (moveRetiredCategories)
// re-reads everything, refuses a proposal that is out of date, then writes in
// ONE batch: each entry's category, linked and unlinked Splits records, plan
// lines (split by the proposal's arithmetic), matching rules, Ask habits,
// the other places a category is named, removes the two categories, and adds
// an audit event and month refresh markers. Month totals do not change: only
// which category the money is in.
//
// A statement-certified or imported entry keeps its bank facts: the category
// is not one, so it moves like any other.

import { payeeKey, payeeName } from "./account-routines";
import { buildAuditEventStatement } from "./app-repository-audit";
import { matchCategoryRule } from "./app-repository-category-match-rules";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildMonthlySnapshotRefreshMarkers, refreshMonthlySnapshotsAfterWrite } from "./app-repository-snapshots";
import { habitMerchantKey } from "./ask-habits";
import {
  APPS_AND_SOFTWARE,
  guessHome,
  isRetiredSubscriptionCategory,
  moveFingerprint,
  moveRewardRuleNames,
  planRetiredMove,
  type RetiredMoveMonth,
  type RetiredMovePlanLine,
  type RetiredMoveWeight
} from "./retired-subscription-categories";
import type { CategoryMatchRuleDto } from "../types/dto";

// The new category's look: the old monthly one's colour and the receipt icon.
const APPS_AND_SOFTWARE_CATEGORY = { id: "cat-apps-software", slug: "apps-and-software", iconKey: "receipt", colorHex: "#E96A7A", sortOrder: 11 };

export interface RetiredMovePayeeDto {
  key: string;
  name: string;
  entryCount: number;
  // The old categories its entries are in, as the household names them.
  fromCategories: string[];
  suggested: string;
}

export interface RetiredCategoryMoveDto {
  oldCategories: string[];
  token: string;
  entryCount: number;
  payees: RetiredMovePayeeDto[];
  // Spending by month, person and payee, only for months with a plan line.
  weights: RetiredMoveWeight[];
  planLines: RetiredMovePlanLine[];
  ruleCount: number;
  habitCount: number;
  // Cards whose reward rules name an old category: they will name Apps and
  // software instead (a reward rule covers a category as a whole).
  rewardCards: Array<{ card: string; names: string[] }>;
}

export class RetiredMoveRefusedError extends Error {
  stale: boolean;
  constructor(message: string, stale = false) {
    super(message);
    this.stale = stale;
  }
}

export const RETIRED_MOVE_STALE_MESSAGE = "Some of these entries changed since this list was shown. Look at the new list and confirm again.";

const isMissingTable = (error: unknown) => /no such table/i.test(String((error as Error)?.message ?? error));
const inJson = "(SELECT value FROM json_each(?))";

type EntryRow = { id: string; description: string; transaction_date: string; post_date: string | null; amount_minor: number; entry_type: string; owner_person_id: string | null; category_id: string };
type PlanRow = { id: string; year: number; month: number; person_id: string | null; label: string; planned_amount_minor: number; category_id: string };
type LinkRow = { row_id: string; description: string; amount_minor: number; entry_type: string; category_id: string | null; category_name: string | null };
type HabitRow = { key: string; value_json: string };
type RewardRow = { account_id: string; account_name: string | null; rules_json: string };

// Cards whose reward rules name an old category, with the rules rewritten
// (moveRewardRuleNames). A missing table means none.
async function readRewardRules(db: D1Database) {
  try {
    const result = await db.prepare(`
      SELECT card_reward_rules.account_id, accounts.account_name, card_reward_rules.rules_json
      FROM card_reward_rules LEFT JOIN accounts ON accounts.id = card_reward_rules.account_id
      WHERE card_reward_rules.household_id = ?
      ORDER BY accounts.account_name
    `).bind(DEFAULT_HOUSEHOLD_ID).all<RewardRow>();
    return result.results.flatMap((row) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.rules_json);
      } catch {
        return [];
      }
      const next = moveRewardRuleNames(parsed);
      // The old names as the rules wrote them, for Settings' sentence.
      const names = [...new Set((row.rules_json.match(/"[^"]*"/g) ?? []).map((text) => text.slice(1, -1)).filter((text) => isRetiredSubscriptionCategory(text)))];
      return next ? [{ accountId: row.account_id, card: row.account_name ?? "", names, oldJson: row.rules_json, rulesJson: JSON.stringify(next) }] : [];
    });
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

async function readHabits(db: D1Database): Promise<HabitRow[]> {
  try {
    const result = await db.prepare("SELECT key, value_json FROM ask_habits WHERE household_id = ? AND kind = 'category'")
      .bind(DEFAULT_HOUSEHOLD_ID).all<HabitRow>();
    return result.results;
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

const habitCategory = (row: HabitRow) => {
  try {
    return String(JSON.parse(row.value_json)?.categoryName ?? "");
  } catch {
    return "";
  }
};

const monthOfRow = (row: PlanRow) => `${row.year}-${String(row.month).padStart(2, "0")}`;
const keyOf = (description: string) => payeeKey(description) || description.trim().toUpperCase();

// Everything the proposal and the confirm read, in one step.
async function readMoveFacts(db: D1Database) {
  const categories = (await db.prepare("SELECT id, name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; name: string }>()).results;
  const old = categories.filter((category) => isRetiredSubscriptionCategory(category.name));
  if (!old.length) {
    return null;
  }
  const oldIds = JSON.stringify(old.map((category) => category.id));
  const h = DEFAULT_HOUSEHOLD_ID;
  const all = <T>(sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).all<T>().then((result) => result.results);
  const [entries, planRows, links, rules, habits, splits, purposes, transferLinks, hints, rewards] = await Promise.all([
    all<EntryRow>(`SELECT id, description, transaction_date, post_date, amount_minor, entry_type, owner_person_id, category_id
      FROM transactions WHERE household_id = ? AND category_id IN ${inJson}`, h, oldIds),
    all<PlanRow>(`SELECT id, year, month, person_id, label, planned_amount_minor, category_id
      FROM monthly_plan_rows WHERE household_id = ? AND category_id IN ${inJson}`, h, oldIds),
    all<LinkRow>(`SELECT links.monthly_plan_row_id AS row_id, transactions.description, transactions.amount_minor, transactions.entry_type,
        transactions.category_id, categories.name AS category_name
      FROM monthly_plan_entry_links AS links
      JOIN monthly_plan_rows AS rows ON rows.id = links.monthly_plan_row_id
      JOIN transactions ON transactions.id = links.transaction_id
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE rows.household_id = ? AND rows.category_id IN ${inJson}`, h, oldIds),
    all<{ id: string; pattern: string; priority: number }>(`SELECT id, pattern, priority FROM category_match_rules WHERE household_id = ? AND category_id IN ${inJson}`, h, oldIds),
    readHabits(db),
    all<{ id: string; description: string; linked_transaction_id: string | null }>(`SELECT id, description, linked_transaction_id
      FROM split_expenses WHERE household_id = ? AND category_id IN ${inJson}`, h, oldIds),
    all<{ id: string; description: string }>(`SELECT id, description FROM transactions WHERE household_id = ? AND transfer_purpose_category_id IN ${inJson}`, h, oldIds),
    all<{ id: string; description: string | null }>(`SELECT import_transfer_links.id, transactions.description
      FROM import_transfer_links LEFT JOIN transactions ON transactions.id = import_transfer_links.transaction_id
      WHERE import_transfer_links.household_id = ? AND import_transfer_links.previous_category_id IN ${inJson}`, h, oldIds),
    all<{ id: string; description_pattern: string }>(`SELECT id, description_pattern FROM monthly_plan_match_hints WHERE household_id = ? AND category_id IN ${inJson}`, h, oldIds),
    readRewardRules(db)
  ]);
  return { categories, old, oldIds, entries, planRows, links, rules, habits: habits.filter((row) => isRetiredSubscriptionCategory(habitCategory(row))), splits, purposes, transferLinks, hints, rewards };
}

type MoveFacts = NonNullable<Awaited<ReturnType<typeof readMoveFacts>>>;

function buildProposal(facts: MoveFacts): RetiredCategoryMoveDto {
  const names = facts.categories.map((category) => category.name).filter((name) => !isRetiredSubscriptionCategory(name));
  const nameById = new Map(facts.categories.map((category) => [category.id, category.name]));
  const payees = new Map<string, { key: string; name: string; entryCount: number; from: Set<string>; spend: number; sample: string }>();
  for (const entry of facts.entries) {
    const key = keyOf(entry.description);
    const payee = payees.get(key) ?? { key, name: payeeName(entry.description) || entry.description, entryCount: 0, from: new Set<string>(), spend: 0, sample: entry.description };
    payee.entryCount += 1;
    payee.from.add(nameById.get(entry.category_id) ?? "");
    if (entry.entry_type === "expense") payee.spend += Math.abs(entry.amount_minor);
    payees.set(key, payee);
  }
  const planLines: RetiredMovePlanLine[] = facts.planRows.map((row) => ({
    id: row.id,
    month: monthOfRow(row),
    personId: row.person_id,
    categoryName: nameById.get(row.category_id) ?? "",
    label: row.label,
    plannedMinor: row.planned_amount_minor,
    linked: facts.links.filter((link) => link.row_id === row.id && link.entry_type === "expense").map((link) => ({
      payeeKey: keyOf(link.description),
      amountMinor: Math.abs(link.amount_minor),
      ...(link.category_name && !isRetiredSubscriptionCategory(link.category_name) ? { categoryName: link.category_name } : {})
    }))
  }));
  const planMonths = new Set(planLines.map((line) => line.month));
  const weightMap = new Map<string, RetiredMoveWeight>();
  for (const entry of facts.entries) {
    const month = entry.transaction_date.slice(0, 7);
    if (entry.entry_type !== "expense" || !planMonths.has(month)) continue;
    const key = keyOf(entry.description);
    const id = `${month}|${entry.owner_person_id ?? ""}|${key}`;
    const weight = weightMap.get(id) ?? { month, personId: entry.owner_person_id, payeeKey: key, amountMinor: 0 };
    weight.amountMinor += Math.abs(entry.amount_minor);
    weightMap.set(id, weight);
  }
  return {
    oldCategories: facts.old.map((category) => category.name).sort(),
    token: moveFingerprint(facts.entries.map((entry) => ({ id: entry.id, categoryId: entry.category_id })), planLines),
    entryCount: facts.entries.length,
    payees: [...payees.values()]
      .sort((left, right) => right.entryCount - left.entryCount || right.spend - left.spend || left.name.localeCompare(right.name))
      .map((payee) => ({ key: payee.key, name: payee.name, entryCount: payee.entryCount, fromCategories: [...payee.from].filter(Boolean).sort(), suggested: guessHome(payee.sample, names) })),
    weights: [...weightMap.values()].sort((left, right) => left.month.localeCompare(right.month) || left.payeeKey.localeCompare(right.payeeKey)),
    planLines,
    ruleCount: facts.rules.length,
    habitCount: facts.habits.length,
    rewardCards: facts.rewards.filter((reward) => reward.card).map((reward) => ({ card: reward.card, names: reward.names }))
  };
}

// Settings' proposal, or null for a household with neither old category.
export async function loadRetiredCategoryMove(db: D1Database): Promise<RetiredCategoryMoveDto | null> {
  const facts = await readMoveFacts(db);
  return facts ? buildProposal(facts) : null;
}

// The batch's first statement: it fails the whole batch (malformed JSON) when
// the entries in the old categories are not exactly the ones read.
function buildUnchangedGuard(db: D1Database, facts: MoveFacts) {
  return db.prepare(`
    SELECT json('{' || 'stale') AS stale
    WHERE (SELECT COUNT(*) FROM transactions WHERE household_id = ? AND category_id IN ${inJson}) <> ?
      OR EXISTS (
        SELECT 1 FROM transactions
        WHERE household_id = ? AND category_id IN ${inJson} AND id NOT IN ${inJson}
      )
  `).bind(DEFAULT_HOUSEHOLD_ID, facts.oldIds, facts.entries.length, DEFAULT_HOUSEHOLD_ID, facts.oldIds, JSON.stringify(facts.entries.map((entry) => entry.id)));
}

function groupIds<T>(items: T[], idOf: (item: T) => string, categoryOf: (item: T) => string) {
  const map = new Map<string, string[]>();
  for (const item of items) {
    const category = categoryOf(item);
    map.set(category, [...(map.get(category) ?? []), idOf(item)]);
  }
  return map;
}

export async function moveRetiredCategories(db: D1Database, input: { token?: string; destinations?: Record<string, unknown> }) {
  const facts = await readMoveFacts(db);
  if (!facts) {
    throw new RetiredMoveRefusedError("These categories are already gone.", true);
  }
  const proposal = buildProposal(facts);
  if (!input.token || input.token !== proposal.token) {
    throw new RetiredMoveRefusedError(RETIRED_MOVE_STALE_MESSAGE, true);
  }

  // Each payee's destination: the person's choice, else the suggestion. A
  // destination must be one of the household's categories (Apps and
  // software is added when it is missing), never an old one.
  const idByName = new Map(facts.categories.filter((category) => !isRetiredSubscriptionCategory(category.name)).map((category) => [category.name, category.id]));
  const statements: D1PreparedStatement[] = [buildUnchangedGuard(db, facts)];
  let appsId = idByName.get(APPS_AND_SOFTWARE);
  const categoryIdFor = (name: string) => {
    if (name === APPS_AND_SOFTWARE && !appsId) {
      appsId = facts.categories.some((category) => category.id === APPS_AND_SOFTWARE_CATEGORY.id) ? `${APPS_AND_SOFTWARE_CATEGORY.id}-${crypto.randomUUID().slice(0, 8)}` : APPS_AND_SOFTWARE_CATEGORY.id;
      statements.push(db.prepare(`
        INSERT INTO categories (id, household_id, name, slug, reporting_group, icon_key, color_hex, sort_order, is_system)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).bind(appsId, DEFAULT_HOUSEHOLD_ID, APPS_AND_SOFTWARE, APPS_AND_SOFTWARE_CATEGORY.slug, APPS_AND_SOFTWARE_CATEGORY.slug, APPS_AND_SOFTWARE_CATEGORY.iconKey, APPS_AND_SOFTWARE_CATEGORY.colorHex, APPS_AND_SOFTWARE_CATEGORY.sortOrder));
      idByName.set(APPS_AND_SOFTWARE, appsId);
    }
    return idByName.get(name) as string;
  };
  const destinations = new Map<string, string>();
  for (const payee of proposal.payees) {
    const chosen = input.destinations?.[payee.key];
    const name = typeof chosen === "string" && chosen ? chosen : payee.suggested;
    if (isRetiredSubscriptionCategory(name) || (name !== APPS_AND_SOFTWARE && !idByName.has(name))) {
      throw new RetiredMoveRefusedError(`Choose a category for ${payee.name}.`);
    }
    destinations.set(payee.key, name);
  }
  const names = [...idByName.keys()];
  // Where anything else named by text goes: its payee's destination when it is
  // one of the proposal's payees, else its own home.
  const destinationOf = (key: string) => destinations.get(key) ?? APPS_AND_SOFTWARE;
  const destinationForText = (text: string | null | undefined) => destinations.get(keyOf(String(text ?? ""))) ?? guessHome(text, names);
  const entryDestination = new Map(facts.entries.map((entry) => [entry.id, destinationOf(keyOf(entry.description))]));

  const h = DEFAULT_HOUSEHOLD_ID;
  const update = (sql: string, groups: Map<string, string[]>) => {
    for (const [name, ids] of groups) {
      statements.push(db.prepare(sql).bind(categoryIdFor(name), h, JSON.stringify(ids)));
    }
  };

  // Entries, by destination.
  update(`UPDATE transactions SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id IN ${inJson}`,
    groupIds(facts.entries, (entry) => entry.id, (entry) => entryDestination.get(entry.id) as string));
  // Splits records: a linked one follows its entry, any other goes by its words.
  update(`UPDATE split_expenses SET category_id = ? WHERE household_id = ? AND id IN ${inJson}`,
    groupIds(facts.splits, (split) => split.id, (split) => (split.linked_transaction_id && entryDestination.get(split.linked_transaction_id)) || destinationForText(split.description)));
  // A transfer's purpose, and what an import's transfer link would put back.
  update(`UPDATE transactions SET transfer_purpose_category_id = ? WHERE household_id = ? AND id IN ${inJson}`,
    groupIds(facts.purposes, (row) => row.id, (row) => destinationForText(row.description)));
  update(`UPDATE import_transfer_links SET previous_category_id = ? WHERE household_id = ? AND id IN ${inJson}`,
    groupIds(facts.transferLinks, (row) => row.id, (row) => destinationForText(row.description)));

  // Plan lines: the first part stays on the line (with its matches and
  // shares), each other part is a copy of the line with its own amount.
  const plan = planRetiredMove(proposal.planLines, proposal.weights, destinationOf);
  for (const line of plan.lines) {
    line.parts.forEach((part, index) => {
      const categoryId = categoryIdFor(part.categoryName);
      if (index === 0) {
        statements.push(
          db.prepare("UPDATE monthly_plan_rows SET category_id = ?, planned_amount_minor = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
            .bind(categoryId, part.plannedMinor, h, line.id),
          db.prepare("UPDATE monthly_plan_row_splits SET amount_minor = CAST(ROUND(? * ratio_basis_points / 10000.0) AS INTEGER) WHERE monthly_plan_row_id = ?")
            .bind(part.plannedMinor, line.id)
        );
        return;
      }
      const copyId = `${line.id}-moved-${index}`;
      statements.push(
        db.prepare(`
          INSERT INTO monthly_plan_rows (
            id, household_id, year, month, person_id, ownership_type, section_key, category_id, label, plan_date, account_id,
            planned_amount_minor, actual_amount_minor, notes
          )
          SELECT ?, household_id, year, month, person_id, ownership_type, section_key, ?, label, plan_date, account_id, ?, 0, notes
          FROM monthly_plan_rows WHERE household_id = ? AND id = ?
        `).bind(copyId, categoryId, part.plannedMinor, h, line.id),
        db.prepare(`
          INSERT INTO monthly_plan_row_splits (id, monthly_plan_row_id, person_id, ratio_basis_points, amount_minor)
          SELECT ? || '-' || person_id, ?, person_id, ratio_basis_points, CAST(ROUND(? * ratio_basis_points / 10000.0) AS INTEGER)
          FROM monthly_plan_row_splits WHERE monthly_plan_row_id = ?
        `).bind(copyId, copyId, part.plannedMinor, line.id)
      );
    });
  }

  // Matching rules go where the payees they match go; a rule that matches
  // none of them by its own words.
  const descriptionsByPayee = new Map<string, string[]>();
  for (const entry of facts.entries) {
    const key = keyOf(entry.description);
    descriptionsByPayee.set(key, [...(descriptionsByPayee.get(key) ?? []), entry.description]);
  }
  const ruleDestination = (rule: { id: string; pattern: string; priority: number }) => {
    const asRule = { id: rule.id, pattern: rule.pattern, isActive: true } as unknown as CategoryMatchRuleDto;
    for (const payee of proposal.payees) {
      if ((descriptionsByPayee.get(payee.key) ?? []).some((text) => matchCategoryRule(text, [asRule]))) {
        return destinations.get(payee.key) as string;
      }
    }
    return guessHome(rule.pattern, names);
  };
  update(`UPDATE category_match_rules SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id IN ${inJson}`,
    groupIds(facts.rules, (rule) => rule.id, ruleDestination));

  // Ask's habits: a shop's habit follows that shop's charges.
  const payeeByHabitKey = new Map<string, string>();
  for (const [key, texts] of descriptionsByPayee) {
    for (const text of texts) payeeByHabitKey.set(habitMerchantKey(text), key);
  }
  for (const habit of facts.habits) {
    const payee = payeeByHabitKey.get(habit.key);
    const name = payee ? (destinations.get(payee) as string) : guessHome(habit.key, names);
    categoryIdFor(name);
    statements.push(db.prepare("UPDATE ask_habits SET value_json = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND kind = 'category' AND key = ?")
      .bind(JSON.stringify({ categoryName: name }), h, habit.key));
  }

  // Card reward rules name categories as a whole: Apps and software instead.
  if (facts.rewards.length) categoryIdFor(APPS_AND_SOFTWARE);
  for (const reward of facts.rewards) {
    // Only the rules as read: a card changed meanwhile in Cards and rewards keeps its own.
    statements.push(db.prepare("UPDATE card_reward_rules SET rules_json = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND account_id = ? AND rules_json = ?")
      .bind(reward.rulesJson, h, reward.accountId, reward.oldJson));
  }

  // The rest that can name a category: plan matching hints (a duplicate of
  // one already in the new category is dropped), old monthly budgets,
  // rule suggestions (dropped) and sub-categories (made top-level).
  for (const hint of facts.hints) {
    statements.push(db.prepare("UPDATE OR IGNORE monthly_plan_match_hints SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
      .bind(categoryIdFor(destinationForText(hint.description_pattern)), h, hint.id));
  }
  statements.push(
    db.prepare(`DELETE FROM monthly_plan_match_hints WHERE household_id = ? AND category_id IN ${inJson}`).bind(h, facts.oldIds),
    db.prepare(`UPDATE monthly_budgets SET category_id = ? WHERE household_id = ? AND category_id IN ${inJson}`).bind(categoryIdFor(APPS_AND_SOFTWARE), h, facts.oldIds),
    db.prepare(`DELETE FROM category_match_rule_suggestions WHERE household_id = ? AND category_id IN ${inJson}`).bind(h, facts.oldIds),
    db.prepare(`UPDATE categories SET parent_category_id = NULL WHERE household_id = ? AND parent_category_id IN ${inJson}`).bind(h, facts.oldIds),
    db.prepare(`DELETE FROM categories WHERE household_id = ? AND id IN ${inJson}`).bind(h, facts.oldIds)
  );

  const oldNames = proposal.oldCategories.join(" and ");
  const months = [...new Set([
    ...facts.entries.flatMap((entry) => [entry.transaction_date, entry.post_date ?? entry.transaction_date].map((date) => date.slice(0, 7))),
    ...proposal.planLines.map((line) => line.month)
  ])].sort();
  statements.push(
    buildAuditEventStatement(db, {
      entityType: "category",
      entityId: facts.old.map((category) => category.id).join(","),
      action: "retired_categories_moved",
      detail: `Moved ${facts.entries.length} ${facts.entries.length === 1 ? "entry" : "entries"}, ${proposal.planLines.length} plan ${proposal.planLines.length === 1 ? "line" : "lines"} and ${facts.rules.length} ${facts.rules.length === 1 ? "rule" : "rules"} out of ${oldNames}, then removed ${facts.old.length === 1 ? "it" : "them"}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  );

  try {
    await db.batch(statements);
  } catch (error) {
    const now = await readMoveFacts(db).catch(() => undefined);
    if (now === null || (now && buildProposal(now).token !== proposal.token)) {
      throw new RetiredMoveRefusedError(RETIRED_MOVE_STALE_MESSAGE, true);
    }
    throw error;
  }
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { movedEntries: facts.entries.length, planLines: plan.lines.length, months, removed: proposal.oldCategories };
}

export type { RetiredMoveMonth };
