// CPU-time budgets for the scale tests. Node's process.cpuUsage() counts the
// time this process spent on a core, and on an overloaded machine (other
// test runs or builds in parallel worktrees) cache and core contention
// inflate it three or four times, so the budget would fail with no change
// to the code. When the 1-minute load is above 1.5 per core the CPU check
// is reported and skipped; the round-trip, row and payload budgets beside
// it always run, and they are what catch a real regression (a read per row,
// a whole-table pull). CPU_BUDGET_STRICT=1 forces the check.
import assert from "node:assert/strict";
import os from "node:os";

const OVERLOADED_PER_CORE = 1.5;

export function machineLoadPerCore() {
  return os.loadavg()[0] / Math.max(1, os.availableParallelism?.() ?? os.cpus().length);
}

export function cpuBudgetApplies(load = machineLoadPerCore(), strict = process.env.CPU_BUDGET_STRICT === "1") {
  return strict || load <= OVERLOADED_PER_CORE;
}

export function assertCpuWithin(cpuMs, maxMs, label = "node CPU") {
  const load = machineLoadPerCore();
  if (!cpuBudgetApplies(load)) {
    console.log(`# ${label} ${cpuMs.toFixed(0)} ms (max ${maxMs}) not checked: machine load ${load.toFixed(1)} per core`);
    return;
  }
  assert.ok(cpuMs <= maxMs, `${label} ${cpuMs.toFixed(0)} ms (max ${maxMs})`);
}
