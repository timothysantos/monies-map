// Moving the two old subscription categories (app-repository-retired-categories.ts).
//
// - GET  /api/categories/retired-move   the proposal ({ move: null } for a
//                                        household with neither category)
// - POST /api/categories/retired-move   confirm: { token, destinations }
//
// A stale proposal is refused with 409 and nothing written. A cross-site
// write never reaches here (cross-site-guard.ts).

import { loadRetiredCategoryMove, moveRetiredCategories, RetiredMoveRefusedError } from "../domain/app-repository-retired-categories";
import { json } from "./json";
import { readJsonObject, RequestBodyTooLargeError, SMALL_JSON_MAX_BYTES } from "./limited-body";

export const RETIRED_MOVE_PATH = "/api/categories/retired-move";

export async function handleRetiredCategoriesRoute(request: Request, env: { DB: D1Database }): Promise<Response> {
  if (request.method === "GET") {
    return json({ ok: true, move: await loadRetiredCategoryMove(env.DB) });
  }
  if (request.method !== "POST") {
    return json({ ok: false, error: "This route only answers GET and POST." }, 405, { Allow: "GET, POST" });
  }
  let body: { token?: unknown; destinations?: unknown };
  try {
    body = await readJsonObject<{ token?: unknown; destinations?: unknown }>(request, SMALL_JSON_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ ok: false, error: error.message }, 413);
    }
    return json({ ok: false, error: "Send the proposal to confirm." }, 400);
  }
  const destinations = body.destinations && typeof body.destinations === "object" && !Array.isArray(body.destinations)
    ? body.destinations as Record<string, unknown>
    : {};
  try {
    const moved = await moveRetiredCategories(env.DB, { token: typeof body.token === "string" ? body.token : "", destinations });
    return json({ ok: true, ...moved });
  } catch (error) {
    if (error instanceof RetiredMoveRefusedError) {
      return json({ ok: false, error: error.message, stale: error.stale }, error.stale ? 409 : 400);
    }
    // The batch is all-or-nothing: a failure wrote nothing.
    console.error("Moving the old categories failed; nothing was written", error);
    return json({ ok: false, error: "Nothing was moved. Try again." }, 500);
  }
}
