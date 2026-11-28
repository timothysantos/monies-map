// How the intake answers (src/server/assistant-intake-route.ts and its trip
// operations): JSON, never cached, and every reply names the contract so a
// sender can tell what this server knows before relying on a field.
//
// Every refusal says whether sending the same thing again can work
// (contract 5; docs/audits/assistant-intake.md "Refusals and retry"):
// `retry: "later"` (a limit, no exchange rate just now, Monies Map or its
// database briefly unavailable), with `retryAfterSeconds` when it is known;
// or `retry: "never"`, naming the `field` to change, when only a changed
// request can succeed.

import { ASSISTANT_INTAKE_CONTRACT } from "../domain/assistant-intake-config";
import { json } from "./json";

export type IntakeRetry = { retry: "never" } | { retry: "later"; retryAfterSeconds?: number };

// Seconds before a temporary refusal is worth sending again, when the
// refusal does not know better: a minute's limit, a moment's outage.
export const RETRY_AFTER_LIMIT_SECONDS = 60;
export const RETRY_AFTER_OUTAGE_SECONDS = 30;

/** The retry class of a refusal with this status, unless it says its own. */
export function classifyRefusal(status: number, body: Record<string, unknown>): Record<string, unknown> {
  if (body.ok !== false || body.retry !== undefined) return body;
  if (status === 429) return { ...body, retry: "later", retryAfterSeconds: RETRY_AFTER_LIMIT_SECONDS };
  if (status >= 500) return { ...body, retry: "later", retryAfterSeconds: RETRY_AFTER_OUTAGE_SECONDS };
  return { ...body, retry: "never", ...(body.field === undefined && typeof body.code === "string" ? { field: FIELD_BY_CODE[body.code] ?? body.code } : {}) };
}

// The request field a refusal's code is about, where the code is not itself
// the field's name.
const FIELD_BY_CODE: Record<string, string> = {
  not_linked: "senderTripId",
  trip_gone: "senderTripId",
  id_taken: "senderTripId",
  name_taken: "name",
  overlaps: "startDay",
  linked_elsewhere: "linkTripId",
  trip: "linkTripId",
  start: "name",
  binding_only: "operation",
  not_json: "body"
};

export function answer(status: number, body: Record<string, unknown>) {
  return json({ ...classifyRefusal(status, body), contract: ASSISTANT_INTAKE_CONTRACT }, status, { "cache-control": "no-store" });
}

// When the oldest item in the last 24 hours leaves a daily count (the
// stored time is UTC, "YYYY-MM-DD HH:MM:SS").
export function secondsUntilDayFrees(oldest: string | null, now: Date) {
  const at = oldest ? Date.parse(`${oldest.replace(" ", "T")}Z`) : Number.NaN;
  if (!Number.isFinite(at)) return 3600;
  return Math.max(60, Math.ceil((at + 86_400_000 - now.getTime()) / 1000));
}

// Monies Map, or its database, failed in a way that is not the request's
// fault: nothing was half-saved, and the same request can be sent again.
export function unavailableAnswer() {
  return answer(503, { ok: false, code: "unavailable", error: "Monies Map could not answer just now. Nothing was half-saved; send the same request again in a little while." });
}

// A field this server does not know is refused, never ignored: a sender
// built for a newer contract must not write by accident against this one.
export function unknownField(body: Record<string, unknown>, known: readonly string[]) {
  return Object.keys(body).find((field) => !known.includes(field)) ?? null;
}

export function unknownFieldAnswer(field: string) {
  return answer(400, { ok: false, code: "unknown_field", field, error: `This server does not know the field "${field}", so nothing was done. Its contract is in "contract".` });
}
