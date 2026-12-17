// Pages that start their month or view reads before the page context has
// checked the month and view (readAsRequested, src/domain/route-context.ts)
// must answer exactly as if they had waited: a view that is not a person
// here reads as the household, and a month with nothing in it reads as the
// latest tracked month.
import assert from "node:assert/strict";
import test from "node:test";

import { readAsRequested } from "../src/domain/route-context.ts";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";
import { seedSettledSplitHistory } from "./support/settled-split-history.mjs";

test("readAsRequested keeps the early read when the context settles on the requested value", async () => {
  const reads = [];
  const read = async (value) => {
    reads.push(value);
    return `rows for ${value}`;
  };
  assert.equal(await readAsRequested("2026-08", Promise.resolve("2026-08"), read), "rows for 2026-08");
  assert.deepEqual(reads, ["2026-08"]);
});

test("readAsRequested reads again with the settled value and drops the early read", async () => {
  const reads = [];
  const read = async (value) => {
    reads.push(value);
    return `rows for ${value}`;
  };
  assert.equal(await readAsRequested("person-nobody", Promise.resolve("household"), read), "rows for household");
  assert.deepEqual(reads, ["person-nobody", "household"]);
});

test("a failed early read that is dropped never surfaces; a failed read that is kept does", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const failsFirst = (value) => (value === "person-nobody" ? Promise.reject(new Error("early read failed")) : Promise.resolve(value));
    assert.equal(await readAsRequested("person-nobody", Promise.resolve("household"), failsFirst), "household");
    await assert.rejects(readAsRequested("household", Promise.resolve("household"), () => Promise.reject(new Error("read failed"))), /read failed/);
    // A context that fails fails the read, and the early read stays quiet.
    await assert.rejects(readAsRequested("household", Promise.reject(new Error("context failed")), () => Promise.reject(new Error("early"))), /context failed/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

test("Splits, Reminders and the skew candidates answer a fallback view or month as the page they fall back to", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  // Settled sections and group facts differ between the household and a
  // person, so a facts read kept for the wrong view would show.
  await seedSettledSplitHistory(db);
  const shell = (await api("/api/app-shell?view=household")).payload;
  const latest = shell.trackedMonths.at(-1);
  const person = shell.household.people.at(-1).id;
  const get = async (pathname) => {
    const { status, payload } = await api(pathname);
    assert.equal(status, 200, pathname);
    return payload;
  };

  const household = await get(`/api/splits-page?view=household&month=${latest}`);
  const personPage = await get(`/api/splits-page?view=${person}&month=${latest}`);
  assert.equal(household.viewId, "household");
  assert.ok(household.splitsPage.settledSections?.length, "the household has settled sections");
  // Negative: the person's view is a different page, so the comparison below can fail.
  assert.notDeepEqual(personPage.splitsPage, household.splitsPage);
  assert.deepEqual(await get(`/api/splits-page?view=person-nobody&month=${latest}`), household);
  assert.deepEqual(await get("/api/splits-page?view=household&month=1999-01"), household);
  assert.deepEqual(await get(`/api/splits-page?view=${person}&month=2099-12`), personPage);
  assert.equal(household.monthPage.month, latest);

  assert.deepEqual(await get("/api/reminders?view=person-nobody"), await get("/api/reminders?view=household"));

  const skew = await get(`/api/skew-candidates?view=household&month=${latest}&scope=direct_plus_shared`);
  assert.equal(skew.month, latest);
  assert.deepEqual(await get("/api/skew-candidates?view=person-nobody&month=1999-01&scope=direct_plus_shared"), skew);
});
