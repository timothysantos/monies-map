// The proposal to move the two old subscription categories, and its confirm
// (src/server/retired-categories-route.ts). Lazy with the Settings panel.

const PATH = "/api/categories/retired-move";

/**
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<any>} the proposal, or null when there is nothing to move
 */
export async function requestRetiredMove({ signal } = {}) {
  const response = await fetch(PATH, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error ?? "load failed");
  }
  return data.move ?? null;
}

/**
 * @param {{ token: string, destinations: Record<string, string> }} input
 * @returns {Promise<{ ok: boolean, error?: string, stale?: boolean, movedEntries?: number, removed?: string[] }>}
 */
export async function confirmRetiredMove(input) {
  const response = await fetch(PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  const data = await response.json().catch(() => ({}));
  return response.ok && data.ok ? data : { ok: false, error: data.error ?? "", stale: Boolean(data.stale) };
}
