// Which statements are missing, in the Imports page's account check: each of
// the seven lines in its case, the chip's tint, and nothing for an account
// that is up to date beyond when its next statement is expected, or for one
// with no statement saved. Today is 2 December 2026 in Singapore.
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

register("data:text/javascript," + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context); }"
));
globalThis.React = React;

const { ImportAccountCheck } = await import("../src/client/import-account-check.jsx");
const { describeStatementSchedule } = await import("../src/client/import-account-check-model.js");

const TODAY = "2026-12-02";
const h = React.createElement;

function check(overrides) {
  return {
    accountId: overrides.accountId,
    accountName: overrides.accountName,
    ownerLabel: "Alex",
    kind: "credit_card",
    balance: "matched",
    latestEntryDate: "2026-11-28",
    missingStatementMonths: [],
    ...overrides
  };
}

const everyday = check({ accountId: "everyday", accountName: "Everyday Account", kind: "bank", latestStatementMonth: "2026-11", latestStatementEndDate: "2026-11-30", expectedStatement: { month: "2026-12", on: "2027-01-03", state: "next" } });
const rewards = check({ accountId: "rewards", accountName: "Rewards Card", latestStatementMonth: "2026-10", latestStatementEndDate: "2026-11-04", missingStatementMonths: ["2026-09"], expectedStatement: { month: "2026-11", on: "2026-12-07", state: "next" } });
const cashback = check({ accountId: "cashback", accountName: "Cashback Card", latestStatementMonth: "2026-07", latestStatementEndDate: "2026-07-12", missingStatementMonths: ["2026-08", "2026-09", "2026-10", "2026-11"], expectedStatement: { month: "2026-11", on: "2026-11-15", state: "came_out" } });
const bills = check({ accountId: "bills", accountName: "Bills Account", kind: "bank", latestStatementMonth: "2026-10", latestStatementEndDate: "2026-10-31", expectedStatement: { month: "2026-11", on: "2026-12-03", state: "not_out_yet" } });
const fresh = check({ accountId: "fresh", accountName: "New Savings", kind: "bank", balance: "no_statement", missingStatementMonths: ["2026-11"] });

function rowOf(html, name) {
  const start = html.indexOf(name);
  const end = html.indexOf("</li>", start);
  return html.slice(start, end);
}

test("the list heading counts the missing statements, singular and plural, and says nothing when none are", () => {
  const html = renderToStaticMarkup(h(ImportAccountCheck, { checks: [everyday, rewards, cashback, bills, fresh], today: TODAY }));
  assert.match(html, /4 of 5 balanced · 5 statements missing</);
  assert.match(renderToStaticMarkup(h(ImportAccountCheck, { checks: [rewards], today: TODAY })), /1 of 1 balanced · 1 statement missing</);
  const clean = renderToStaticMarkup(h(ImportAccountCheck, { checks: [everyday, bills], today: TODAY }));
  assert.match(clean, /2 of 2 balanced<\/span>/);
  assert.doesNotMatch(clean, /missing/);
});

test("each account shows its own lines and chip", () => {
  const html = renderToStaticMarkup(h(ImportAccountCheck, { checks: [everyday, rewards, cashback, bills, fresh], today: TODAY }));

  const up = rowOf(html, "Everyday Account");
  assert.match(up, /<p class="is-when">Next statement around 3 Jan<\/p>/);
  assert.doesNotMatch(up, /lsd-chip|missing/, "an account that is up to date has no chip and no missing line");

  const gap = rowOf(html, "Rewards Card");
  assert.match(gap, /class="lsd-chip is-butter">1 missing</);
  assert.match(gap, /<p class="is-missing">September is missing, between the August and October statements.<\/p>/);
  assert.match(gap, /Next statement around 7 Dec/);

  const overdue = rowOf(html, "Cashback Card");
  assert.match(overdue, /class="lsd-chip is-rose">4 missing</);
  assert.match(overdue, /No statement since July: 4 missing, August to November./);
  assert.match(overdue, /<p class="is-when">The November one came out around 15 Nov<\/p>/);
  assert.doesNotMatch(overdue, /Next statement|Still to bring in/, "the overdue line replaces Still to bring in");

  const notOut = rowOf(html, "Bills Account");
  assert.match(notOut, /November&#x27;s statement is not out yet. Expected around 3 Dec/);
  assert.doesNotMatch(notOut, /lsd-chip|Still to bring in/, "a statement not out yet is not missing");

  // No statement saved: the old line, and no day is guessed.
  const none = rowOf(html, "New Savings");
  assert.match(none, /Still to bring in: Nov 2026 statement./);
  assert.doesNotMatch(none, /around|lsd-chip/);
});

test("two gap months are named, three or more are a run, one overdue month is named, and another year says its year", () => {
  const lines = (overrides) => describeStatementSchedule(check({ accountId: "x", accountName: "X", ...overrides }), TODAY).lines.map((line) => line.text);
  const next = { month: "2026-12", on: "2026-12-15", state: "next" };
  assert.deepEqual(lines({ latestStatementMonth: "2026-11", missingStatementMonths: ["2026-03", "2026-04"], expectedStatement: next })[0],
    "March and April are missing, between the February and May statements.");
  assert.deepEqual(lines({ latestStatementMonth: "2026-11", missingStatementMonths: ["2026-03", "2026-04", "2026-05", "2026-08"], expectedStatement: next }).slice(0, 2), [
    "March to May are missing, between the February and June statements.",
    "August is missing, between the July and September statements."
  ]);
  assert.deepEqual(lines({ latestStatementMonth: "2026-10", missingStatementMonths: ["2026-11"], expectedStatement: { month: "2026-11", on: "2026-11-15", state: "came_out" } }), [
    "No statement since October: November is missing.",
    "The November one came out around 15 Nov"
  ]);
  assert.deepEqual(lines({ latestStatementMonth: "2026-02", missingStatementMonths: ["2025-12"], expectedStatement: next })[0],
    "December 2025 is missing, between the November 2025 and January statements.");
});

test("hiding money changes none of the lines: they carry no amount", () => {
  const all = [everyday, rewards, cashback, bills].flatMap((item) => describeStatementSchedule(item, TODAY).lines.map((line) => line.text));
  for (const text of all) {
    assert.doesNotMatch(text, /\$|\d+\.\d\d/);
  }
});

// Friction fix 4: Account | Statement | Today, against your bank app.
test("each account says whether its statement adds up, apart from a field for today's balance", () => {
  const off = check({ accountId: "off", accountName: "Off Card", balance: "off", deltaMinor: -750, latestStatementMonth: "2026-11", latestStatementEndDate: "2026-11-12", todayBalanceMinor: -2750 });
  const old = check({ accountId: "old", accountName: "Old Account", kind: "bank", latestStatementMonth: "2025-12", latestStatementEndDate: "2025-12-31" });
  const html = renderToStaticMarkup(h(ImportAccountCheck, { checks: [everyday, off, old, fresh], today: TODAY }));

  assert.match(html, /<div class="import-account-check-head" aria-hidden="true"><span>Account<\/span><span>Statement<\/span><span>Today, against your bank app<\/span><\/div>/);
  assert.match(rowOf(html, "Everyday Account"), /class="import-account-check-statement money-in">✓ Adds up to 30 Nov</);
  assert.match(rowOf(html, "Off Card"), /class="import-account-check-statement money-short">Off by \$7.50</);
  assert.match(rowOf(html, "Old Account"), />✓ Adds up to 31 Dec 2025</, "another year says its year");
  assert.match(rowOf(html, "New Savings"), /class="import-account-check-statement is-none">No statement yet</);

  // Every account, with a statement or not, has the field, empty, with its hint.
  for (const name of ["Everyday Account", "Off Card", "Old Account", "New Savings"]) {
    const row = rowOf(html, name);
    assert.match(row, new RegExp(`<input class="import-today-balance-input" type="text" inputMode="decimal" autoComplete="off" placeholder="Type it" aria-label="${name}: what the bank app shows now" value=""/>`));
    assert.match(row, /<span class="import-today-balance-hint">what the bank app shows now<\/span>/);
    assert.doesNotMatch(row, /Matches|import-today-balance-chip|import-today-balance-why/, "nothing is compared before a figure is typed");
  }
  assert.match(html, /<p class="import-account-check-footnote">“Adds up” checks the statement period only. “Matches” checks today. Typing a figure changes none of your entries.<\/p>/);
  // The old columns are gone.
  assert.doesNotMatch(html, /Statement to |Entries up to |Nothing to compare yet/);
});
