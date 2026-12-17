import { defaultCategoryMatchRules, deprecatedDefaultCategoryMatchRuleIds } from "./category-match-defaults";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { slugify } from "./app-repository-helpers";
import { buildAuditEventStatement, recordAuditEvent } from "./app-repository-audit";
import type { CategoryMatchRuleDto, CategoryMatchRuleSuggestionDto } from "../types/dto";

// Runs on every cold Worker isolate, so it reads once and writes only what is
// missing: a check per default rule would be one sequential D1 round trip each
// (131 rules took the first request after an idle spell several seconds).
export async function ensureDefaultCategoryMatchRules(db: D1Database) {
  const [categories, existingRules] = await Promise.all([
    db
      .prepare("SELECT id, name FROM categories WHERE household_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; name: string }>(),
    db
      .prepare("SELECT id, pattern FROM category_match_rules WHERE household_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; pattern: string }>()
  ]);
  const categoryIdByName = new Map<string, string>();
  for (const category of categories.results) {
    // The first category of a name wins, as the former per-rule lookup did.
    if (!categoryIdByName.has(category.name)) {
      categoryIdByName.set(category.name, category.id);
    }
  }
  const patternByRuleId = new Map(existingRules.results.map((rule) => [rule.id, rule.pattern]));
  const ruleIds = new Set(patternByRuleId.keys());
  const patterns = new Set(patternByRuleId.values());

  const statements: D1PreparedStatement[] = [];
  for (const ruleId of deprecatedDefaultCategoryMatchRuleIds) {
    if (ruleIds.has(ruleId)) {
      statements.push(
        db
          .prepare("DELETE FROM category_match_rules WHERE household_id = ? AND id = ?")
          .bind(DEFAULT_HOUSEHOLD_ID, ruleId)
      );
      ruleIds.delete(ruleId);
      // A retired rule frees its pattern for the default that replaces it.
      patterns.delete(patternByRuleId.get(ruleId) as string);
    }
  }

  for (const rule of defaultCategoryMatchRules) {
    const categoryId = categoryIdByName.get(rule.categoryName);
    if (!categoryId || patterns.has(rule.pattern) || ruleIds.has(rule.id)) {
      continue;
    }

    statements.push(
      db
        .prepare(`
          INSERT INTO category_match_rules (
            id, household_id, pattern, category_id, priority, is_active, note
          ) VALUES (?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(household_id, pattern) DO NOTHING
        `)
        .bind(
          rule.id,
          DEFAULT_HOUSEHOLD_ID,
          rule.pattern,
          categoryId,
          rule.priority,
          rule.note ?? null
        )
    );
    patterns.add(rule.pattern);
    ruleIds.add(rule.id);
  }

  if (statements.length) {
    await db.batch(statements);
  }
}

export const CATEGORY_MATCH_RULES_SQL = `
  SELECT
    category_match_rules.id,
    category_match_rules.pattern,
    category_match_rules.category_id,
    categories.name AS category_name,
    category_match_rules.priority,
    category_match_rules.is_active,
    category_match_rules.note
  FROM category_match_rules
  INNER JOIN categories ON categories.id = category_match_rules.category_id
  WHERE category_match_rules.household_id = ?
  ORDER BY category_match_rules.priority, lower(category_match_rules.pattern)
`;

export type CategoryMatchRuleRow = {
  id: string;
  pattern: string;
  category_id: string;
  category_name: string;
  priority: number;
  is_active: number;
  note: string | null;
};

export function toCategoryMatchRule(row: CategoryMatchRuleRow): CategoryMatchRuleDto {
  return {
    id: row.id,
    pattern: row.pattern,
    categoryId: row.category_id,
    categoryName: row.category_name,
    priority: Number(row.priority ?? 100),
    isActive: Boolean(row.is_active),
    note: row.note ?? undefined
  };
}

export async function loadCategoryMatchRules(db: D1Database): Promise<CategoryMatchRuleDto[]> {
  const result = await db.prepare(CATEGORY_MATCH_RULES_SQL).bind(DEFAULT_HOUSEHOLD_ID).all<CategoryMatchRuleRow>();
  return result.results.map(toCategoryMatchRule);
}

export async function loadIgnoredCategoryMatchRuleIssueIds(db: D1Database): Promise<string[]> {
  const result = await db
    .prepare(`
      SELECT issue_key
      FROM category_match_rule_issue_ignores
      WHERE household_id = ?
      ORDER BY created_at DESC
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{ issue_key: string }>();

  return result.results.map((row) => row.issue_key);
}

export async function ignoreCategoryMatchRuleIssue(db: D1Database, issueId: string) {
  const ruleIds = issueId.split(":").filter(Boolean);
  if (ruleIds.length !== 2) {
    throw new Error("Unknown duplicate rule issue.");
  }

  const existingRules = await db
    .prepare(`
      SELECT id, pattern
      FROM category_match_rules
      WHERE household_id = ?
        AND id IN (?, ?)
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ruleIds[0], ruleIds[1])
    .all<{ id: string; pattern: string }>();

  if (existingRules.results.length !== 2) {
    throw new Error("Unknown duplicate rule issue.");
  }

  const normalizedIssueId = [...ruleIds].sort().join(":");
  await db
    .prepare(`
      INSERT INTO category_match_rule_issue_ignores (
        id, household_id, issue_key, rule_ids_json
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(household_id, issue_key) DO NOTHING
    `)
    .bind(
      `catruleissueignore-${crypto.randomUUID()}`,
      DEFAULT_HOUSEHOLD_ID,
      normalizedIssueId,
      JSON.stringify([...ruleIds].sort())
    )
    .run();

  await recordAuditEvent(db, {
    entityType: "category_match_rule",
    entityId: normalizedIssueId,
    action: "category_match_rule_issue_ignored",
    detail: `Ignored duplicate category match rule issue for ${existingRules.results.map((rule) => rule.pattern).join(" and ")}.`
  });

  return { issueId: normalizedIssueId, ignored: true };
}

export const CATEGORY_MATCH_RULE_SUGGESTIONS_SQL = `
  SELECT
    category_match_rule_suggestions.id,
    category_match_rule_suggestions.pattern,
    category_match_rule_suggestions.category_id,
    categories.name AS category_name,
    category_match_rule_suggestions.source_count,
    category_match_rule_suggestions.sample_descriptions_json,
    category_match_rule_suggestions.updated_at
  FROM category_match_rule_suggestions
  INNER JOIN categories ON categories.id = category_match_rule_suggestions.category_id
  WHERE category_match_rule_suggestions.household_id = ?
    AND category_match_rule_suggestions.status = 'pending'
    AND category_match_rule_suggestions.source_count >= 2
  ORDER BY category_match_rule_suggestions.updated_at DESC, lower(category_match_rule_suggestions.pattern)
`;

export type CategoryMatchRuleSuggestionRow = {
  id: string;
  pattern: string;
  category_id: string;
  category_name: string;
  source_count: number;
  sample_descriptions_json: string;
  updated_at: string;
};

// The suggestions Settings lists: the pending ones no active rule already covers.
export function pendingCategorySuggestions(rows: CategoryMatchRuleSuggestionRow[], existingRules: CategoryMatchRuleDto[]): CategoryMatchRuleSuggestionDto[] {
  return rows
    .map((row) => ({
      id: row.id,
      pattern: row.pattern,
      categoryId: row.category_id,
      categoryName: row.category_name,
      sourceCount: Number(row.source_count ?? 0),
      sampleDescriptions: parseSuggestionSamples(row.sample_descriptions_json),
      lastSeenAt: row.updated_at
    }))
    .filter((suggestion) => !isCategoryMatchSuggestionCoveredByRule(suggestion, existingRules));
}

export async function loadCategoryMatchRuleSuggestions(db: D1Database): Promise<CategoryMatchRuleSuggestionDto[]> {
  const [result, existingRules] = await Promise.all([
    db.prepare(CATEGORY_MATCH_RULE_SUGGESTIONS_SQL).bind(DEFAULT_HOUSEHOLD_ID).all<CategoryMatchRuleSuggestionRow>(),
    loadCategoryMatchRules(db)
  ]);
  return pendingCategorySuggestions(result.results, existingRules);
}

export function matchCategoryRule(description: string, rules: CategoryMatchRuleDto[]) {
  const normalizedDescription = normalizeRuleText(description);
  const upperDescription = description.toUpperCase();

  return rules
    .filter((rule) => rule.isActive)
    .find((rule) => {
      const patternParts = rule.pattern
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);

      if (patternParts.length === 0) {
        return false;
      }

      // Comma-separated rule text means every piece must appear in the bank row,
      // e.g. "PAYNOW-FAST, LUNCH" catches PayNow lunch reimbursements without
      // treating every PayNow transfer as food.
      return patternParts.every((patternPart) =>
        categoryRulePartMatches(patternPart, normalizedDescription, upperDescription)
      );
    })?.categoryName;
}

export function isCategoryMatchSuggestionCoveredByRule(
  suggestion: Pick<CategoryMatchRuleSuggestionDto, "pattern" | "categoryName" | "sampleDescriptions">,
  rules: CategoryMatchRuleDto[]
) {
  return rules
    .filter((rule) => rule.isActive && rule.categoryName === suggestion.categoryName)
    .some((rule) => {
      if (matchCategoryRule(suggestion.pattern, [rule]) === suggestion.categoryName) {
        return true;
      }

      if (suggestion.sampleDescriptions.some((sample) => matchCategoryRule(sample, [rule]) === suggestion.categoryName)) {
        return true;
      }

      const normalizedSuggestion = normalizeRuleText(suggestion.pattern);
      const normalizedRule = normalizeRuleText(rule.pattern);
      return Boolean(
        normalizedSuggestion
        && normalizedRule
        && (normalizedRule.includes(normalizedSuggestion) || normalizedSuggestion.includes(normalizedRule))
      );
    });
}

function markSuggestionAcceptedByPattern(
  db: D1Database,
  input: {
    pattern: string;
    categoryId: string;
  }
) {
  return db
    .prepare(`
      UPDATE category_match_rule_suggestions
      SET status = 'accepted', updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ?
        AND pattern = ?
        AND category_id = ?
        AND status = 'pending'
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.pattern, input.categoryId)
    .run();
}

function categoryRulePartMatches(
  pattern: string,
  normalizedDescription: string,
  upperDescription: string
) {
  const normalizedPattern = normalizeRuleText(pattern);
  if (!normalizedPattern) {
    return false;
  }

  // "#" stands for one digit, for bank codes whose digit changes from row to
  // row ("GRAB* #-C8" catches "Grab* 6-C8LERZMCTXJYME").
  if (pattern.includes("#")) {
    const shape = pattern.toUpperCase().replace(/[^A-Z0-9#]+/g, "").replace(/#/g, "[0-9]");
    return new RegExp(shape).test(normalizedDescription);
  }

  // Short tokens such as "GV" are useful for bank abbreviations but too broad
  // for a raw substring check, so require a raw token boundary.
  if (normalizedPattern.length <= 3) {
    return new RegExp(`(^|[^A-Z0-9])${escapeRegExp(pattern.toUpperCase())}([^A-Z0-9]|$)`).test(upperDescription);
  }

  return normalizedDescription.includes(normalizedPattern);
}

export async function saveCategoryMatchRule(
  db: D1Database,
  input: {
    ruleId?: string;
    sourceSuggestionId?: string;
    pattern: string;
    categoryId: string;
    priority?: number;
    isActive?: boolean;
    note?: string | null;
  }
) {
  const pattern = input.pattern.trim();
  if (!pattern) {
    throw new Error("Match pattern is required.");
  }

  const category = await db
    .prepare("SELECT id, name FROM categories WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.categoryId)
    .first<{ id: string; name: string }>();

  if (!category) {
    throw new Error("Choose a valid category for this rule.");
  }

  const existingById = input.ruleId
    ? await db
      .prepare("SELECT id, pattern FROM category_match_rules WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.ruleId)
      .first<{ id: string; pattern: string }>()
    : null;
  const existingByPattern = await db
    .prepare("SELECT id, pattern FROM category_match_rules WHERE household_id = ? AND pattern = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, pattern)
    .first<{ id: string; pattern: string }>();

  if (existingById && existingByPattern && existingByPattern.id !== existingById.id) {
    throw new Error("A category match rule for this pattern already exists. Edit that rule instead.");
  }

  const existing = existingById ?? existingByPattern;
  const ruleId = existing?.id ?? `catrule-${slugify(pattern)}-${crypto.randomUUID().slice(0, 8)}`;

  if (existing) {
    await db
      .prepare(`
        UPDATE category_match_rules
        SET pattern = ?, category_id = ?, priority = ?, is_active = ?, note = ?, updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ? AND id = ?
      `)
      .bind(
        pattern,
        category.id,
        Math.round(input.priority ?? 100),
        input.isActive === false ? 0 : 1,
        input.note?.trim() || null,
        DEFAULT_HOUSEHOLD_ID,
        ruleId
      )
      .run();
  } else {
    await db
      .prepare(`
        INSERT INTO category_match_rules (
          id, household_id, pattern, category_id, priority, is_active, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        ruleId,
        DEFAULT_HOUSEHOLD_ID,
        pattern,
        category.id,
        Math.round(input.priority ?? 100),
        input.isActive === false ? 0 : 1,
        input.note?.trim() || null
      )
      .run();
  }

  await recordAuditEvent(db, {
    entityType: "category_match_rule",
    entityId: ruleId,
    action: existing ? "category_match_rule_updated" : "category_match_rule_created",
    detail: `${existing ? "Updated" : "Created"} category match rule ${pattern} -> ${category.name}.`
  });

  if (input.sourceSuggestionId) {
    await db
      .prepare(`
        UPDATE category_match_rule_suggestions
        SET status = 'accepted', updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ? AND id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, input.sourceSuggestionId)
      .run();
  }

  return { ruleId, saved: true };
}

export async function recordCategoryMatchSuggestion(
  db: D1Database,
  input: {
    description: string;
    categoryName: string;
  }
) {
  if (["Other", "Other - Income"].includes(input.categoryName)) {
    return;
  }

  const pattern = deriveSuggestionPattern(input.description);
  if (pattern.length < 4) {
    return;
  }

  const existingRules = await loadCategoryMatchRules(db);
  if (isCategoryMatchSuggestionCoveredByRule({
    pattern,
    categoryName: input.categoryName,
    sampleDescriptions: [input.description]
  }, existingRules)) {
    const category = await db
      .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.categoryName)
      .first<{ id: string }>();
    if (category) {
      await markSuggestionAcceptedByPattern(db, {
        pattern,
        categoryId: category.id
      });
    }
    return;
  }

  const category = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.categoryName)
    .first<{ id: string }>();

  if (!category) {
    return;
  }

  const existing = await db
    .prepare(`
      SELECT id, source_count, sample_descriptions_json, status
      FROM category_match_rule_suggestions
      WHERE household_id = ? AND pattern = ? AND category_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, pattern, category.id)
    .first<{ id: string; source_count: number; sample_descriptions_json: string; status: string }>();

  const samples = [...parseSuggestionSamples(existing?.sample_descriptions_json), input.description.trim()]
    .filter(Boolean)
    .filter((value, index, list) => list.indexOf(value) === index)
    .slice(0, 3);

  if (existing) {
    if (existing.status === "ignored") {
      return;
    }

    await db
      .prepare(`
        UPDATE category_match_rule_suggestions
        SET source_count = ?, sample_descriptions_json = ?, status = 'pending', updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ? AND id = ?
      `)
      .bind(
        Math.max(1, Number(existing.source_count ?? 0) + 1),
        JSON.stringify(samples),
        DEFAULT_HOUSEHOLD_ID,
        existing.id
      )
      .run();
    return;
  }

  await db
    .prepare(`
      INSERT INTO category_match_rule_suggestions (
        id, household_id, pattern, category_id, source_count, sample_descriptions_json
      ) VALUES (?, ?, ?, ?, 1, ?)
    `)
    .bind(
      `catrulesug-${slugify(pattern)}-${crypto.randomUUID().slice(0, 8)}`,
      DEFAULT_HOUSEHOLD_ID,
      pattern,
      category.id,
      JSON.stringify(samples)
    )
    .run();
}

// An AI proposal follows the same review-only path as observations from manual
// category corrections. It cannot create or activate a rule by itself.
export async function recordVerifiedAiCategoryMatchSuggestion(
  db: D1Database,
  input: { pattern: string; categoryName: string; sampleDescriptions: string[] }
) {
  const pattern = input.pattern
    .toUpperCase()
    .replace(/[^A-Z0-9 ,&'/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const samples = input.sampleDescriptions.map((value) => value.trim()).filter(Boolean).slice(0, 3);
  if (pattern.length < 4 || samples.length < 2 || ["Other", "Other - Income", "Transfer"].includes(input.categoryName)) {
    return false;
  }

  const category = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.categoryName)
    .first<{ id: string }>();
  if (!category) {
    return false;
  }
  const rules = await loadCategoryMatchRules(db);
  if (isCategoryMatchSuggestionCoveredByRule({ pattern, categoryName: input.categoryName, sampleDescriptions: samples }, rules)) {
    return false;
  }

  const existing = await db
    .prepare(`
      SELECT id, status, source_count, sample_descriptions_json
      FROM category_match_rule_suggestions
      WHERE household_id = ? AND pattern = ? AND category_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, pattern, category.id)
    .first<{ id: string; status: string; source_count: number; sample_descriptions_json: string }>();
  if (existing?.status === "ignored") {
    return false;
  }
  const samplesJson = JSON.stringify([
    ...parseSuggestionSamples(existing?.sample_descriptions_json),
    ...samples
  ].filter((value, index, list) => list.indexOf(value) === index).slice(0, 3));

  if (existing) {
    await db
      .prepare(`
        UPDATE category_match_rule_suggestions
        SET source_count = ?, sample_descriptions_json = ?, status = 'pending', updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ? AND id = ?
      `)
      .bind(Math.max(2, Number(existing.source_count ?? 0)), samplesJson, DEFAULT_HOUSEHOLD_ID, existing.id)
      .run();
    return true;
  }

  const suggestionId = `catrulesug-ai-${slugify(pattern)}-${crypto.randomUUID().slice(0, 8)}`;
  await db
    .prepare(`
      INSERT INTO category_match_rule_suggestions (
        id, household_id, pattern, category_id, source_count, sample_descriptions_json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `)
    .bind(suggestionId, DEFAULT_HOUSEHOLD_ID, pattern, category.id, Math.max(2, samples.length), samplesJson)
    .run();
  await recordAuditEvent(db, {
    entityType: "category_match_rule_suggestion",
    entityId: suggestionId,
    action: "category_match_rule_suggestion_ai_proposed",
    detail: `AI proposed a review-only category rule ${pattern} -> ${input.categoryName}.`
  });
  return true;
}

export async function ignoreCategoryMatchRuleSuggestion(db: D1Database, suggestionId: string) {
  const existing = await db
    .prepare(`
      SELECT id, pattern
      FROM category_match_rule_suggestions
      WHERE household_id = ? AND id = ? AND status = 'pending'
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, suggestionId)
    .first<{ id: string; pattern: string }>();

  if (!existing) {
    throw new Error("Unknown category match suggestion.");
  }

  await db
    .prepare(`
      UPDATE category_match_rule_suggestions
      SET status = 'ignored', updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, suggestionId)
    .run();

  await recordAuditEvent(db, {
    entityType: "category_match_rule_suggestion",
    entityId: suggestionId,
    action: "category_match_rule_suggestion_ignored",
    detail: `Ignored category match suggestion ${existing.pattern}.`
  });

  return { suggestionId, ignored: true };
}

// All-or-nothing: the rule, the "ignored" marks on duplicate issues that name
// it, and the audit event commit in one batch. A rule that is already gone
// (another tab or device removed it) is not an error: the person's goal holds,
// and the refresh after the call drops the stale row.
export async function deleteCategoryMatchRule(db: D1Database, ruleId: string) {
  const existing = await db
    .prepare("SELECT id, pattern FROM category_match_rules WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, ruleId)
    .first<{ id: string; pattern: string }>();

  if (!existing) {
    return { ruleId, deleted: false };
  }

  await db.batch([
    db
      .prepare("DELETE FROM category_match_rules WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, ruleId),
    db
      .prepare(`
        DELETE FROM category_match_rule_issue_ignores
        WHERE household_id = ?
          AND rule_ids_json LIKE ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, `%"${ruleId}"%`),
    buildAuditEventStatement(db, {
      entityType: "category_match_rule",
      entityId: ruleId,
      action: "category_match_rule_deleted",
      detail: `Deleted category match rule ${existing.pattern}.`
    })
  ]);

  return { ruleId, deleted: true };
}

function normalizeRuleText(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function deriveSuggestionPattern(description: string) {
  const normalized = description
    .toUpperCase()
    .replace(/\b(OTHR|REF|REFERENCE|AUTH|CARD|SGD|VISA|MASTERCARD)\b/g, " ")
    .replace(/X{3,}/g, " ")
    .replace(/\d{4,}/g, " ")
    .replace(/[^A-Z0-9*.+/-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return normalized.slice(0, 48).trim();
}

function parseSuggestionSamples(value?: string | null) {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((sample): sample is string => typeof sample === "string").slice(0, 3)
      : [];
  } catch {
    return [];
  }
}
