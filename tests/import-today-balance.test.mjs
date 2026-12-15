// "Today, against your bank app" in the Imports page's account check: the
// figure the person types is compared with the account's balance as of
// today, the way the bank app shows it (a card's amount owed is positive,
// as on its statement). Nothing is saved: the comparison is pure.
import assert from "node:assert/strict";
import test from "node:test";

const {
  buildEntriesSinceHref,
  compareTodayBalance,
  parseTypedBalance
} = await import("../src/client/import-today-balance-model.js");

test("a typed figure reads like the app's other money fields: commas, a minus, a dollar sign", () => {
  assert.equal(parseTypedBalance("1,284.60"), 128460);
  assert.equal(parseTypedBalance("$12,400"), 1240000);
  assert.equal(parseTypedBalance("S$ 35.2"), 3520);
  assert.equal(parseTypedBalance("-50.10"), -5010);
  assert.equal(parseTypedBalance("0"), 0);
});

test("negative: a field that does not read as money gives nothing to compare", () => {
  for (const text of ["", "   ", "abc", "-", ".", "1.2.3", "12abc", "1-2"]) {
    assert.equal(parseTypedBalance(text), null, `"${text}"`);
    assert.equal(compareTodayBalance({ kind: "bank", todayBalanceMinor: 1000, typedText: text }), null, `"${text}"`);
  }
  // And nothing when the app has no balance for today to compare with.
  assert.equal(compareTodayBalance({ kind: "bank", typedText: "10.00" }), null);
});

test("a bank account matches to the cent", () => {
  assert.deepEqual(compareTodayBalance({ kind: "bank", todayBalanceMinor: 1243520, typedText: "12,435.20" }), {
    matches: true,
    tone: "in",
    appBalanceMinor: 1243520,
    offByMinor: 0
  });
});

test("a bank account off by the pending amount says by how much, and the app's figure", () => {
  assert.deepEqual(compareTodayBalance({ kind: "bank", todayBalanceMinor: 1243520, typedText: "12,400.00" }), {
    matches: false,
    tone: "short",
    appBalanceMinor: 1243520,
    offByMinor: 3520
  });
});

test("negative: one cent off is off, either way", () => {
  assert.deepEqual(compareTodayBalance({ kind: "bank", todayBalanceMinor: 128460, typedText: "1,284.61" }), {
    matches: false, tone: "short", appBalanceMinor: 128460, offByMinor: 1
  });
  assert.deepEqual(compareTodayBalance({ kind: "credit_card", todayBalanceMinor: -128460, typedText: "1,284.59" }), {
    matches: false, tone: "short", appBalanceMinor: 128460, offByMinor: 1
  });
});

test("a card: the app keeps what is owed as minus, the bank app shows it as plus", () => {
  // $1,284.60 owed is -128460 inside the app; the person types 1,284.60.
  assert.deepEqual(compareTodayBalance({ kind: "credit_card", todayBalanceMinor: -128460, typedText: "1,284.60" }), {
    matches: true, tone: "in", appBalanceMinor: 128460, offByMinor: 0
  });
  // Typing the app's own internal sign is not a match on a card.
  assert.deepEqual(compareTodayBalance({ kind: "credit_card", todayBalanceMinor: -128460, typedText: "-1,284.60" }), {
    matches: false, tone: "short", appBalanceMinor: 128460, offByMinor: 256920
  });
  // A card in credit shows as minus in the bank app.
  assert.equal(compareTodayBalance({ kind: "credit_card", todayBalanceMinor: 5000, typedText: "-50" }).matches, true);
});

test("an account with no statement still compares: today's balance counts from its opening", () => {
  assert.deepEqual(compareTodayBalance({ kind: "bank", todayBalanceMinor: 0, typedText: "0.00" }), {
    matches: true, tone: "in", appBalanceMinor: 0, offByMinor: 0
  });
});

test("See entries since the statement opens Entries on that account, the day after the statement to today", () => {
  const href = buildEntriesSinceHref({ accountId: "acct-ocbc", sinceDate: "2026-11-30", today: "2026-12-15", viewId: "person-joyce" });
  const url = new URL(href, "https://example.test");
  assert.equal(url.pathname, "/entries");
  assert.equal(url.searchParams.get("view"), "person-joyce");
  assert.equal(url.searchParams.get("month"), "2026-12");
  assert.deepEqual(url.searchParams.getAll("entry_wallet"), ["acct-ocbc"]);
  assert.equal(url.searchParams.get("entry_day_from"), "2026-12-01");
  assert.equal(url.searchParams.get("entry_day_to"), "2026-12-15");
  assert.equal(url.searchParams.get("from_ask"), null);
});

test("negative: a statement that ends today has no entries since it, so no link", () => {
  assert.equal(buildEntriesSinceHref({ accountId: "a", sinceDate: "2026-12-15", today: "2026-12-15", viewId: "household" }), null);
  assert.equal(buildEntriesSinceHref({ accountId: "a", sinceDate: undefined, today: "2026-12-15", viewId: "household" }), null);
});
