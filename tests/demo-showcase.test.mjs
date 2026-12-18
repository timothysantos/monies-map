// The showcase demo dataset (DEMO_DATASET=showcase, docs/demo-tour.md): a
// fictional two-adult household with 17 months of history, seeded through
// the real /api/demo/reseed route into a real local D1 and read back through
// the page APIs the screens use. With the variable unset the default demo
// seed is produced, unchanged. Seed month 2026-05, so the showcase months are
// 2025-01 .. 2026-05 (M-16 .. M0).
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows,
  snapshotTotals
} from "./support/d1-workspace.mjs";
import { ensureAppData, invalidateAppDataCache } from "../src/domain/app-shell.ts";
import { reseedDemoSettings } from "../src/domain/demo-settings.ts";
import { reseedShowcaseData } from "../src/domain/app-repository-showcase-seed.ts";
import { buildShowcaseDataset } from "../src/domain/demo-showcase-data.ts";
import { buildUsuallySharedDto } from "../src/domain/pages/usually-shared.ts";
import { buildCardRewardsDto } from "../src/domain/pages/card-rewards.ts";

const SEED_MONTH = "2026-05";
const SHOWCASE_VARS = { DEMO_DATASET: "showcase", DEMO_SEED_MONTH: SEED_MONTH };
const MONTHS = Array.from({ length: 17 }, (_, index) => {
  const date = new Date(Date.UTC(2025, index, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
});
const ETHAN = "person-ethan";
const SERENE = "person-serene";
const SCOPES = ["direct", "shared", "direct_plus_shared"];

let showcase;
let defaults;
test.before(async () => {
  [showcase, defaults] = await Promise.all([
    createSeededTemplate({ vars: SHOWCASE_VARS }),
    createSeededTemplate()
  ]);
});
test.after(async () => {
  await Promise.all([showcase?.dispose(), defaults?.dispose()]);
});

async function get(api, pathname) {
  const response = await api(pathname);
  assert.equal(response.status, 200, `${pathname}: ${JSON.stringify(response.payload).slice(0, 400)}`);
  return response.payload;
}

function card(metricCards, label) {
  return metricCards.find((item) => item.label === label)?.amountMinor;
}

async function demoSettingsJson(db) {
  const [row] = await rows(db, "SELECT value_json FROM demo_settings WHERE key = 'current'");
  return JSON.parse(row.value_json);
}

test("the showcase replaces the household with a fictional one and records the dataset", async (t) => {
  const { db } = await openSeededDatabase(t, showcase);
  const settings = await demoSettingsJson(db);
  assert.equal(settings.dataset, "showcase");
  assert.equal(settings.emptyState, false);

  assert.deepEqual(
    await rows(db, "SELECT id, display_name, role FROM people ORDER BY created_at"),
    [
      { id: ETHAN, display_name: "Ethan", role: "owner" },
      { id: SERENE, display_name: "Serene", role: "partner" }
    ]
  );
  assert.deepEqual(
    (await rows(db, "SELECT account_name, account_kind, is_joint FROM accounts ORDER BY account_name")).map((row) => `${row.account_name}|${row.account_kind}|${row.is_joint}`),
    [
      "Citi Rewards Card|credit_card|0",
      "DBS Live Fresh Card|credit_card|0",
      "Endowus Core Portfolio|investment|0",
      "IBKR Brokerage|investment|0",
      "OCBC 360 Account|bank|0",
      "OCBC 365 Card|credit_card|0",
      "POSB Joint Account|bank|1",
      "StashAway General Investing|investment|0",
      "UOB Lady's Card|credit_card|0",
      "UOB One Account|bank|0",
      "iFAST Wrap Account|investment|0"
    ]
  );

  // Nothing from the default household, its people or real statements.
  const dump = JSON.stringify(await dumpDatabase(db));
  assert.doesNotMatch(dump, /\bTim\b|\bJoyce\b|person-tim|person-joyce|Household Float|Baby River|Okaeri/);
  const [{ count }] = await rows(db, "SELECT COUNT(*) AS count FROM transactions");
  assert.equal(count, buildShowcaseDataset({ seedMonth: SEED_MONTH }).transactions.length);
  assert.ok(count >= 900 && count <= 1500, `a few hundred to ~1,500 entries, got ${count}`);
  // Every stored time is a real time of day (Settings formats them).
  const dataset = buildShowcaseDataset({ seedMonth: SEED_MONTH });
  const times = [...dataset.imports.map((item) => item.importedAt), ...dataset.transactions.map((row) => row.createdAt)];
  const invalid = times.filter((value) => !/^\d{4}-\d\d-\d\d ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value));
  assert.deepEqual(invalid, []);
});

test("tracked months span 17 months ending at the seed month", async (t) => {
  const { api } = await openSeededDatabase(t, showcase);
  const shell = await get(api, `/api/app-shell?month=${SEED_MONTH}&scope=direct_plus_shared`);
  assert.deepEqual(shell.trackedMonths, MONTHS);
  assert.deepEqual(shell.availableViewIds, ["household", ETHAN, SERENE]);

  // The default Summary range is the seed month alone (owner decision,
  // 2026-12-18, "every screen opens on its answer"); a range from the first
  // month holds the same month a year earlier (the same-season comparison).
  const defaultRange = await get(api, `/api/summary-page?view=household&month=${SEED_MONTH}&scope=direct_plus_shared`);
  assert.deepEqual(defaultRange.summaryPage.rangeMonths, [SEED_MONTH]);
  const fullRange = await get(api, `/api/summary-page?view=household&month=${SEED_MONTH}&scope=direct_plus_shared&summary_start=2025-01&summary_end=${SEED_MONTH}`);
  assert.deepEqual(fullRange.summaryPage.rangeMonths, MONTHS);
  const april = Object.fromEntries(fullRange.summaryPage.months.filter((month) => month.month.endsWith("-04")).map((month) => [month.month, month]));
  // Last April had the Bali weekend; this April spends less and earns more
  // (Ethan's pay rise).
  assert.ok(april["2025-04"].realExpensesMinor > april["2026-04"].realExpensesMinor);
  assert.ok(april["2026-04"].actualIncomeMinor > april["2025-04"].actualIncomeMinor);
});

// The spend job's plan (DOMAIN.md, "Money job"): every plan line except the
// savings targets and the Investments lines, as the Summary and Month lead
// read it.
function spendPlanMinor(page) {
  return page.monthPage.planSections
    .flatMap((section) => section.rows)
    .filter((row) => row.label !== "Savings" && row.categoryName !== "Investments")
    .reduce((sum, row) => sum + row.plannedMinor, 0);
}

test("plans: most months a little under, two a few hundred over, the aircon month far over, one month with no plan", async (t) => {
  const { api } = await openSeededDatabase(t, showcase);
  const overBy = {};
  const planned = {};
  for (const month of MONTHS.slice(0, -1)) {
    const page = await get(api, `/api/month-page?view=household&month=${month}&scope=direct_plus_shared`);
    planned[month] = spendPlanMinor(page);
    overBy[month] = card(page.monthPage.metricCards, "Actual spend") - planned[month];
  }
  // M-11 (2025-06) keeps no plan at all, so it opens in the Simple view.
  assert.equal(planned["2025-06"], 0);
  const overMonths = Object.entries(overBy).filter(([month, value]) => planned[month] > 0 && value > 0).map(([month]) => month);
  // M-9 (family gifts) and M-6 (Mochi's vet) a little over; M-2 the aircon and sofa.
  assert.deepEqual(overMonths, ["2025-08", "2025-11", "2026-03"]);
  assert.ok(overBy["2025-08"] > 10_000 && overBy["2025-08"] < 40_000, `M-9 over by ${overBy["2025-08"]}`);
  assert.ok(overBy["2025-11"] > 10_000 && overBy["2025-11"] < 40_000, `M-6 over by ${overBy["2025-11"]}`);
  assert.ok(overBy["2026-03"] > 350_000, `M-2 over by ${overBy["2026-03"]}`);
  // The Japan month (M-5) was budgeted: within $100 of its plan.
  assert.ok(Math.abs(overBy["2025-12"]) < 10_000, `Japan ${overBy["2025-12"]}`);

  const march = await get(api, "/api/month-page?view=household&month=2026-03&scope=direct_plus_shared");
  assert.equal(card(march.monthPage.metricCards, "Planned spend"), 693_644);
  assert.equal(card(march.monthPage.metricCards, "Actual spend"), 813_467);
  assert.equal(card(march.monthPage.metricCards, "Savings target"), 180_000);
  assert.match(march.monthPage.monthNote, /aircon/);
  const planned_items = march.monthPage.planSections.find((section) => section.key === "planned_items").rows;
  const hdb = planned_items.find((row) => row.label === "HDB loan");
  assert.equal(hdb.actualMinor, 62_000, "the HDB loan row is linked to its GIRO entry");
  // The investment lines carry no bill date, so nothing asks to link them
  // to a payment (the transfers count as invested on their own).
  assert.deepEqual(
    planned_items.filter((row) => row.categoryName === "Investments").map((row) => [row.label, row.plannedMinor, row.planDate ?? null]),
    [["Endowus monthly", 60_000, null], ["StashAway monthly", 40_000, null]]
  );
  // Both earn a salary: each income row shows only its own person's pay,
  // on Household too.
  assert.deepEqual(
    march.monthPage.incomeRows.map((row) => [row.label, row.plannedMinor, row.actualMinor]),
    [["Ethan salary", 568_000, 568_000], ["Serene salary", 438_000, 438_000]]
  );
  // Money moved into investments, less the StashAway withdrawal for the sofa.
  assert.deepEqual(march.monthPage.investmentMoves, { intoMinor: 100_000, outOfMinor: 200_000 });

  // December: both get a 13th-month AWS, planned as income.
  const december = await get(api, "/api/month-page?view=household&month=2025-12&scope=direct_plus_shared");
  assert.deepEqual(
    december.monthPage.incomeRows.filter((row) => row.categoryName === "Extra Income").map((row) => [row.plannedMinor, row.actualMinor]),
    [[568_000, 568_000], [438_000, 438_000]]
  );
});

test("person views: Direct, Shared and Direct + Shared give different totals that add up", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  const spend = {};
  for (const view of [ETHAN, SERENE]) {
    for (const scope of SCOPES) {
      const page = await get(api, `/api/month-page?view=${view}&month=2026-03&scope=${scope}`);
      spend[`${view}:${scope}`] = card(page.monthPage.metricCards, "Actual spend");
    }
  }
  const household = card((await get(api, "/api/month-page?view=household&month=2026-03&scope=direct_plus_shared")).monthPage.metricCards, "Actual spend");
  assert.deepEqual(spend, {
    // Ethan's own card and bank spend; Serene's own cards and bank.
    "person-ethan:direct": 121_114,
    // Half of the aircon (1,340.00), the sofa (795.00), SP Group, the
    // broadband and three dinners; the odd cents go to Serene.
    "person-ethan:shared": 237_828,
    "person-ethan:direct_plus_shared": 358_942,
    "person-serene:direct": 95_163,
    "person-serene:shared": 237_829,
    "person-serene:direct_plus_shared": 332_992
  });
  for (const view of [ETHAN, SERENE]) {
    assert.equal(spend[`${view}:direct`] + spend[`${view}:shared`], spend[`${view}:direct_plus_shared`]);
  }
  // The joint account's costs belong to the household only.
  const [{ joint }] = await rows(db, "SELECT SUM(amount_minor) AS joint FROM transactions WHERE account_id = 'acct-joint-posb' AND entry_type = 'expense' AND transaction_date LIKE '2026-03-%'");
  assert.equal(household, spend[`${ETHAN}:direct_plus_shared`] + spend[`${SERENE}:direct_plus_shared`] + joint);
});

test("stored month totals equal their entries for every month and scope", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  for (const month of MONTHS) {
    const stored = Object.fromEntries((await snapshotTotals(db, month)).map((row) => [row.person_scope, row]));
    assert.deepEqual(Object.keys(stored).sort(), ["household", ETHAN, SERENE].sort(), `${month} has a snapshot per scope`);
    for (const view of ["household", ETHAN, SERENE]) {
      const page = await get(api, `/api/month-page?view=${view}&month=${month}&scope=direct_plus_shared`);
      assert.equal(stored[view].total_expense_minor, card(page.monthPage.metricCards, "Actual spend"), `${month} ${view} spend`);
      assert.equal(stored[view].estimated_expense_minor, card(page.monthPage.metricCards, "Planned spend"), `${month} ${view} plan`);
      const plannedIncome = page.monthPage.incomeRows.reduce((sum, row) => sum + row.plannedMinor, 0);
      assert.equal(stored[view].total_income_minor, plannedIncome, `${month} ${view} income`);
    }
  }
});

test("transfers: card bills, contributions and settle-ups are matched pairs; the SRS and CPF top-ups are unresolved", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  const groups = await rows(db, `
    SELECT transfer_group_id, COUNT(*) AS size, SUM(CASE WHEN transfer_direction = 'in' THEN amount_minor ELSE -amount_minor END) AS net,
      COUNT(DISTINCT account_id) AS accounts, MIN(transaction_date) = MAX(transaction_date) AS same_day
    FROM transactions WHERE transfer_group_id IS NOT NULL GROUP BY transfer_group_id
  `);
  assert.equal(groups.length, 141);
  assert.ok(groups.every((group) => group.size === 2 && group.net === 0 && group.accounts === 2 && group.same_day === 1));

  const settings = await get(api, "/api/settings-page?view=household");
  assert.deepEqual(
    settings.settingsPage.unresolvedTransfers.map((entry) => [entry.description, entry.amountMinor, entry.accountName]),
    // The SRS and CPF accounts are not tracked here, so each top-up (the
    // Tax reliefs card's demo data) has no other half.
    [
      ["FAST TRANSFER TO SRS A/C XXXX-0000", 100_000, "UOB One Account"],
      ["CPF BOARD CASH TOP-UP", 400_000, "UOB One Account"],
      ["SRS CONTRIBUTION OCBC", 600_000, "OCBC 360 Account"],
      ["CPF BOARD CASH TOP-UP", 800_000, "OCBC 360 Account"]
    ]
  );
  const entries = await get(api, "/api/entries-page?view=household&month=2026-04");
  const bill = entries.monthPage.entries.find((entry) => entry.description === "PAYMENT RECEIVED - THANK YOU");
  assert.ok(bill.linkedTransfer, "a card bill payment shows its matched other half");
});

test("statements: every account reconciled except the OCBC card, off by $42.80 with its next statement due", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  const settings = await get(api, "/api/settings-page?view=household");
  const accounts = Object.fromEntries(settings.settingsPage.accounts.map((account) => [account.name, account]));
  assert.deepEqual(
    Object.fromEntries(Object.entries(accounts).map(([name, account]) => [name, [account.reconciliationStatus, account.latestCheckpointMonth, account.latestCheckpointDeltaMinor, account.unresolvedTransferCount]])),
    {
      "Citi Rewards Card": ["matched", "2026-04", 0, 0],
      "DBS Live Fresh Card": ["matched", "2026-04", 0, 0],
      "Endowus Core Portfolio": ["matched", "2026-04", 0, 0],
      "IBKR Brokerage": ["matched", "2026-04", 0, 0],
      "OCBC 360 Account": ["matched", "2026-04", 0, 2],
      "OCBC 365 Card": ["mismatch", "2026-03", 4_280, 0],
      "POSB Joint Account": ["matched", "2026-04", 0, 0],
      "StashAway General Investing": ["matched", "2026-04", 0, 0],
      "UOB Lady's Card": ["matched", "2026-04", 0, 0],
      "UOB One Account": ["matched", "2026-04", 0, 2],
      "iFAST Wrap Account": ["matched", "2026-04", 0, 0]
    }
  );
  // Every older checkpoint reconciles too.
  for (const account of Object.values(accounts)) {
    const offBy = account.checkpointHistory.filter((item) => item.deltaMinor !== 0).map((item) => item.month);
    assert.deepEqual(offBy, account.name === "OCBC 365 Card" ? ["2026-03"] : [], account.name);
  }
  assert.deepEqual(
    settings.settingsPage.reconciliationExceptions.map((item) => [item.accountName, item.checkpointMonth, item.kind, item.status]),
    [["OCBC 365 Card", "2026-03", "missing_bank_row", "open"]]
  );

  const imports = await get(api, "/api/imports-page");
  const recent = imports.importsPage.recentImports;
  // 71 files plus six monthly statements each for iFAST and StashAway, which
  // save what the account was worth.
  assert.equal(recent.length, 83);
  assert.equal(recent.filter((item) => item.sourceType === "pdf" && item.statementCertificateStatus === "certified").length, 28);
  assert.deepEqual(recent.filter((item) => item.statementCertificateStatus === "exception").map((item) => item.sourceLabel), ["ocbc-365-statement-2026-03"]);
  assert.deepEqual(recent.filter((item) => item.status === "rolled_back").map((item) => item.transactionCount), [0]);
  // Only the newest bank or card statement per account can be rolled back.
  // Investment statements are outside the statement chain, so any of them can.
  const worthStatement = (item) => /^(ifast|stashaway)-statement-/.test(item.sourceLabel);
  assert.equal(recent.filter((item) => item.sourceType === "pdf" && !worthStatement(item) && !item.rollbackProtected).length, 5);
  assert.equal(recent.filter((item) => worthStatement(item) && !item.rollbackProtected).length, 12);
  assert.equal(imports.importsPage.pendingSplitMatchCount, 1);

  // Imported rows are traceable to their batch; the three certification
  // states all appear.
  const states = await rows(db, `
    SELECT bank_certification_status AS status, import_id IS NULL AS manual, COUNT(*) AS count
    FROM transactions GROUP BY status, manual ORDER BY status, manual
  `);
  assert.deepEqual(states.map((row) => [row.status, row.manual]), [["provisional", 0], ["provisional", 1], ["statement_certified", 0]]);
  const [{ orphans }] = await rows(db, "SELECT COUNT(*) AS orphans FROM transactions WHERE import_id IS NOT NULL AND import_row_id NOT IN (SELECT id FROM import_rows WHERE import_rows.import_id = transactions.import_id)");
  assert.equal(orphans, 0);
});

test("splits: a JPY trip with home shares, settled batches, one simplification and one archived duplicate", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  const household = (await get(api, "/api/splits-page?view=household&month=2026-05")).splitsPage;
  const groups = Object.fromEntries(household.groups.map((group) => [group.name, group]));
  assert.equal(groups["Japan trip"].currency, "JPY");
  assert.equal(groups["Japan trip"].isDefault, true, "Splits opens on the trip");
  assert.equal(groups["Non-group expenses"].entryCount, 0);

  // Both people see the same balance from opposite sides.
  const ethan = Object.fromEntries((await get(api, "/api/splits-page?view=person-ethan&month=2026-05")).splitsPage.groups.map((group) => [group.name, group.balanceMinor]));
  const serene = Object.fromEntries((await get(api, "/api/splits-page?view=person-serene&month=2026-05")).splitsPage.groups.map((group) => [group.name, group.balanceMinor]));
  for (const name of Object.keys(ethan)) {
    assert.equal(ethan[name] + serene[name], 0, `${name} nets to zero`);
  }
  // ¥46,730 owed after the trip, ¥20,000 handed over in cash.
  assert.equal(Math.abs(ethan["Japan trip"]), 2_673_000);

  const [{ unbalanced }] = await rows(db, `
    SELECT COUNT(*) AS unbalanced FROM split_expenses
    WHERE total_amount_minor <> (SELECT SUM(amount_minor) FROM split_expense_shares WHERE split_expense_id = split_expenses.id)
  `);
  assert.equal(unbalanced, 0);

  // A card-paid travel split shows each person's share in SGD on the entry.
  const december = await get(api, "/api/entries-page?view=person-ethan&month=2025-12");
  const hotel = december.monthPage.entries.find((entry) => entry.description === "AGODA.COM HOTEL TOKYO JP");
  assert.equal(hotel.linkedSplitGroupName, "Japan trip");
  assert.deepEqual(hotel.linkedSplitShares.map((share) => share.amountMinor), [76_440, 76_440]);
  assert.equal(hotel.amountMinor, 76_440);

  // Two settled Home & Bills batches, each closed by the settle-up that paid it.
  const closed = await rows(db, `
    SELECT split_batches.id, split_batches.closed_on, split_settlements.settlement_date, split_settlements.amount_minor,
      (SELECT COUNT(*) FROM split_expenses WHERE split_batch_id = split_batches.id) AS expenses
    FROM split_batches INNER JOIN split_settlements ON split_settlements.split_batch_id = split_batches.id
    WHERE split_batches.closed_on IS NOT NULL ORDER BY split_batches.closed_on
  `);
  assert.deepEqual(closed.map((row) => [row.closed_on, row.settlement_date === row.closed_on, row.amount_minor, row.expenses]), [
    ["2025-07-28", true, 67_204, 22],
    ["2026-01-28", true, 42_898, 18]
  ]);

  assert.deepEqual(household.settlementCheckpoints.map((item) => [item.status, item.currency, item.fromPersonName, item.toPersonName, item.amountMinor, item.includedRecordCount]), [
    ["open", "SGD", "Serene", "Ethan", 78_127, 28]
  ]);
  assert.deepEqual(household.activityHistory.map((item) => [item.action, item.recordKind, item.description]), [
    ["deleted", "expense", "Haidilao Vivocity (entered twice)"]
  ]);
  assert.deepEqual(household.matches.map((item) => [item.splitDescription, item.transactionDescription, item.amountDeltaMinor]), [
    ["Jumbo Seafood dinner", "JUMBO SEAFOOD RIVERSIDE", 0]
  ]);
});

test("entries carry notes, a refund and all three bank certification labels", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  const [{ notes }] = await rows(db, "SELECT COUNT(*) AS notes FROM transactions WHERE note IS NOT NULL");
  assert.ok(notes >= 15, `entry notes: ${notes}`);
  const march = await get(api, "/api/entries-page?view=household&month=2026-03");
  const aircon = march.monthPage.entries.find((entry) => entry.description === "COURTS MEGASTORE TAMPINES");
  assert.match(aircon.note, /aircon/);
  assert.equal(aircon.bankCertificationStatus, "statement_certified");
  assert.equal(aircon.linkedSplitGroupName, "Home & Bills");

  // Last month is statement certified; this month comes from current
  // activity files plus today's hand-typed entry.
  const april = await get(api, "/api/entries-page?view=household&month=2026-04");
  const may = await get(api, `/api/entries-page?view=household&month=${SEED_MONTH}`);
  const labels = (page) => [...new Set(page.monthPage.entries.map((entry) => entry.bankCertificationStatus))].sort();
  assert.deepEqual(labels(april), ["import_provisional", "statement_certified"]);
  assert.deepEqual(labels(may), ["import_provisional", "manual_provisional"]);
  const manual = may.monthPage.entries.filter((entry) => entry.bankCertificationStatus === "manual_provisional");
  assert.ok(manual.some((entry) => entry.description === "TIONG BAHRU HAWKER CENTRE" && entry.date === "2026-05-31"));
  // Both of this month's hand-saved entries came from the Apple Pay Shortcut.
  assert.deepEqual(manual.filter((entry) => entry.addedBy).map((entry) => [entry.description, entry.addedBy]).sort(), [
    ["COLD STORAGE TAMPINES 1", "apple_pay_shortcut"],
    ["TIONG BAHRU HAWKER CENTRE", "apple_pay_shortcut"]
  ]);

  const january = await get(api, "/api/entries-page?view=household&month=2026-01");
  const refund = january.monthPage.entries.find((entry) => entry.description === "UNIQLO BUGIS REFUND");
  assert.equal(refund.entryType, "income");
  assert.equal(refund.offsetsCategory, true);
});

test("categories and rules: two custom categories, the household's own rules and a pending suggestion", async (t) => {
  const { api } = await openSeededDatabase(t, showcase);
  const settings = await get(api, "/api/settings-page?view=household");
  const custom = settings.settingsPage.categoryMatchRules.filter((rule) => rule.id.startsWith("catrule-showcase-"));
  assert.deepEqual(custom.map((rule) => [rule.pattern, rule.categoryName]).sort(), [
    ["HARBOURLINE LOGISTICS", "Salary"],
    ["KITE & CO", "Freelance Income"],
    ["LUMEN STUDIO", "Salary"],
    ["PET LOVERS CENTRE", "Pet Care"],
    ["SHENG SIONG", "Groceries"],
    ["SINGTEL", "Bills"],
    ["TAMPINES TOWN COUNCIL", "Bills"]
  ]);
  assert.deepEqual(settings.settingsPage.categoryMatchRuleSuggestions.map((item) => [item.pattern, item.categoryName]), [["YA KUN", "Food & Drinks"]]);
  const reference = await get(api, "/api/reference-data");
  const names = reference.categories.map((category) => category.name);
  assert.ok(names.includes("Freelance Income") && names.includes("Pet Care"));
});

test("the showcase reseed stays well inside D1's per-invocation and per-statement limits", async (t) => {
  const { db } = await openSeededDatabase(t, defaults);
  const usage = { queries: 0, batches: [], maxBindings: 0, maxSqlBytes: 0 };
  const encoder = new TextEncoder();
  const counting = new Proxy(db, {
    get(target, property) {
      if (property === "prepare") {
        return (sql) => {
          usage.queries += 1;
          usage.maxSqlBytes = Math.max(usage.maxSqlBytes, encoder.encode(sql).length);
          const statement = target.prepare(sql);
          return new Proxy(statement, {
            get(inner, key) {
              if (key === "bind") {
                return (...values) => {
                  usage.maxBindings = Math.max(usage.maxBindings, values.length);
                  return inner.bind(...values);
                };
              }
              const value = Reflect.get(inner, key);
              return typeof value === "function" ? value.bind(inner) : value;
            }
          });
        };
      }
      if (property === "batch") {
        return (statements) => {
          usage.batches.push(statements.length);
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  await reseedShowcaseData(counting, { seedMonth: SEED_MONTH });
  t.diagnostic(`queries ${usage.queries}, batches ${usage.batches.join("/")}, max bindings ${usage.maxBindings}, max statement bytes ${usage.maxSqlBytes}`);
  assert.ok(usage.queries < 500, `queries ${usage.queries}`);
  assert.ok(usage.batches[usage.batches.length - 2] < 150, `seed batch ${usage.batches.join(",")}`);
  assert.ok(usage.maxBindings <= 100, `bindings ${usage.maxBindings}`);
  assert.ok(usage.maxSqlBytes <= 100_000, `statement bytes ${usage.maxSqlBytes}`);
});

test("without DEMO_DATASET the default demo seed is produced and no dataset is recorded", async (t) => {
  const { api, db } = await openSeededDatabase(t, defaults);
  const settings = await demoSettingsJson(db);
  assert.equal("dataset" in settings, false);
  assert.deepEqual((await rows(db, "SELECT id FROM people ORDER BY created_at")).map((row) => row.id), ["person-tim", "person-joyce"]);
  const reseed = await api("/api/demo/reseed", {});
  assert.equal(reseed.status, 200);
  assert.equal("dataset" in reseed.payload.demo, false);
  // Any other value is the default seed too.
  const other = await reseedDemoSettings(db, SEED_MONTH, "something-else");
  assert.equal("dataset" in other, false);
  assert.equal((await rows(db, "SELECT COUNT(*) AS count FROM people WHERE id = 'person-ethan'"))[0].count, 0);
});

test("a cold start over showcase data inserts no default-seed rows", async (t) => {
  const { db } = await openSeededDatabase(t, showcase);
  const before = await dumpDatabase(db);
  invalidateAppDataCache();
  try {
    const demo = await ensureAppData(db);
    assert.equal(demo.dataset, "showcase");
    assertSameDatabase(await dumpDatabase(db), before);
  } finally {
    invalidateAppDataCache();
  }
});

test("a cold start over a showcase database missing its rows reseeds the showcase, not the default", async (t) => {
  const { db } = await openSeededDatabase(t, showcase);
  await db.batch([
    db.prepare("DELETE FROM monthly_plan_entry_links"),
    db.prepare("DELETE FROM monthly_plan_rows"),
    db.prepare("DELETE FROM monthly_snapshots")
  ]);
  invalidateAppDataCache();
  try {
    await ensureAppData(db);
  } finally {
    invalidateAppDataCache();
  }
  assert.deepEqual((await rows(db, "SELECT id FROM people ORDER BY created_at")).map((row) => row.id), [ETHAN, SERENE]);
  const [{ count }] = await rows(db, "SELECT COUNT(*) AS count FROM transactions WHERE id LIKE 'txn-%'");
  assert.equal(count, 0, "no default-seed entries");
  const [{ income }] = await rows(db, "SELECT COUNT(*) AS income FROM monthly_plan_rows WHERE section_key = 'income'");
  assert.ok(income >= 34);
});

test("Splits lists Usually shared in the showcase: Serene's FairPrice top-ups of the last three months", async (t) => {
  const { db } = await openSeededDatabase(t, showcase);
  const { groups, entryCount, shopCount } = await buildUsuallySharedDto(db, { today: "2026-05-31" });
  const group = groups.find((item) => item.shopName === "NTUC FAIRPRICE TAMPINES");
  assert.ok(group, JSON.stringify(groups.map((item) => item.shopName)));
  assert.equal(group.ownerName, "Serene");
  assert.equal(group.otherPersonName, "Ethan");
  assert.equal(group.groupName, "Home & Bills");
  assert.equal(group.basisPoints, 5000);
  assert.equal(group.matchedBy, "description");
  assert.deepEqual(group.entries.map((entry) => entry.date.slice(0, 7)), ["2026-05", "2026-04", "2026-03"]);
  assert.ok(group.evidenceCount >= 8, `evidence ${group.evidenceCount}`);
  assert.ok(entryCount >= 3 && shopCount >= 1);
});

// Regression (Ask audit 2026-11-17): after a visitor saved and undid an
// entry through Ask, its learned habit (and any Apple Pay tap or sent file
// waiting) still named the household, so the showcase's DELETE FROM
// households failed on a foreign key and Reset failed every time after.
test("the showcase reseeds after Ask learned a habit and a tap and a file were waiting", async (t) => {
  const { api, db } = await openSeededDatabase(t, showcase);
  const [{ id: householdId }] = await rows(db, "SELECT id FROM households LIMIT 1");
  await db.batch([
    db.prepare("INSERT INTO ask_habits (household_id, kind, key, value_json, times_confirmed, last_used, source) VALUES (?, 'category', 'koufu', '{}', 1, '2026-05-30', 'entry')").bind(householdId),
    db.prepare("INSERT INTO waiting_taps (id, household_id, request_id, person_id, account_id, tap_date, received_at) VALUES ('tap-1', ?, 'req-1', ?, 'acct', '2026-05-30', '2026-05-30T10:00:00Z')").bind(householdId, ETHAN),
    db.prepare("INSERT INTO waiting_files (id, household_id, file_name, file_kind, content_type, size_bytes, sha256, chunk_count, arrived_via, received_at, expires_at) VALUES ('wf-1', ?, 'a.csv', 'csv', 'text/csv', 1, 'abc', 0, 'share', '2026-05-30', '2026-06-29')").bind(householdId),
    db.prepare("INSERT INTO app_settings (key, value_json) VALUES ('ask_handles_safe_things', 'false') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json")
  ]);
  const reseed = await api("/api/demo/reseed", {});
  assert.equal(reseed.status, 200, JSON.stringify(reseed.payload).slice(0, 400));
  assert.equal(reseed.payload.demo.dataset, "showcase");
  for (const table of ["ask_habits", "waiting_taps", "waiting_files"]) {
    const [{ count }] = await rows(db, `SELECT COUNT(*) AS count FROM ${table}`);
    assert.equal(count, 0, `${table} cleared with the household it named`);
  }
  // A second reset still works.
  assert.equal((await api("/api/demo/reseed", {})).status, 200);
});

test("a failed showcase reseed leaves the previous data untouched", async (t) => {
  const { db } = await openSeededDatabase(t, defaults);
  const before = await dumpDatabase(db);
  const { db: failing, state } = failingStatement(db, /INSERT INTO split_expenses/);
  await assert.rejects(() => reseedDemoSettings(failing, SEED_MONTH, "showcase"));
  assert.equal(state.fired, true);
  assertSameDatabase(await dumpDatabase(db), before);
});

// Miles and cashback on the demo (DOMAIN.md "Card reward rule"): the
// showcase cards match their usual rules, a bonus cap is part used (UOB
// Lady's food), a cashback card has a minimum still to reach (a notice), and
// the look-back over the last 3 months finds miles to gain. No showcase
// purchase is made just to use a cap up: that would change the plan stories.
test("Miles and cashback shows caps used, a notice and a look-back line on the showcase", async (t) => {
  const { db } = await openSeededDatabase(t, showcase);
  const [last] = await rows(db, "SELECT MAX(transaction_date) AS date FROM transactions");
  const answer = await buildCardRewardsDto(db, "household", last.date);
  assert.equal(answer.suggestFrom, "household");
  assert.equal(answer.notSetUp, 0);
  const [picture] = answer.people;
  assert.equal(picture.personId, "household");
  assert.deepEqual(picture.cards.map((item) => item.name).sort(), ["Citi Rewards Card", "DBS Live Fresh Card", "OCBC 365 Card", "UOB Lady's Card"]);
  const ladys = picture.cards.find((item) => item.name === "UOB Lady's Card");
  assert.ok(ladys.bonuses[0].usedMinor > 0 && ladys.bonuses[0].roomMinor > 0, "a cap part used");
  assert.ok(ladys.earned > 0);
  assert.ok(picture.notices.length >= 1, picture.notices.map((notice) => notice.kind).join());
  const miles = picture.lookingBack.find((item) => item.unit === "miles");
  assert.ok(miles.gain > 0 && miles.changes.length >= 1 && miles.changes.length <= 3);
  assert.ok(picture.cards.some((item) => item.unit === "cashback"));
  // A person's view shows that person alone (their cards, any household card may be suggested).
  const own = await buildCardRewardsDto(db, "person-serene", last.date);
  assert.deepEqual(own.people.map((person) => person.personId), ["person-serene"]);
});
