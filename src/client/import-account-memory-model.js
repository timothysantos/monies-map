// Remembered accounts on the Imports page (DOMAIN.md "Remembered Account";
// src/domain/import-account-memory.ts builds the keys). A file read in this
// browser gets one resolution per account label it carries:
//
// 1. "matched": the label is the exact name of one active account (the match
//    the server's preview makes by name), and the file says it itself (a
//    guess from the file's name or the chosen account does not count);
// 2. "remembered", from memory: the account a file of the same kind went to
//    when one was last saved. It is the person's own latest choice, so it
//    comes before the card number below ("Change" must stick);
// 3. "remembered", from the card number: the one active account a statement
//    tied those last four digits to (accounts.last4), as the server's
//    preview already does for a statement section;
// 4. "needs_choice": the file can be remembered but nothing matches yet.
//
// A label with no key (a plain CSV, an activity export without a number)
// has no resolution and the page works as it did.

import { buildImportAccountIdentities } from "../domain/import-account-memory";

/**
 * @param {{ parsed: object | null | undefined, accounts: object[], memory?: { remembered?: { key: string, accountId: string }[], cardLast4?: { last4: string, accountId: string }[] } | null }} input
 * @returns {{ key: string, label: string, last4?: string, isGuess: boolean, status: "matched" | "remembered" | "needs_choice", source?: "name" | "memory" | "card_last4", accountId?: string }[]}
 */
export function resolveImportAccounts({ parsed, accounts = [], memory = null }) {
  if (!parsed) {
    return [];
  }
  const active = accounts.filter((account) => account.isActive !== false);
  const activeById = new Map(active.map((account) => [account.id, account]));
  const remembered = new Map((memory?.remembered ?? []).map((entry) => [entry.key, entry.accountId]));
  const byLast4 = new Map((memory?.cardLast4 ?? []).map((entry) => [entry.last4, entry.accountId]));
  return buildImportAccountIdentities(parsed).map((identity) => {
    const named = identity.isGuess ? [] : active.filter((account) => account.name === identity.label);
    if (named.length === 1) {
      return { ...identity, status: "matched", source: "name", accountId: named[0].id };
    }
    const rememberedId = remembered.get(identity.key);
    if (rememberedId && activeById.has(rememberedId)) {
      return { ...identity, status: "remembered", source: "memory", accountId: rememberedId };
    }
    const last4Id = identity.last4 ? byLast4.get(identity.last4) : undefined;
    if (last4Id && activeById.has(last4Id)) {
      return { ...identity, status: "remembered", source: "card_last4", accountId: last4Id };
    }
    return { ...identity, status: "needs_choice" };
  });
}

/**
 * The file as a whole, for its queue row: "needs_choice" when any account
 * label still needs one, "remembered" when one went where it went last time,
 * "matched" when every label matched by name; null with nothing to say.
 */
export function describeFileAccounts(resolutions = []) {
  if (!resolutions.length) {
    return null;
  }
  const needing = resolutions.find((resolution) => resolution.status === "needs_choice");
  if (needing) {
    return { state: "needs_choice", last4: needing.last4, accountIds: [] };
  }
  const accountIds = [...new Set(resolutions.map((resolution) => resolution.accountId).filter(Boolean))];
  return {
    state: resolutions.some((resolution) => resolution.status === "remembered") ? "remembered" : "matched",
    accountIds
  };
}

// How many queued files go where they went last time, and how many still
// need an account once.
export function countQueueAccounts(items = []) {
  let rememberedCount = 0;
  let needsChoiceCount = 0;
  for (const item of items) {
    const state = describeFileAccounts(item.accountResolutions)?.state;
    if (state === "remembered") rememberedCount += 1;
    if (state === "needs_choice") needsChoiceCount += 1;
  }
  return { rememberedCount, needsChoiceCount };
}

/**
 * The parsed file with its remembered accounts filled in before its preview:
 * a statement section gets the account (the server keeps an account given by
 * id), an activity export's rows get it and keep their own label as the
 * detected account, so the account chooser still shows it for "Change". A
 * card-number match on a statement is left to the server, which makes it
 * itself. Nothing else changes.
 */
export function applyRememberedAccounts(parsed, resolutions = [], accounts = []) {
  const toApply = new Map();
  for (const resolution of resolutions) {
    const account = accounts.find((item) => item.id === resolution.accountId);
    if (account && resolution.status === "remembered" && (resolution.source === "memory" || !parsed?.checkpoints?.length)) {
      toApply.set(resolution.label, account);
    }
  }
  if (!parsed || !toApply.size) {
    return parsed;
  }
  // The section's rows go with it, as the account chooser moves them.
  const rows = parsed.rows.map((row) => {
    const label = row.statementAccountName ?? row.account ?? row.accountName;
    const account = toApply.get(label);
    return account ? { ...row, statementAccountName: label, accountId: account.id, account: account.name } : row;
  });
  if (parsed.checkpoints?.length) {
    return {
      ...parsed,
      rows,
      checkpoints: parsed.checkpoints.map((checkpoint) => {
        const label = checkpoint.detectedAccountName ?? checkpoint.accountName;
        const account = toApply.get(label);
        return account ? { ...checkpoint, detectedAccountName: label, accountId: account.id, accountName: account.name } : checkpoint;
      })
    };
  }
  // The chooser stays in view so the person can change it.
  return { ...parsed, accountSource: "remembered", rows };
}

/**
 * What the commit asks the household to remember: for each key the file
 * carries, the one account its label went to (its statement section's
 * account, or the account every committed row of that label went to).
 *
 * @param {{ resolutions: { key: string, label: string }[], statementCheckpoints?: object[], previewRows?: object[], accounts?: object[] }} input
 * @returns {{ key: string, accountId: string }[]}
 */
export function buildAccountMemoryWrites({ resolutions = [], statementCheckpoints = [], previewRows = [], accounts = [] }) {
  const writes = [];
  for (const { key, label } of resolutions) {
    const checkpoint = statementCheckpoints.find((item) => (item.detectedAccountName ?? item.accountName) === label);
    const rowAccountIds = new Set(previewRows
      .filter((row) => row.commitStatus !== "skipped" && rowLabel(row) === label && row.accountId)
      .map((row) => row.accountId));
    const byName = checkpoint ? accounts.filter((account) => account.name === checkpoint.accountName) : [];
    const accountId = checkpoint?.accountId
      ?? (rowAccountIds.size === 1 ? [...rowAccountIds][0] : undefined)
      ?? (byName.length === 1 ? byName[0].id : undefined);
    if (accountId) {
      writes.push({ key, accountId });
    }
  }
  return writes;
}

// The label a preview row came with (the detected account), as the
// account chooser reads it.
function rowLabel(row) {
  return row.statementAccountName ?? row.rawRow?.statementAccountName ?? row.rawRow?.statementAccount ?? row.rawRow?.account ?? row.accountName;
}
