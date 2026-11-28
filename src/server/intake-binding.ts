// Calls through a service binding (src/intake-entrypoint.ts): who the
// caller is (an Access-verified email mapped to a household person) and the
// call itself, through the HTTP route's own code. Kept apart from the
// entrypoint so Node tests can run it without the Workers runtime.

import { ensureAssistantIntakeTables, type AssistantKeyRecord } from "../domain/app-repository-assistant-intake";
import { DEFAULT_HOUSEHOLD_ID } from "../domain/app-repository-constants";
import { ASSISTANT_INTAKE_CONTRACT } from "../domain/assistant-intake-config";
import { classifyRefusal, unavailableAnswer } from "./assistant-intake-answer";
import { consumeRequestLimit, handleAuthenticatedIntake, type AssistantIntakeEnv } from "./assistant-intake-route";

export type IntakeOperation = keyof typeof ASSISTANT_INTAKE_CONTRACT.operations;
export interface IntakeReply {
  status: number;
  body: Record<string, unknown>;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

export const INTAKE_BINDING_MESSAGES = {
  badOperation: `operation must be one of ${Object.keys(ASSISTANT_INTAKE_CONTRACT.operations).join(", ")}.`,
  noEmail: "Pass the person's email, as verified from their Cloudflare Access token.",
  unknownEmail: "This email is not a person in this household's Monies Map. Add it in Settings first."
};

/** The household person an Access-verified email belongs to, as a caller record. */
export async function bindingCaller(db: D1Database, email: string): Promise<AssistantKeyRecord | null> {
  const row = await db
    .prepare(`
      SELECT people.id, people.display_name FROM login_identities
      INNER JOIN people ON people.id = login_identities.person_id AND people.household_id = login_identities.household_id AND people.is_active = 1
      WHERE login_identities.household_id = ? AND login_identities.provider = 'cloudflare_access' AND lower(login_identities.email) = lower(?)
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, email)
    .first<{ id: string; display_name: string }>()
    .catch(() => null);
  return row ? { id: `binding:${row.id}`, householdId: DEFAULT_HOUSEHOLD_ID, personId: row.id, personName: row.display_name } : null;
}

/**
 * One operation for a caller already inside the account: the same answer
 * the HTTP route gives, as { status, body }. Shared by the entrypoint and
 * its tests (which call it with a real D1 in Node).
 */
export async function callIntake(env: AssistantIntakeEnv, operation: string, email: string, body: unknown): Promise<IntakeReply> {
  const path = (ASSISTANT_INTAKE_CONTRACT.operations as Record<string, string>)[operation];
  const reply = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> });
  const refuse = (status: number, body: Record<string, unknown>) => ({ status, body: { ...classifyRefusal(status, body), contract: ASSISTANT_INTAKE_CONTRACT } });
  if (!path) return refuse(400, { ok: false, code: "operation", field: "operation", error: INTAKE_BINDING_MESSAGES.badOperation });
  if (typeof email !== "string" || !EMAIL.test(email.trim())) return refuse(401, { ok: false, code: "email", field: "email", error: INTAKE_BINDING_MESSAGES.noEmail });
  try {
    await ensureAssistantIntakeTables(env.DB);
    const caller = await bindingCaller(env.DB, email.trim());
    if (!caller) return refuse(403, { ok: false, code: "email", field: "email", error: INTAKE_BINDING_MESSAGES.unknownEmail });
    return await callAs(env, operation, path, caller, body, reply);
  } catch (error) {
    console.error("Assistant intake binding failed", error instanceof Error ? error.name : "unknown");
    return reply(unavailableAnswer());
  }
}

async function callAs(env: AssistantIntakeEnv, operation: string, path: string, caller: AssistantKeyRecord, body: unknown, reply: (response: Response) => Promise<IntakeReply>) {
  // A fresh nonce per call: replay is not a risk inside a binding, but the
  // per-minute limit is the HTTP route's, counted the same way.
  const limited = await consumeRequestLimit(env, caller, crypto.randomUUID().replace(/-/g, ""), operation === "preview");
  if (limited) return reply(limited);
  const request = new Request(new URL(path, env.SHORTCUT_APP_ORIGIN?.trim() || "https://intake.binding.invalid"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {})
  });
  return reply(await handleAuthenticatedIntake(request, env, caller));
}

