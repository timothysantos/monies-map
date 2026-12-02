// The scale tests' CPU check (tests/support/cpu-budget.mjs): checked on a
// calm machine, skipped only when the machine is overloaded, forced by
// CPU_BUDGET_STRICT.
import assert from "node:assert/strict";
import test from "node:test";

import { cpuBudgetApplies } from "./support/cpu-budget.mjs";

test("a calm machine checks the CPU budget", () => {
  assert.equal(cpuBudgetApplies(0.4, false), true);
  assert.equal(cpuBudgetApplies(1.5, false), true);
});

test("an overloaded machine skips it unless strict", () => {
  assert.equal(cpuBudgetApplies(1.6, false), false);
  assert.equal(cpuBudgetApplies(6, false), false);
  assert.equal(cpuBudgetApplies(6, true), true);
});
