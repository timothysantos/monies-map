// What a month can spend (DOMAIN.md "Month Spend Plan"): saving the funding
// is all-or-nothing. The funding row and its audit event commit in one
// db.batch(); a failure on either leaves the database byte-for-byte as it
// was, including an earlier choice for the month (real local D1, demo
// household).
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";
import { saveMonthPlanFunding } from "../src/domain/app-repository-month-plan-funding.ts";
import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const month = todayInAppTimeZone().slice(0, 7);
const TYPED = { month, viewId: "household", basis: "typed", amountMinor: 450_000 };

for (const [name, pattern] of [["its audit event", /INSERT INTO audit_events/], ["the funding row", /INSERT INTO month_plan_funding/]]) {
  test(`a funding save that fails on ${name} keeps the earlier choice and writes nothing`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    await saveMonthPlanFunding(db, { ...TYPED, amountMinor: 300_000 });
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);

    await assert.rejects(saveMonthPlanFunding(faulty.db, TYPED), /injected_failure_missing_table/);

    assert.equal(faulty.state.fired, true);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}

test("a successful funding save commits the row and its audit event in one batch", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const batches = [];
  const counting = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return (statements) => {
          batches.push(statements.length);
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  await saveMonthPlanFunding(counting, TYPED);

  assert.deepEqual(batches, [2], "one batch: the funding row and the audit event");
  const [row] = await rows(db, "SELECT basis, amount_minor, view_id FROM month_plan_funding");
  assert.deepEqual({ ...row }, { basis: "typed", amount_minor: 450_000, view_id: "household" });
  assert.equal((await rows(db, "SELECT id FROM audit_events WHERE action = 'month_plan_funding_set'")).length, 1);
});
