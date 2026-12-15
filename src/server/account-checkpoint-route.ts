// Saving and undoing a statement checkpoint (Settings › Accounts ›
// Reconcile). No AI.
//
// - POST /api/accounts/reconcile
//   { accountId, checkpointMonth, statementStartDate?, statementEndDate?,
//     statementBalanceMinor, minimumPaymentMinor?, paymentDueDate?, note? }
//   A field left out keeps what is saved; null clears it. Answers
//   { ok, accountId, checkpointMonth, saved, previous, written, savedAt }:
//   previous is what Undo puts back (null: there was no checkpoint),
//   written and savedAt what this save wrote and its marker.
// - POST /api/accounts/checkpoints/restore
//   { accountId, checkpointMonth, previous, written, savedAt }: Undo, only while
//   the row still holds exactly what that save wrote; otherwise 409 and
//   nothing changes. Answers { ok, accountId, checkpointMonth, restored }.
//
// Bodies are read through limited-body. A cross-site write never reaches
// here (cross-site-guard.ts).

import { restoreAccountCheckpointRecord, saveAccountCheckpointRecord } from "../domain/app-repository-checkpoints";
import { CheckpointChangeRefused, CheckpointUndoConflict } from "../domain/checkpoint-edit";
import { json } from "./json";
import { readJsonBody, RequestBodyTooLargeError, SMALL_JSON_MAX_BYTES } from "./limited-body";

export const ACCOUNT_CHECKPOINT_SAVE_PATH = "/api/accounts/reconcile";
export const ACCOUNT_CHECKPOINT_RESTORE_PATH = "/api/accounts/checkpoints/restore";
export const ACCOUNT_CHECKPOINT_PATHS = new Set([ACCOUNT_CHECKPOINT_SAVE_PATH, ACCOUNT_CHECKPOINT_RESTORE_PATH]);

async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
  try {
    const parsed = await readJsonBody(request, SMALL_JSON_MAX_BYTES);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ ok: false, error: "That request could not be read." }, 400);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ ok: false, error: error.message }, 413);
    return json({ ok: false, error: "That request could not be read." }, 400);
  }
}

const optionalText = (value: unknown) => (typeof value === "string" ? value : null);

export async function handleAccountCheckpointRoute(request: Request, env: { DB: D1Database }, url: URL): Promise<Response> {
  if (request.method !== "POST") {
    return json({ ok: false, error: "Statement checkpoint changes only answer POST." }, 405, { Allow: "POST" });
  }
  const body = await readBody(request);
  if (body instanceof Response) return body;
  if (typeof body.accountId !== "string" || !body.accountId || body.checkpointMonth == null) {
    return json({ ok: false, error: "Missing reconciliation fields" }, 400);
  }
  try {
    if (url.pathname === ACCOUNT_CHECKPOINT_RESTORE_PATH) {
      return json({
        ok: true,
        ...(await restoreAccountCheckpointRecord(env.DB, {
          accountId: body.accountId,
          checkpointMonth: body.checkpointMonth,
          previous: body.previous,
          written: body.written,
          savedAt: body.savedAt
        }))
      });
    }
    if (body.statementBalanceMinor == null) {
      return json({ ok: false, error: "Missing reconciliation fields" }, 400);
    }
    return json({
      ok: true,
      ...(await saveAccountCheckpointRecord(env.DB, {
        accountId: body.accountId,
        checkpointMonth: body.checkpointMonth,
        statementStartDate: optionalText(body.statementStartDate),
        statementEndDate: optionalText(body.statementEndDate),
        statementBalanceMinor: body.statementBalanceMinor,
        // Left out (undefined) keeps the saved value; null clears it.
        ...("minimumPaymentMinor" in body ? { minimumPaymentMinor: body.minimumPaymentMinor } : {}),
        ...("paymentDueDate" in body ? { paymentDueDate: body.paymentDueDate } : {}),
        note: optionalText(body.note)
      }))
    });
  } catch (error) {
    if (error instanceof CheckpointUndoConflict) return json({ ok: false, error: error.message }, 409);
    if (error instanceof CheckpointChangeRefused) return json({ ok: false, error: error.message }, 400);
    throw error;
  }
}
