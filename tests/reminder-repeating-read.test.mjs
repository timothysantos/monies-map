// The price change reminder's read of repeating charges
// (REPEATING_REMINDER_SQL, docs/audits/reminders.md): months only for the
// payees charged in the last 45 days (a price change shows no longer than
// that), every other description one bare row. It must raise exactly the
// price changes Summary's card shows as "went up" within those 45 days,
// including a payee whose statement line carries a reference number that
// changes every month, and never read a quiet payee's months.
import assert from "node:assert/strict";
import test from "node:test";

import { buildRepeatingChargesDto, findHouseholdRepeating, REPEATING_REMINDER_SQL, reminderRecentStart } from "../src/domain/pages/repeating-charges.ts";
import { seriesCharges } from "../src/domain/pages/reminders.ts";
import { priceChangeReminders } from "../src/domain/reminders/price-change-reminders.ts";
import { repeatingWindowStart } from "../src/domain/repeating-charges.ts";
import { addMonths, daysBetween } from "../src/domain/money-signals/format.ts";
import { createEntry, createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const today = "2026-10-20";
const monthsBack = (count) => Array.from({ length: count }, (_, index) => addMonths("2026-10", index - count + 1));

async function seedCharges(api) {
  // A premium whose bank line carries a new reference each month, up in October.
  for (const [index, month] of monthsBack(6).entries()) {
    await createEntry(api, { date: `${month}-03`, description: `GIRO AIA PREMIUM ${48210 + index * 7}`, amountMinor: index === 5 ? 5_600 : 5_000, categoryName: "Insurance" });
  }
  // Spotify, one line, up in October.
  for (const [index, month] of monthsBack(5).entries()) {
    await createEntry(api, { date: `${month}-07`, description: "SPOTIFY STOCKHOLM SE", amountMinor: index === 4 ? 1_798 : 1_598, categoryName: "Entertainment" });
  }
  // Netflix went up in June and has not been charged since July: no reminder,
  // and none of its months is read.
  for (const [index, month] of ["2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"].entries()) {
    await createEntry(api, { date: `${month}-09`, description: "NETFLIX.COM LOS GATOS", amountMinor: index >= 4 ? 1_898 : 1_598, categoryName: "Entertainment" });
  }
}

test("the reminder read raises exactly the card's recent price changes, even for a payee whose line changes each month", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedCharges(api);
  const accounts = await rows(db, "SELECT id, is_active, is_joint, owner_person_id FROM accounts");
  const reminderAccounts = accounts.map((account) => ({ id: account.id, isActive: true, isJoint: Boolean(account.is_joint), ownerPersonId: account.owner_person_id }));
  const latest = Object.fromEntries((await rows(db, "SELECT account_id, MAX(transaction_date) AS latest FROM transactions GROUP BY account_id")).map((row) => [row.account_id, row.latest]));

  const result = await findHouseholdRepeating(db, today, Promise.resolve(latest));
  const reminders = priceChangeReminders({ today, viewId: "household", accounts: reminderAccounts, charges: seriesCharges(result) });
  const ours = reminders.filter((item) => /AIA|SPOTIFY|NETFLIX/.test(item.key));
  assert.deepEqual(ours.map((item) => [item.payeeName, item.fromMinor, item.toMinor, item.firstNewChargeDate]).sort(), [
    ["Aia Premium", 5_000, 5_600, "2026-10-03"],
    ["Spotify Stockholm", 1_598, 1_798, "2026-10-07"]
  ]);

  // The card (its own whole read) agrees: the same went-up series in the 45 days.
  const card = await buildRepeatingChargesDto(db, "household", "direct_plus_shared", today);
  const cardRecent = [...card.series, ...card.mightRepeat]
    .filter((series) => series.wentUp && daysBetween(series.wentUp.date, today) <= 45 && /AIA|SPOTIFY|NETFLIX/i.test(series.key))
    .map((series) => [series.wentUp.fromMinor, series.wentUp.toMinor, series.wentUp.date]).sort();
  assert.deepEqual(cardRecent, ours.map((item) => [item.fromMinor, item.toMinor, item.firstNewChargeDate]).sort());
});

test("a payee not charged in the last 45 days comes back as one bare row, never its months", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedCharges(api);
  const read = await rows(db, REPEATING_REMINDER_SQL, "household-1", repeatingWindowStart(today), today, reminderRecentStart(today));
  const netflix = read.filter((row) => row.d.startsWith("NETFLIX"));
  assert.deepEqual(netflix, [{ d: "NETFLIX.COM LOS GATOS", t: null, a: null, c: null, x: null }]);
  // Spotify: one row a month, five months.
  assert.equal(read.filter((row) => row.d === "SPOTIFY STOCKHOLM SE" && row.t !== null).length, 5);
  // The premium's older lines are bare here; the reader fetches them as the recent payee's.
  assert.equal(read.filter((row) => row.d.startsWith("GIRO AIA") && row.t !== null).length, 1);
  assert.equal(read.filter((row) => row.d.startsWith("GIRO AIA") && row.t === null).length, 5);
});
