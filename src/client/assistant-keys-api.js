// Settings > Purchases from another app (src/server/assistant-intake-route.ts,
// DOMAIN.md "Assistant Key"). Behind Cloudflare Access; the key itself only
// ever comes back from "create", once.

async function postJson(path, body) {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {})
    });
    const data = await response.json().catch(() => null);
    return response.ok && data?.ok ? data : { ok: false, error: data?.error ?? "" };
  } catch {
    return { ok: false, error: "" };
  }
}

/** @param {{ signal?: AbortSignal }} [options] */
export async function requestAssistantKeys({ signal } = {}) {
  try {
    const response = await fetch("/api/settings/assistant-keys", { signal, cache: "no-store" });
    const data = await response.json().catch(() => null);
    return response.ok && data?.ok ? data : { ok: false };
  } catch {
    return { ok: false };
  }
}

export const createAssistantKey = (personId, name) => postJson("/api/settings/assistant-keys/create", { personId, name });
export const revokeAssistantKey = (keyId) => postJson("/api/settings/assistant-keys/revoke", { keyId });
export const saveAssistantOrigins = (origins) => postJson("/api/settings/assistant-keys/origins", { origins });
export const unlinkSenderTrip = (senderTripId) => postJson("/api/settings/assistant-keys/unpair", { senderTripId });
