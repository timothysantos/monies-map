// GET /api/month-plan/spend and POST /api/month-plan/funding through the real
// Worker and a real local D1 seeded with the demo household (DOMAIN.md "Month
// Spend Plan"). The read writes nothing and counts only this household's
// rows; the funding save checks a chosen basis against what the server
// works out, refuses anything else, and a missing funding table reads as
// "nothing chosen".
import assert from "node:assert/strict";
import test from "node:test";

import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";
import { addMonths } from "../src/domain/money-signals/format.ts";
import { assertSameDatabase, createEntry, createSeededTemplate, dumpDatabase, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const today = todayInAppTimeZone();
const thisMonth = today.slice(0, 7);
const lastMonth = addMonths(thisMonth, -1);

// Tim is paid on the 25th, Joyce on the 3rd, each of the 4 months before this one.
async function seedSalaries(api) {
  for (const offset of [-4, -3, -2, -1]) {
    const month = addMonths(thisMonth, offset);
    await createEntry(api, { date: `${month}-25`, description: "SALARY HARBOURLINE LOGISTICS PTE LTD", entryType: "income", categoryName: "Salary", amountMinor: 600_000 });
    await createEntry(api, { date: `${month}-03`, description: "GIRO SALA LUMEN STUDIO", entryType: "income", categoryName: "Salary", amountMinor: 400_000, accountName: "UOB Lady's", ownerName: "Joyce" });
  }
}

async function plan(api, view = "household", month = thisMonth) {
  const { status, payload } = await api(`/api/month-plan/spend?view=${view}&month=${month}&scope=direct_plus_shared`);
  assert.equal(status, 200, JSON.stringify(payload));
  return payload;
}

test("the plan read finds each person's salary, offers the funding options and writes nothing", async (t) => {
  const { api, db, fetch } = await openSeededDatabase(t, template);
  await seedSalaries(api);
  const before = await dumpDatabase(db);
  const household = await plan(api);
  assertSameDatabase(await dumpDatabase(db), before);

  assert.equal(household.month, thisMonth);
  assert.equal(household.today, today);
  assert.equal(household.fundingOptions.fundedBy, lastMonth);
  const people = Object.fromEntries(household.fundingOptions.salaries.people.map((person) => [person.name, person]));
  assert.deepEqual([people.Tim.status, people.Tim.amountMinor, people.Tim.date, people.Tim.matchedLastThree], ["arrived", 600_000, `${lastMonth}-25`, true]);
  assert.deepEqual([people.Joyce.status, people.Joyce.amountMinor, people.Joyce.date, people.Joyce.matchedLastThree], ["arrived", 400_000, `${lastMonth}-03`, true]);
  assert.equal(household.fundingOptions.salaries.amountMinor, 1_000_000);
  assert.deepEqual(household.fundingOptions.lastMonth, { amountMinor: 1_000_000, month: lastMonth });
  assert.equal(household.fundingOptions.usual.amountMinor, 1_000_000);
  assert.equal(household.clock.stage, "current");
  assert.equal(household.clock.daysLeft, household.clock.daysInMonth - Number(today.slice(8, 10)) + 1);
  // The month in progress carries the pace (pace-facts.ts) and the cash timing slot.
  assert.equal(household.pace.month, thisMonth);
  assert.ok("cashTiming" in household);

  // A person's view: only their own salary.
  const tim = await plan(api, "person-tim");
  assert.deepEqual(tim.fundingOptions.salaries.people.map((person) => person.name), ["Tim"]);
  assert.equal(tim.fundingOptions.salaries.amountMinor, 600_000);

  // Last month has ended: no pace, no cash timing, no per-day amount.
  const ended = await plan(api, "household", lastMonth);
  assert.equal(ended.pace, null);
  assert.equal(ended.cashTiming, null);
  assert.equal(ended.clock.stage, "past");

  const post = await fetch(`/api/month-plan/spend?month=${thisMonth}`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET");
});

test("a bad month, or one more than a month ahead, is refused", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  for (const month of ["2026-13", "december", addMonths(thisMonth, 2)]) {
    const { status, payload } = await api(`/api/month-plan/spend?view=household&month=${month}`);
    assert.equal(status, 400, month);
    assert.equal(payload.ok, false);
  }
  // Next month can be planned ahead.
  const next = await plan(api, "household", addMonths(thisMonth, 1));
  assert.equal(next.clock.stage, "future");
  assert.equal(next.fundingOptions.fundedBy, thisMonth);
  assert.equal(next.fundingOptions.lastMonth, null, "this month has not ended");
});

test("a typed amount funds the month for its view; left to spend is it less what is set aside", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const { status, payload } = await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 520_000 });
  assert.equal(status, 200, JSON.stringify(payload));
  assert.deepEqual(payload.funding, { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 520_000 });

  const household = await plan(api);
  assert.deepEqual(household.funding, { source: "typed", amountMinor: 520_000 });
  assert.equal(household.leftToSpendMinor, 520_000 - household.setAside.totalMinor);
  assert.equal(household.rails.planMinor, household.leftToSpendMinor);
  const [audit] = await rows(db, "SELECT entity_id, detail FROM audit_events WHERE action = 'month_plan_funding_set'");
  assert.equal(audit.entity_id, `${thisMonth}:household`);

  // Another view keeps its own funding.
  const tim = await plan(api, "person-tim");
  assert.notEqual(tim.funding?.source, "typed");

  // Choosing again replaces it: one row per month and view.
  await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 480_000 });
  assert.deepEqual((await plan(api)).funding, { source: "typed", amountMinor: 480_000 });
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM month_plan_funding")).at(0).n, 1);
});

test("a basis other than typed must carry the amount the server works out now", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await seedSalaries(api);
  const before = await dumpDatabase(db);
  const stale = await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "salaries", amountMinor: 999_900 });
  assert.equal(stale.status, 409);
  assert.equal(stale.payload.ok, false);
  assertSameDatabase(await dumpDatabase(db), before);

  const saved = await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "salaries", amountMinor: 1_000_000 });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  assert.deepEqual((await plan(api)).funding, { source: "salaries", amountMinor: 1_000_000 });

  // Next month's "last month" has not ended: nothing to go on.
  const early = await api("/api/month-plan/funding", { month: addMonths(thisMonth, 1), viewId: "household", basis: "last_month", amountMinor: 0 });
  assert.equal(early.status, 400);
});

test("the funding save refuses a bad basis, amount, month or view and writes nothing", async (t) => {
  const { api, db, fetch } = await openSeededDatabase(t, template);
  const before = await dumpDatabase(db);
  const cases = [
    { month: thisMonth, viewId: "household", basis: "guess", amountMinor: 100 },
    { month: thisMonth, viewId: "household", basis: "typed", amountMinor: -1 },
    { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 10.5 },
    { month: thisMonth, viewId: "household", basis: "typed", amountMinor: "100" },
    { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 1_000_000_001 },
    { month: "2026-13", viewId: "household", basis: "typed", amountMinor: 100 },
    { month: addMonths(thisMonth, 2), viewId: "household", basis: "typed", amountMinor: 100 },
    { month: thisMonth, viewId: "person-nobody", basis: "typed", amountMinor: 100 }
  ];
  for (const body of cases) {
    const { status, payload } = await api("/api/month-plan/funding", body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(payload.ok, false);
  }
  assert.equal((await fetch("/api/month-plan/funding")).status, 405);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("another household's funding and income are never read", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await seedSalaries(api);
  const mine = await plan(api);
  await db.prepare("INSERT INTO households (id, name, base_currency) VALUES ('household-other', 'Other', 'SGD')").run();
  await db.prepare("INSERT INTO month_plan_funding (household_id, year, month, view_id, basis, amount_minor) VALUES ('household-other', ?, ?, 'household', 'typed', 7777700)")
    .bind(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5, 7))).run();
  await db.prepare(`
    INSERT INTO transactions (id, household_id, account_id, transaction_date, description, amount_minor, currency, entry_type, category_id, owner_person_id)
    SELECT 'txn-other-salary', 'household-other', account_id, transaction_date, description, 9999900, currency, entry_type, category_id, owner_person_id
    FROM transactions WHERE household_id = 'household-1' AND description LIKE 'SALARY HARBOURLINE%' AND transaction_date LIKE ?
  `).bind(`${lastMonth}%`).run();
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE household_id = 'household-other'")).at(0).n, 1);

  const after = await plan(api);
  assert.deepEqual(after.funding, mine.funding);
  assert.notEqual(after.funding?.source, "typed");
  assert.deepEqual(after.fundingOptions, mine.fundingOptions);
});

test("with the funding table missing the read falls back to the plan's income rows and the save fails whole", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await seedSalaries(api);
  await db.prepare("DROP TABLE month_plan_funding").run();
  const household = await plan(api);
  assert.notEqual(household.funding?.source, "typed");
  assert.equal(household.fundingOptions.salaries.amountMinor, 1_000_000);

  const before = await dumpDatabase(db);
  const { status, payload } = await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 100_000 });
  assert.notEqual(status, 200);
  assert.equal(payload.ok, false);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("the saved funding keeps its scope: the stale check uses it, and another scope reads it as the amount saved", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await seedSalaries(api);
  const direct = (await api(`/api/month-plan/spend?view=person-tim&month=${thisMonth}&scope=direct`)).payload;
  const amount = direct.fundingOptions.salaries.amountMinor;
  assert.equal(amount, 600_000);
  // Tim's salary is his own: in the shared scope there is no salary to go on.
  const shared = await api("/api/month-plan/funding", { month: thisMonth, viewId: "person-tim", basis: "salaries", amountMinor: amount, scope: "shared" });
  assert.equal(shared.status, 400);
  const saved = await api("/api/month-plan/funding", { month: thisMonth, viewId: "person-tim", basis: "salaries", amountMinor: amount, scope: "direct" });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  assert.equal((await rows(db, "SELECT scope FROM month_plan_funding")).at(0).scope, "direct");
  assert.deepEqual((await api(`/api/month-plan/spend?view=person-tim&month=${thisMonth}&scope=direct`)).payload.funding, { source: "salaries", amountMinor: 600_000 });
  assert.deepEqual((await api(`/api/month-plan/spend?view=person-tim&month=${thisMonth}&scope=shared`)).payload.funding, { source: "typed", amountMinor: 600_000 });
});

test("saving funding with the table missing answers 503 in plain words", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await db.prepare("DROP TABLE month_plan_funding").run();
  const { status, payload } = await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 100_000 });
  assert.equal(status, 503);
  assert.equal(payload.ok, false);
  assert.match(payload.error, /can't be saved yet/);
});

test("an older funding table without the scope column still reads and saves", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await db.prepare("DROP TABLE month_plan_funding").run();
  await db.prepare(`CREATE TABLE month_plan_funding (household_id TEXT NOT NULL, year INTEGER NOT NULL, month INTEGER NOT NULL, view_id TEXT NOT NULL,
    basis TEXT NOT NULL, amount_minor INTEGER NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (household_id, year, month, view_id))`).run();
  const saved = await api("/api/month-plan/funding", { month: thisMonth, viewId: "household", basis: "typed", amountMinor: 250_000 });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  assert.deepEqual((await plan(api)).funding, { source: "typed", amountMinor: 250_000 });
});
