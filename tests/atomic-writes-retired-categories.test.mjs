// Moving the two old subscription categories (owner decision, 2026-12-02;
// app-repository-retired-categories.ts). Settings shows a proposal; nothing
// moves until the person confirms; the confirm re-reads, refuses a stale
// proposal, and writes everything in one all-or-nothing batch: entries,
// Splits records, plan lines, matching rules, Ask habits, the other places a
// category is named, the categories themselves, an audit event and month
// refresh markers. Month totals stay the same to the cent.
import assert from "node:assert/strict";
import test from "node:test";

import { habitMerchantKey } from "../src/domain/ask-habits.ts";
import {
  assertSameDatabase,
  createEntry,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows,
  snapshotTotals,
  statementSql
} from "./support/d1-workspace.mjs";
import { RETIRED_SEED, seedRetiredCategories } from "./support/retired-categories-seed.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const MOVE = "/api/categories/retired-move";
const ALL_MONTHS = [...RETIRED_SEED.months, RETIRED_SEED.emptyPlanMonth];

async function seed(db, api) {
  const post = async (path, body) => {
    const { status, payload } = await api(path, body);
    assert.equal(status, 200, `${path}: ${JSON.stringify(payload)}`);
    return payload;
  };
  const get = async (path) => {
    const { status, payload } = await api(path);
    assert.equal(status, 200, `${path}: ${JSON.stringify(payload)}`);
    return payload;
  };
  const ids = await seedRetiredCategories(post, get);
  const [household] = await rows(db, "SELECT id FROM households LIMIT 1");
  // A Splits record filed under the monthly one, not linked to an entry.
  await db.prepare(`
    INSERT INTO split_batches (id, household_id, split_group_id, batch_name, opened_on, closed_on)
    VALUES ('split-batch-retired', ?, NULL, 'Non-group expenses current batch', '2026-03-20', NULL)
  `).bind(household.id).run();
  await db.prepare(`
    INSERT INTO split_expenses (id, household_id, split_batch_id, payer_person_id, expense_date, description, category_id, total_amount_minor)
    VALUES ('split-retired-disney', ?, 'split-batch-retired', 'person-tim', '2026-03-20', 'DISNEY PLUS', ?, 1198)
  `).bind(household.id, ids.categoryIds[RETIRED_SEED.monthly]).run();
  // Ask's habit for Spotify, learned when it was filed under the monthly one
  // (only that one: the seed's own entries taught Ask others).
  await db.prepare("DELETE FROM ask_habits WHERE kind = 'category'").run();
  await db.prepare(`
    INSERT OR REPLACE INTO ask_habits (household_id, kind, key, value_json, times_confirmed, times_overridden, last_used, source)
    VALUES (?, 'category', ?, ?, 4, 0, '2026-03-07', 'entry')
  `).bind(household.id, habitMerchantKey("SPOTIFY SINGAPORE"), JSON.stringify({ categoryName: RETIRED_SEED.monthly })).run();
  return { ...ids, householdId: household.id };
}

const categoryOf = async (db, entryId) => (await rows(db, "SELECT categories.name FROM transactions JOIN categories ON categories.id = transactions.category_id WHERE transactions.id = ?", entryId))[0]?.name;

async function planOf(db, month) {
  const [year, number] = month.split("-").map(Number);
  return rows(db, `
    SELECT monthly_plan_rows.id, monthly_plan_rows.label, people.display_name AS person, categories.name AS category, monthly_plan_rows.planned_amount_minor AS planned
    FROM monthly_plan_rows
    LEFT JOIN categories ON categories.id = monthly_plan_rows.category_id
    LEFT JOIN people ON people.id = monthly_plan_rows.person_id
    WHERE monthly_plan_rows.year = ? AND monthly_plan_rows.month = ? AND monthly_plan_rows.id LIKE 'retired-%'
    ORDER BY monthly_plan_rows.id
  `, year, number);
}

test("a household with neither old category gets no proposal", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const names = (await rows(db, "SELECT name FROM categories")).map((row) => row.name);
  assert.ok(names.includes("Apps and software"), "new installs have Apps and software");
  assert.equal(names.some((name) => /^Subscriptions (MO|YR)$/.test(name)), false, "and neither old category");
  const before = await dumpDatabase(db);
  const { status, payload } = await api(MOVE);
  assert.equal(status, 200);
  assert.deepEqual(payload, { ok: true, move: null });
  const confirm = await api(MOVE, { token: "anything", destinations: {} });
  assert.equal(confirm.status, 409);
  assert.equal(confirm.payload.ok, false);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("the proposal lists each payee with its count and home, and the plan; reading it changes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seed(db, api);
  const before = await dumpDatabase(db);
  const { payload } = await api(MOVE);
  const { move } = payload;
  assert.deepEqual(move.oldCategories, ["Subscriptions MO", "Subscriptions YR"]);
  assert.equal(move.entryCount, 15);
  assert.deepEqual(move.payees.map((payee) => [payee.name, payee.entryCount, payee.fromCategories, payee.suggested]), [
    ["Netflix Com", 3, ["Subscriptions MO"], "Entertainment"],
    ["Spotify Singapore", 3, ["Subscriptions MO"], "Entertainment"],
    ["Anywheel Sg", 3, ["Subscriptions MO"], "Public Transport"],
    ["Apple Com", 3, ["Subscriptions MO"], "Apps and software"],
    ["Amazon Prime", 1, ["Subscriptions YR"], "Shopping"],
    ["Notion Labs", 1, ["Subscriptions MO"], "Apps and software"],
    ["Google Google", 1, ["Subscriptions YR"], "Apps and software"]
  ]);
  assert.equal(move.planLines.length, 6);
  assert.deepEqual(move.planLines.find((line) => line.id === "retired-netflix").linked, [{ payeeKey: "NETFLIX COM LOS GATOS NL", amountMinor: 1_898 }]);
  assert.equal(move.ruleCount, 1);
  assert.equal(move.habitCount, 1);
  assert.deepEqual(move.rewardCards, [{ card: "UOB Lady's", names: ["Subscriptions MO", "Subscriptions YR"] }]);
  // Only months with a plan line carry spending weights.
  assert.deepEqual([...new Set(move.weights.map((weight) => weight.month))], ["2026-02", "2026-03", "2026-04"]);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("Confirm moves entries, Splits, plan, rules and habits, removes both categories, and month totals stay the same", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seed(db, api);
  const { payload: { move } } = await api(MOVE);
  const totalsBefore = {};
  for (const month of ALL_MONTHS) totalsBefore[month] = await snapshotTotals(db, month);
  const planTotal = async (month) => (await planOf(db, month)).reduce((sum, line) => sum + line.planned, 0);
  const planBefore = {};
  for (const month of ALL_MONTHS) planBefore[month] = await planTotal(month);

  // Subscriptions and bills (the card, and Money insights from it) reads no
  // category: the same before and after the move.
  const cardBefore = (await api("/api/repeating-charges?view=household")).payload;

  // The person changes one destination: Anywheel to Taxi.
  const anywheel = move.payees.find((payee) => payee.name === "Anywheel Sg");
  const confirmed = await api(MOVE, { token: move.token, destinations: { [anywheel.key]: "Taxi" } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.payload));
  assert.deepEqual(confirmed.payload, { ok: true, movedEntries: 15, planLines: 6, months: ["2026-02", "2026-03", "2026-04", "2026-05"], removed: ["Subscriptions MO", "Subscriptions YR"] });

  // Entries.
  assert.equal(await categoryOf(db, ids.entries.netflix[0]), "Entertainment");
  assert.equal(await categoryOf(db, ids.entries.spotify[2]), "Entertainment");
  assert.equal(await categoryOf(db, ids.entries.apple[1]), "Apps and software");
  assert.equal(await categoryOf(db, ids.entries.anywheel[0]), "Taxi");
  assert.equal(await categoryOf(db, ids.entries.prime[0]), "Shopping");
  assert.equal(await categoryOf(db, ids.entries.googleOne[0]), "Apps and software");
  assert.equal(await categoryOf(db, ids.entries.notion[0]), "Apps and software");

  // Plan lines: the matched Netflix line follows its charge, whole; Tim's
  // March budget splits by his March charges; Joyce's yearly line by hers;
  // May has no charges, so Apps and software.
  assert.deepEqual(await planOf(db, "2026-03"), [
    { id: "retired-budget-2026-03", label: "Apps and streaming", person: "Tim", category: "Apps and software", planned: 2_182 },
    { id: "retired-budget-2026-03-moved-1", label: "Apps and streaming", person: "Tim", category: "Entertainment", planned: 1_279 },
    { id: "retired-budget-2026-03-moved-2", label: "Apps and streaming", person: "Tim", category: "Taxi", planned: 539 },
    { id: "retired-netflix", label: "Netflix", person: "Tim", category: "Entertainment", planned: 1_898 }
  ]);
  assert.deepEqual((await planOf(db, "2026-04")).filter((line) => line.person === "Joyce"), [
    { id: "retired-yearly", label: "Yearly renewals", person: "Joyce", category: "Entertainment", planned: 1_179 },
    { id: "retired-yearly-moved-1", label: "Yearly renewals", person: "Joyce", category: "Shopping", planned: 4_821 }
  ]);
  assert.deepEqual(await planOf(db, "2026-05"), [
    { id: "retired-budget-2026-05", label: "Apps and streaming", person: "Tim", category: "Apps and software", planned: 4_000 }
  ]);
  // The matched line keeps its match.
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM monthly_plan_entry_links WHERE monthly_plan_row_id = 'retired-netflix'"))[0].n, 1);

  // Month totals and each month's plan total: the same to the cent.
  for (const month of ALL_MONTHS) {
    assert.deepEqual(await snapshotTotals(db, month), totalsBefore[month], `${month} totals`);
    assert.equal(await planTotal(month), planBefore[month], `${month} plan total`);
  }

  const cardAfter = (await api("/api/repeating-charges?view=household")).payload;
  assert.ok(cardBefore.months.length > 0);
  assert.deepEqual(cardAfter.months, cardBefore.months);
  assert.deepEqual(cardAfter.series.map((series) => [series.key, series.focus, series.year]), cardBefore.series.map((series) => [series.key, series.focus, series.year]));

  // UOB Lady's reward rules name Apps and software where they named the old ones.
  const [reward] = await rows(db, "SELECT rules_json FROM card_reward_rules WHERE account_id = ?", ids.rewardAccountId);
  const rewardRules = JSON.parse(reward.rules_json);
  assert.deepEqual(rewardRules.bonuses[0].categories, ["Apps and software", "Food & Drinks"]);
  assert.equal(rewardRules.excludedCategories[0], "Apps and software");
  assert.equal(rewardRules.excludedCategories.some((name) => /^Subscriptions/.test(name)), false);

  // The rule, the Splits record and the habit.
  assert.deepEqual(await rows(db, "SELECT categories.name FROM category_match_rules JOIN categories ON categories.id = category_match_rules.category_id WHERE category_match_rules.id = ?", ids.ruleId), [{ name: "Entertainment" }]);
  assert.deepEqual(await rows(db, "SELECT categories.name FROM split_expenses JOIN categories ON categories.id = split_expenses.category_id WHERE split_expenses.id = 'split-retired-disney'"), [{ name: "Entertainment" }]);
  assert.deepEqual(await rows(db, "SELECT value_json, times_confirmed FROM ask_habits WHERE key = ?", habitMerchantKey("SPOTIFY SINGAPORE")), [{ value_json: JSON.stringify({ categoryName: "Entertainment" }), times_confirmed: 4 }]);

  // Both categories are gone, with an audit event; the refresh cleared its markers.
  assert.deepEqual(await rows(db, "SELECT name FROM categories WHERE name LIKE 'Subscriptions%'"), []);
  assert.deepEqual(await rows(db, "SELECT action, detail FROM audit_events WHERE action = 'retired_categories_moved'"), [{
    action: "retired_categories_moved",
    detail: "Moved 15 entries, 6 plan lines and 1 rule out of Subscriptions MO and Subscriptions YR, then removed them."
  }]);
  assert.deepEqual(await rows(db, "SELECT month_key FROM monthly_snapshot_refreshes"), []);
  // And the proposal is gone.
  assert.deepEqual((await api(MOVE)).payload, { ok: true, move: null });
});

test("nothing moves without Confirm, and a stale proposal is refused with nothing written", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const ids = await seed(db, api);
  const { payload: { move } } = await api(MOVE);
  // Until confirmed both old categories keep working: a new charge can be filed there.
  await createEntry(api, { date: "2026-04-21", description: "HBO GO SG", amountMinor: 1_598, categoryName: "Subscriptions MO" });
  const before = await dumpDatabase(db);
  assert.equal(await categoryOf(db, ids.entries.netflix[0]), "Subscriptions MO");

  const stale = await api(MOVE, { token: move.token, destinations: {} });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.payload, { ok: false, stale: true, error: "Some of these entries changed since this list was shown. Look at the new list and confirm again." });
  assertSameDatabase(await dumpDatabase(db), before);

  // A destination that is not one of the household's categories, or an old one.
  const fresh = (await api(MOVE)).payload.move;
  const netflix = fresh.payees.find((payee) => payee.name === "Netflix Com");
  for (const destination of ["Streaming", "Subscriptions YR"]) {
    const refused = await api(MOVE, { token: fresh.token, destinations: { [netflix.key]: destination } });
    assert.equal(refused.status, 400);
    assert.equal(refused.payload.error, "Choose a category for Netflix Com.");
  }
  assertSameDatabase(await dumpDatabase(db), before);
});

test("an entry filed under an old category while the move runs stops the whole move", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seed(db, api);
  const { payload: { move } } = await api(MOVE);
  const [{ id: monthlyId }] = await rows(db, "SELECT id FROM categories WHERE name = 'Subscriptions MO'");
  const [{ id: otherEntry }] = await rows(db, "SELECT id FROM transactions WHERE category_id IS NOT ? LIMIT 1", monthlyId);
  const racingDb = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return async (statements) => {
          if (statements.some((statement) => /DELETE FROM categories/.test(statementSql(statement)))) {
            await target.prepare("UPDATE transactions SET category_id = ? WHERE id = ?").bind(monthlyId, otherEntry).run();
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  const before = await dumpDatabase(db);
  const result = await api(MOVE, { token: move.token, destinations: {} }, { database: racingDb });
  assert.equal(result.status, 409);
  assert.equal(result.payload.stale, true);
  // Only the other tab's own change landed.
  const after = await dumpDatabase(db);
  assert.equal(after.categories.length, before.categories.length);
  assert.deepEqual(await rows(db, "SELECT id FROM audit_events WHERE action = 'retired_categories_moved'"), []);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM monthly_plan_rows WHERE id LIKE '%-moved-%'"))[0].n, 0);
});

// Each kind of write the batch makes: a failure in any one leaves the whole
// database as it was.
const WRITES = [
  [/^\s*UPDATE transactions SET category_id/, "entries"],
  [/^\s*UPDATE split_expenses SET category_id/, "Splits records"],
  [/^\s*UPDATE monthly_plan_rows SET category_id/, "a plan line"],
  [/^\s*UPDATE monthly_plan_row_splits/, "a plan line's shares"],
  [/^\s*INSERT INTO monthly_plan_rows/, "a plan line's new part"],
  [/^\s*INSERT INTO monthly_plan_row_splits/, "a new part's shares"],
  [/^\s*UPDATE category_match_rules SET category_id/, "matching rules"],
  [/^\s*UPDATE ask_habits/, "Ask habits"],
  [/^\s*UPDATE card_reward_rules/, "card reward rules"],
  [/^\s*UPDATE monthly_budgets/, "old monthly budgets"],
  [/^\s*DELETE FROM category_match_rule_suggestions/, "rule suggestions"],
  [/^\s*DELETE FROM categories/, "the categories"],
  [/^\s*INSERT INTO audit_events/, "the audit event"],
  [/^\s*INSERT INTO monthly_snapshot_refreshes/, "month refresh markers"]
];

test("a failure in any write leaves the database unchanged", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seed(db, api);
  const { payload: { move } } = await api(MOVE);
  // A refused confirm first: the Worker's own upkeep on a write request (a
  // Splits record with no batch gets one) happens before the dump.
  assert.equal((await api(MOVE, { token: "stale", destinations: {} })).status, 409);
  const before = await dumpDatabase(db);
  for (const [pattern, kind] of WRITES) {
    const { db: failingDb, state } = failingStatement(db, pattern);
    const result = await api(MOVE, { token: move.token, destinations: {} }, { database: failingDb });
    assert.equal(state.fired, true, `${kind}: the write was attempted`);
    assert.equal(result.payload.ok, false, kind);
    assert.equal(result.payload.error, "Nothing was moved. Try again.", kind);
    assertSameDatabase(await dumpDatabase(db), before);
  }
});
