// Shared by the import fill-in tests (ask-import-fill-in.test.mjs and its
// atomic-writes test): confirmed habits for a few shops, a small activity
// file, and a real preview and commit through the Worker.
import assert from "node:assert/strict";

import { todayInAppTimeZone } from "../../src/lib/app-calendar.ts";
import { rows } from "./d1-workspace.mjs";

export const MONTH = "2026-05";

export async function seedHabit(db, kind, key, value, timesConfirmed = 3) {
  await db
    .prepare(`
      INSERT INTO ask_habits (household_id, kind, key, value_json, times_confirmed, times_overridden, last_used, source)
      VALUES ('household-1', ?, ?, ?, ?, 0, ?, 'entries')
      ON CONFLICT(household_id, kind, key) DO UPDATE SET value_json = excluded.value_json, times_confirmed = excluded.times_confirmed
    `)
    .bind(kind, key, JSON.stringify(value), timesConfirmed, todayInAppTimeZone())
    .run();
}

// The person who pays for a direct Tim expense on UOB One, and the other.
export async function sharePeople(db) {
  const people = await rows(db, `
    SELECT id, display_name FROM people WHERE household_id = 'household-1'
    ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, created_at, id LIMIT 2
  `);
  const tim = people.find((person) => person.display_name === "Tim");
  const other = people.find((person) => person.display_name !== "Tim");
  return { tim, other };
}

// Confirmed habits: Kopi Corner is Groceries and split 70/30 with Tim paying;
// Wombat Depot is only suggested (2 confirmations); Quoll Kiosk is Taxi.
export async function seedHabits(db) {
  const { tim } = await sharePeople(db);
  await seedHabit(db, "category", "kopi corner", { categoryName: "Groceries" });
  await seedHabit(db, "split", "kopi corner", { groupId: null, payerPersonId: tim.id, payerShareBasisPoints: 7000 });
  await seedHabit(db, "category", "wombat depot", { categoryName: "Groceries" }, 2);
  await seedHabit(db, "category", "quoll kiosk", { categoryName: "Taxi" });
}

export function csvFor(lines) {
  return ["date,description,amount,account,category,note", ...lines].join("\n");
}

export const FILE_LINES = [
  `${MONTH}-10,KOPI CORNER,-12.00,UOB One,Other,`,
  `${MONTH}-11,QUOLL KIOSK,-4.50,UOB One,Other,`,
  `${MONTH}-12,WOMBAT DEPOT,-8.00,UOB One,Other,`,
  // A category the rules or the person chose is kept.
  `${MONTH}-13,KOPI CORNER,-30.00,UOB One,Food & Drinks,`,
  // Money in is never filled in.
  `${MONTH}-14,KOPI CORNER,15.00,UOB One,Other - Income,`
];

export async function commitFile(api, lines, sourceLabel = "UOB activity") {
  const preview = await api("/api/imports/preview", {
    sourceLabel,
    sourceType: "csv",
    csv: csvFor(lines),
    ownershipType: "direct",
    ownerName: "Tim"
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const commit = await api("/api/imports/commit", {
    sourceLabel,
    sourceType: "csv",
    parserKey: "generic_csv",
    rows: preview.payload.preview.previewRows
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  return { preview: preview.payload.preview, commit: commit.payload };
}

