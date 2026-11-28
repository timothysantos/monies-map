// How the intake answers (src/server/assistant-intake-route.ts and its trip
// operations): JSON, never cached, and every reply names the contract so a
// sender can tell what this server knows before relying on a field.

import { ASSISTANT_INTAKE_CONTRACT } from "../domain/assistant-intake-config";
import { json } from "./json";

export function answer(status: number, body: Record<string, unknown>) {
  return json({ ...body, contract: ASSISTANT_INTAKE_CONTRACT }, status, { "cache-control": "no-store" });
}

// A field this server does not know is refused, never ignored: a sender
// built for a newer contract must not write by accident against this one.
export function unknownField(body: Record<string, unknown>, known: readonly string[]) {
  return Object.keys(body).find((field) => !known.includes(field)) ?? null;
}

export function unknownFieldAnswer(field: string) {
  return answer(400, { ok: false, code: "unknown_field", field, error: `This server does not know the field "${field}", so nothing was done. Its contract is in "contract".` });
}
