// The entries an import commit created that confirmed habits may fill in
// afterwards (owner decision 2026-12-17; src/server/ask-import-fill-in.ts).
// The commit records them in its own batch, as one `ask_auto` audit event,
// so the fill-in can run as its own request (a fresh Worker invocation with
// its own D1 query budget) and still know exactly which entries the commit's
// own inserts made. Pure apart from building that one statement.

import { buildAuditEventStatement } from "./app-repository-audit";
import { ASK_CATCH_ALL_CATEGORIES } from "./ask-habits";
import type { ImportPreviewRowDto } from "../types/dto";

export const FILL_IN_CANDIDATES_ACTION = "ask_auto_import_candidates";
// More candidates than this and the fill-in could never fit its batch:
// none are recorded.
export const FILL_IN_CANDIDATES_MAX = 1_000;
// The raw row key the review sets when the person picks a row's category
// (import-helpers.js), so it survives a refreshed preview.
export const CATEGORY_CHOSEN_RAW_KEY = "categoryChosen";

export function fillInCandidatesEntityId(importId: string) {
  return `fill-in:${importId}`;
}

// An expense row filed in a catch-all category that is not the person's own
// answer: not filed "as before", and not a category they picked in review.
export function isHabitFillInCandidateRow(
  row: Pick<ImportPreviewRowDto, "entryType" | "filedAsBefore" | "categoryChosen" | "rawRow">,
  categoryName: string | null | undefined
) {
  if (row.entryType !== "expense" || !categoryName || !ASK_CATCH_ALL_CATEGORIES.has(categoryName)) return false;
  if (row.filedAsBefore) return false;
  return !(row.categoryChosen === true || row.rawRow?.[CATEGORY_CHOSEN_RAW_KEY] === "1");
}

export function buildImportFillInCandidatesStatement(db: D1Database, importId: string, entryIds: string[]) {
  if (!entryIds.length || entryIds.length > FILL_IN_CANDIDATES_MAX) return null;
  return buildAuditEventStatement(db, {
    entityType: "ask_auto",
    entityId: fillInCandidatesEntityId(importId),
    action: FILL_IN_CANDIDATES_ACTION,
    detail: JSON.stringify({ importId, entryIds })
  });
}
