import { buildRequestErrorMessage } from "./request-errors";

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

export async function runDemoAction(endpoint, fallbackError) {
  const response = await fetch(endpoint, { method: "POST" });

  if (!response.ok) {
    throw new Error(await buildRequestErrorMessage(response, fallbackError));
  }

  const data = await response.json().catch(() => ({}));
  if (data.ok === false) {
    throw new Error(data.error ?? fallbackError);
  }

  return data;
}

export function saveSettingsCategory({
  mode,
  categoryId,
  name,
  slug,
  iconKey,
  colorHex
}) {
  return postJson(
    mode === "create" ? "/api/categories/create" : "/api/categories/update",
    {
      categoryId: categoryId || undefined,
      name,
      slug,
      iconKey,
      colorHex
    },
    "Failed to save category"
  );
}

export function updateSettingsPerson({ personId, name }) {
  return postJson(
    "/api/people/update",
    { personId, name },
    "Failed to update person"
  );
}

export function deleteSettingsCategory(categoryId) {
  return postJson(
    "/api/categories/delete",
    { categoryId },
    "Failed to delete category"
  );
}

export function saveCategoryMatchRule({ ruleId = undefined, sourceSuggestionId, pattern, categoryId, priority, isActive, note }) {
  return postJson(
    "/api/category-match-rules/save",
    { ruleId, sourceSuggestionId, pattern, categoryId, priority, isActive, note },
    "Failed to save category match rule"
  );
}

export function deleteCategoryMatchRule(ruleId) {
  return postJson(
    "/api/category-match-rules/delete",
    { ruleId },
    "Failed to delete category match rule"
  );
}

export function applyCategoryMatchRuleToPastEntries(ruleId) {
  return postJson(
    "/api/category-match-rules/apply-to-past",
    { ruleId },
    "Failed to apply the rule to past entries"
  );
}

export function ignoreCategoryMatchRuleIssue(issueId) {
  return postJson(
    "/api/category-match-rules/ignore-issue",
    { issueId },
    "Failed to ignore duplicate rule issue"
  );
}

export function dismissUnresolvedTransfer(entryId) {
  return postJson(
    "/api/transfers/dismiss-unresolved",
    { entryId },
    "Failed to clear unresolved transfer"
  );
}

export function dismissAllUnresolvedTransfers() {
  return postJson(
    "/api/transfers/dismiss-all-unresolved",
    {},
    "Failed to clear unresolved transfers"
  );
}

export function ignoreCategoryMatchRuleSuggestion(suggestionId) {
  return postJson(
    "/api/category-match-suggestions/ignore",
    { suggestionId },
    "Failed to ignore category match suggestion"
  );
}

export function requestAiCategoryRuleSuggestions() {
  return postJson(
    "/api/ai-assist/category-rule-suggestions",
    {},
    "Could not prepare category rule suggestions"
  );
}

export function createReconciliationException({
  accountId,
  transactionId,
  checkpointMonth,
  kind,
  severity,
  title,
  note
}) {
  return postJson(
    "/api/reconciliation-exceptions/create",
    { accountId, transactionId, checkpointMonth, kind, severity, title, note },
    "Failed to create reconciliation exception."
  );
}

export function resolveReconciliationException({ exceptionId, resolutionNote = undefined }) {
  return postJson(
    "/api/reconciliation-exceptions/resolve",
    { exceptionId, resolutionNote },
    "Failed to resolve reconciliation exception."
  );
}

export function retainLatestErrorDiagnostics(keep = 50) {
  return postJson(
    "/api/error-diagnostics/retain-latest",
    { keep },
    "Failed to clean up error diagnostics."
  );
}

// An opened diagnostic row's saved response body (the Settings page sends
// only whether there is one). Null when it cannot be read.
/** @param {string} id @param {{ signal?: AbortSignal }} [options] */
export async function requestErrorDiagnosticBody(id, { signal } = {}) {
  try {
    const response = await fetch(`/api/error-diagnostics/body?id=${encodeURIComponent(id)}`, { signal });
    if (!response.ok) return null;
    const data = await response.json();
    return typeof data?.responseBody === "string" ? data.responseBody : null;
  } catch {
    return null;
  }
}

// One person's Shortcut connection (the first person's when personId is left out).
export function saveShortcutSettings({ personId, apiKey, defaultAccountPriorityIds, defaultParams, foreignCurrencyAccountId = "" }) {
  return postJson(
    "/api/settings/shortcuts/save",
    { personId, apiKey, defaultAccountPriorityIds, defaultParams, foreignCurrencyAccountId },
    "Failed to save shortcut settings."
  );
}

// Stops one person's phone: its key no longer saves entries.
export function revokeShortcutConnection({ personId }) {
  return postJson(
    "/api/settings/shortcuts/revoke",
    { personId },
    "Failed to stop the shortcut key."
  );
}

// Settings -> Payment ways: one person's two choices ("" = none).
export function savePaymentWay({ personId, bankTransferAccountId, cashAccountId }) {
  return postJson(
    "/api/settings/payment-ways/save",
    { personId, bankTransferAccountId, cashAccountId },
    "Failed to save payment ways"
  );
}
