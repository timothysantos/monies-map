// Every request "Say what this is" and "Who you pay" make
// (src/server/payee-rules-route.ts). No AI anywhere: a payee rule is what the
// person said, matched by account and bank words. Readers fail soft: an
// error or an unreadable answer is null, and a person-run action answers
// { ok: false, error }.

const JSON_HEADERS = { "Content-Type": "application/json" };
const ANSWERS = ["spending", "investing", "own_account"];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function postJson(path, body, fallbackError) {
  try {
    const response = await fetch(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
    const data = await readJson(response);
    return response.ok && data?.ok ? { ok: true, ...data } : { ok: false, error: data?.error ?? fallbackError };
  } catch {
    return { ok: false, error: fallbackError };
  }
}

const text = (value) => (typeof value === "string" ? value : "");

/**
 * The Check card a sheet opens on, or null.
 * @typedef {{ entryIds: string[], accountName: string, ownerPersonId: string | null, ownerName: string | null, latestDate: string, bankWords: string, name: string, quality: "ok" | "first_name_only" | "masked", suggestedCategoryName: string | null, rule: { id: string, answer: string, categoryName: string | null } | null }} PayeeSeries
 * @returns {Promise<PayeeSeries | null>}
 */
export async function requestPayeeSeries(entryId, { signal = undefined } = {}) {
  const response = await fetch(`/api/payee-rules/series?entryId=${encodeURIComponent(entryId)}`, { signal });
  const data = await readJson(response);
  if (!response.ok || !isObject(data) || data.ok !== true || !Array.isArray(data.entryIds)) {
    return null;
  }
  return {
    entryIds: data.entryIds.filter((id) => typeof id === "string"),
    accountName: text(data.accountName),
    ownerPersonId: typeof data.ownerPersonId === "string" ? data.ownerPersonId : null,
    ownerName: typeof data.ownerName === "string" ? data.ownerName : null,
    latestDate: text(data.latestDate),
    bankWords: text(data.bankWords),
    name: text(data.name),
    quality: ["ok", "first_name_only", "masked"].includes(data.quality) ? data.quality : "masked",
    suggestedCategoryName: typeof data.suggestedCategoryName === "string" ? data.suggestedCategoryName : null,
    rule: isObject(data.rule) && ANSWERS.includes(data.rule.answer)
      ? { id: text(data.rule.id), answer: data.rule.answer, categoryName: typeof data.rule.categoryName === "string" ? data.rule.categoryName : null }
      : null
  };
}

/**
 * Settings' Who you pay, or null when it could not be read.
 * @returns {Promise<{ available: boolean, rules: Array<{ id: string, name: string, bankWords: string, accountName: string, answer: string, categoryName: string | null }> } | null>}
 */
export async function requestPayeeRules({ signal = undefined } = {}) {
  try {
    const response = await fetch("/api/payee-rules", { signal });
    const data = await readJson(response);
    if (!response.ok || !isObject(data) || data.ok !== true || !Array.isArray(data.rules)) {
      return null;
    }
    return {
      available: data.available !== false,
      rules: data.rules.filter((rule) => isObject(rule) && typeof rule.id === "string" && ANSWERS.includes(rule.answer)).map((rule) => ({
        id: rule.id,
        name: text(rule.name),
        bankWords: text(rule.bankWords),
        accountName: text(rule.accountName),
        answer: rule.answer,
        categoryName: typeof rule.categoryName === "string" ? rule.categoryName : null
      }))
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

export function savePayeeAnswer(body, fallbackError) {
  return postJson("/api/payee-rules/save", body, fallbackError);
}

export function updatePayeeRule(body, fallbackError) {
  return postJson("/api/payee-rules/update", body, fallbackError);
}

export function forgetPayeeRule(id, fallbackError) {
  return postJson("/api/payee-rules/forget", { id }, fallbackError);
}
