// "Say what this is" and "Who you pay" (DOMAIN.md "Payee Rule";
// docs/flows/check-flow.md "Say what this is"). No AI call anywhere here: a
// payee rule is what the person said, matched by account and bank words.
//
// - GET  /api/payee-rules                  Settings' "Who you pay"
// - GET  /api/payee-rules/series?entryId=  the Check card a sheet opens on
// - POST /api/payee-rules/save             { entryId, entryIds, answer, categoryName?, remember }
// - POST /api/payee-rules/update           { id, answer, categoryName? }
// - POST /api/payee-rules/forget           { id }
//
// A cross-site write never reaches here (cross-site-guard.ts).

import {
  PayeeRuleError,
  forgetPayeeRule,
  loadPayeeRules,
  loadPayeeSeries,
  savePayeeAnswer,
  updatePayeeRule
} from "../domain/app-repository-payee-rules";
import { json } from "./json";
import { readJsonObject, RequestBodyTooLargeError, SMALL_JSON_MAX_BYTES } from "./limited-body";

export const PAYEE_RULES_PATH = "/api/payee-rules";

export function isPayeeRulesPath(pathname: string) {
  return pathname === PAYEE_RULES_PATH || pathname.startsWith(`${PAYEE_RULES_PATH}/`);
}

function refusal(error: unknown) {
  if (error instanceof PayeeRuleError) {
    return json({ ok: false, error: error.message, reason: error.reason }, error.reason === "changed" ? 409 : 400);
  }
  throw error;
}

export async function handlePayeeRulesRoute(request: Request, url: URL, env: { DB: D1Database }): Promise<Response> {
  if (request.method === "GET") {
    if (url.pathname === PAYEE_RULES_PATH) {
      const { available, rules } = await loadPayeeRules(env.DB);
      return json({
        ok: true,
        available,
        rules: rules.map((rule) => ({
          id: rule.id,
          name: rule.name,
          bankWords: rule.bankWords,
          accountName: rule.accountName,
          answer: rule.answer,
          categoryName: rule.categoryName
        }))
      });
    }
    if (url.pathname === `${PAYEE_RULES_PATH}/series`) {
      const entryId = url.searchParams.get("entryId") ?? "";
      const series = entryId ? await loadPayeeSeries(env.DB, entryId) : null;
      if (!series) {
        return json({ ok: false, error: "These payments changed since you looked. Check again.", reason: "changed" }, 404);
      }
      const { rule, ...rest } = series;
      return json({ ok: true, ...rest, rule: rule ? { id: rule.id, answer: rule.answer, categoryName: rule.categoryName } : null });
    }
    return json({ ok: false, error: "Not found." }, 404);
  }
  if (request.method !== "POST") {
    return json({ ok: false, error: "This route only answers GET and POST." }, 405, { Allow: "GET, POST" });
  }
  let body: Record<string, unknown>;
  try {
    body = await readJsonObject<Record<string, unknown>>(request, SMALL_JSON_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ ok: false, error: error.message }, 413);
    }
    throw error;
  }
  try {
    if (url.pathname === `${PAYEE_RULES_PATH}/save`) {
      const entryIds = Array.isArray(body.entryIds) ? body.entryIds.filter((id): id is string => typeof id === "string").slice(0, 400) : [];
      return json({
        ok: true,
        ...(await savePayeeAnswer(env.DB, {
          entryId: String(body.entryId ?? ""),
          entryIds,
          answer: body.answer,
          categoryName: body.categoryName,
          remember: body.remember
        }))
      });
    }
    if (url.pathname === `${PAYEE_RULES_PATH}/update`) {
      return json({ ok: true, ...(await updatePayeeRule(env.DB, { id: body.id, answer: body.answer, categoryName: body.categoryName })) });
    }
    if (url.pathname === `${PAYEE_RULES_PATH}/forget`) {
      return json({ ok: true, ...(await forgetPayeeRule(env.DB, body.id)) });
    }
  } catch (error) {
    return refusal(error);
  }
  return json({ ok: false, error: "Not found." }, 404);
}
