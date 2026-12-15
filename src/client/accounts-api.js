import { moniesClient } from "./monies-client-service";
import { buildRequestErrorMessage } from "./request-errors";

const { format: formatService } = moniesClient;

async function postJson(endpoint, body, fallbackError) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error ?? fallbackError);
  }
  return data;
}

// Account mutation and reconciliation endpoints are shared by settings and
// imports, so keep them out of the broader settings API surface.
export async function saveAccount({
  mode,
  accountId,
  name,
  institution,
  kind,
  currency,
  openingBalanceMinor,
  ownerPersonId,
  isJoint
}) {
  const endpoint = mode === "create" ? "/api/accounts/create" : "/api/accounts/update";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      accountId: accountId || undefined,
      name,
      institution,
      kind,
      currency,
      openingBalanceMinor,
      ownerPersonId: isJoint ? null : (ownerPersonId || null),
      isJoint
    })
  });

  if (!response.ok) {
    throw new Error(await buildRequestErrorMessage(response, "Account save failed."));
  }

  return response.json().catch(() => ({}));
}

export function archiveAccount(accountId) {
  return postJson(
    "/api/accounts/archive",
    { accountId },
    "Account archive failed."
  );
}

export function saveAccountCheckpoint({
  accountId,
  checkpointMonth,
  statementStartDate,
  statementEndDate,
  statementBalanceMinor,
  minimumPaymentMinor = undefined,
  paymentDueDate = undefined,
  note
}) {
  return postJson(
    "/api/accounts/reconcile",
    {
      accountId,
      checkpointMonth,
      statementStartDate: statementStartDate || null,
      statementEndDate: statementEndDate || null,
      statementBalanceMinor,
      // Left out keeps the saved value; null saves no value.
      ...(minimumPaymentMinor === undefined ? {} : { minimumPaymentMinor }),
      ...(paymentDueDate === undefined ? {} : { paymentDueDate }),
      note
    },
    "Checkpoint save failed."
  );
}

// Undo of a checkpoint save: `previous`, `written` and `savedAt` are what
// the save answered. Answers { ok: true } or { ok: false, changed } where
// changed means the checkpoint was written since (409), so Undo cannot run.
export async function restoreAccountCheckpoint({ accountId, checkpointMonth, previous, written, savedAt }) {
  try {
    const response = await fetch("/api/accounts/checkpoints/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, checkpointMonth, previous: previous ?? null, written, savedAt })
    });
    return { ok: response.ok, changed: response.status === 409 };
  } catch {
    return { ok: false, changed: false };
  }
}

export function deleteAccountCheckpoint({ accountId, checkpointMonth }) {
  return postJson(
    "/api/accounts/checkpoints/delete",
    { accountId, checkpointMonth },
    "Checkpoint delete failed."
  );
}

export function compareAccountCheckpointStatement({
  accountId,
  checkpointMonth,
  uploadedStatementStartDate,
  uploadedStatementEndDate,
  rows,
  sourceType,
  otherSections
}) {
  return postJson(
    "/api/accounts/checkpoints/compare-statement",
    {
      accountId,
      checkpointMonth,
      uploadedStatementStartDate,
      uploadedStatementEndDate,
      rows,
      sourceType,
      otherSections
    },
    "Statement compare failed."
  );
}

export function applyStatementCorrections({ accountId, checkpointMonth, corrections }) {
  return postJson(
    "/api/accounts/checkpoints/statement-corrections/apply",
    { accountId, checkpointMonth, corrections },
    "Statement correction failed."
  );
}

export function undoStatementCorrections({ correctionIds }) {
  return postJson(
    "/api/accounts/checkpoints/statement-corrections/undo",
    { correctionIds },
    "Undo failed."
  );
}

export async function fetchCheckpointExport({ accountId, checkpointMonth }) {
  const response = await fetch(formatService.buildCheckpointExportHref(accountId, checkpointMonth), {
    credentials: "same-origin"
  });

  if (!response.ok) {
    throw new Error(await buildRequestErrorMessage(response, "Checkpoint export failed."));
  }

  return {
    blob: await response.blob(),
    filename: formatService.getContentDispositionFilename(response.headers.get("Content-Disposition"))
      ?? `checkpoint-${accountId}-${checkpointMonth}.csv`
  };
}
