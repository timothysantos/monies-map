// Every request the "Check my books" page makes (src/server/ledger-checkup-
// route.ts). No AI anywhere: the report is deterministic rules over the
// household's own records, and the only writes are "This is fine" and its undo.

const JSON_HEADERS = { "Content-Type": "application/json" };
const TIERS = ["high", "check", "note"];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readCounts(value) {
  return Object.fromEntries(TIERS.map((tier) => [tier, Number.isFinite(value?.[tier]) ? Math.max(0, Math.trunc(value[tier])) : 0]));
}

function readEvidence(line) {
  if (!isObject(line) || typeof line.label !== "string") return null;
  return {
    role: typeof line.role === "string" ? line.role : "fact",
    label: line.label,
    date: typeof line.date === "string" ? line.date : undefined,
    amountMinor: Number.isFinite(line.amountMinor) ? line.amountMinor : undefined,
    currency: typeof line.currency === "string" ? line.currency : undefined,
    accountName: typeof line.accountName === "string" ? line.accountName : undefined,
    note: typeof line.note === "string" ? line.note : undefined
  };
}

function readFinding(item) {
  if (!isObject(item) || [item.id, item.kind, item.title, item.summary, item.evidenceKey].some((value) => typeof value !== "string") || !TIERS.includes(item.tier)) {
    return null;
  }
  const fix = isObject(item.fix) && typeof item.fix.label === "string" && typeof item.fix.path === "string" && item.fix.path.startsWith("/")
    ? { label: item.fix.label, path: item.fix.path }
    : null;
  return {
    id: item.id,
    kind: item.kind,
    tier: item.tier,
    title: item.title,
    summary: item.summary,
    evidence: Array.isArray(item.evidence) ? item.evidence.map(readEvidence).filter((line) => line !== null) : [],
    amountMinor: Number.isFinite(item.amountMinor) ? item.amountMinor : null,
    currency: typeof item.currency === "string" ? item.currency : "SGD",
    occurredOn: typeof item.occurredOn === "string" ? item.occurredOn : null,
    personIds: Array.isArray(item.personIds) ? item.personIds.filter((id) => typeof id === "string") : [],
    fix,
    fixNote: typeof item.fixNote === "string" ? item.fixNote : null,
    evidenceKey: item.evidenceKey,
    dismissed: item.dismissed === true,
    unlisted: readUnlisted(item.unlisted)
  };
}

// "Not in any bank file": the entry and the one bank row it can move to.
function readUnlisted(value) {
  if (!isObject(value) || typeof value.entryId !== "string") return null;
  const text = (field) => (typeof field === "string" && field ? field : null);
  return {
    entryId: value.entryId,
    description: text(value.description) ?? "",
    date: text(value.date) ?? "",
    bankEntryId: text(value.bankEntryId),
    bankAccountName: text(value.bankAccountName)
  };
}

/**
 * The report as the page reads it, or null when the answer is not one.
 * @returns {{ generatedAt: string, tierCounts: Record<string, number>, kindCounts: Record<string, Record<string, number>>, dismissedCount: number, findings: any[], moreByKind: Record<string, number>, incompleteKinds: string[], unavailableKinds: string[], clearTransferPairCount: number, clearTransferPairs: { firstMonth: string, lastMonth: string, rows: Array<{ date: string, amountMinor: number, currency: string, fromAccountName: string, toAccountName: string }> } | null } | null}
 */
export function readCheckupReport(body) {
  if (!isObject(body) || body.ok !== true || !Array.isArray(body.findings) || !isObject(body.tierCounts)) {
    return null;
  }
  /** @type {Record<string, Record<string, number>>} */
  const kindCounts = {};
  for (const [kind, counts] of Object.entries(isObject(body.kindCounts) ? body.kindCounts : {})) {
    kindCounts[kind] = readCounts(counts);
  }
  const names = (list) => (Array.isArray(list) ? list.filter((name) => typeof name === "string") : []);
  return {
    generatedAt: typeof body.generatedAt === "string" ? body.generatedAt : "",
    tierCounts: readCounts(body.tierCounts),
    kindCounts,
    dismissedCount: Number.isFinite(body.dismissedCount) ? Math.max(0, Math.trunc(body.dismissedCount)) : 0,
    findings: body.findings.map(readFinding).filter((finding) => finding !== null),
    moreByKind: isObject(body.moreByKind) ? body.moreByKind : {},
    incompleteKinds: names(body.incompleteKinds),
    unavailableKinds: names(body.unavailableKinds),
    clearTransferPairCount: Number.isFinite(body.clearTransferPairCount) ? Math.max(0, Math.trunc(body.clearTransferPairCount)) : 0,
    clearTransferPairs: readClearPairsSummary(body.clearTransferPairs)
  };
}

// The grouped line of clear pairs: the newest few and their months, or null.
function readClearPairsSummary(value) {
  if (!isObject(value) || !Array.isArray(value.rows)) {
    return null;
  }
  const month = (text) => (typeof text === "string" && /^\d{4}-\d{2}$/.test(text) ? text : "");
  return {
    firstMonth: month(value.firstMonth),
    lastMonth: month(value.lastMonth),
    rows: value.rows
      .filter((row) => isObject(row) && typeof row.date === "string" && Number.isFinite(row.amountMinor))
      .map((row) => ({
        date: row.date,
        amountMinor: row.amountMinor,
        currency: typeof row.currency === "string" ? row.currency : "SGD",
        fromAccountName: typeof row.fromAccountName === "string" ? row.fromAccountName : "",
        toAccountName: typeof row.toAccountName === "string" ? row.toAccountName : ""
      }))
  };
}

export function buildCheckupPath({ viewId, includeHidden }) {
  const params = new URLSearchParams();
  if (viewId && viewId !== "household") params.set("view", viewId);
  if (includeHidden) params.set("dismissed", "1");
  const query = params.toString();
  return `/api/ledger-checkup${query ? `?${query}` : ""}`;
}

// Throws on any failure, so a failed check is never kept as a result.
export async function requestCheckup({ viewId, includeHidden = false, signal = undefined, fetchImpl = fetch }) {
  const response = await fetchImpl(buildCheckupPath({ viewId, includeHidden }), { cache: "no-store", signal, headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`The check request failed (${response.status}).`);
  }
  const report = readCheckupReport(await response.json().catch(() => null));
  if (!report) {
    throw new Error("The check answered with something this page cannot read.");
  }
  return report;
}

async function postJson(path, body, fetchImpl) {
  try {
    const response = await fetchImpl(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
    return { ok: response.ok };
  } catch {
    return { ok: false };
  }
}

// "This is fine": the one write the page makes, with the report's own key so a
// change in the records brings the item back.
export function postHide({ id, evidenceKey }, fetchImpl = fetch) {
  return postJson("/api/ledger-checkup/dismiss", { id, evidenceKey }, fetchImpl);
}

export function postShowAgain({ id }, fetchImpl = fetch) {
  return postJson("/api/ledger-checkup/undo-dismiss", { id }, fetchImpl);
}

// ---- Fixing on the page (docs/flows/check-flow.md, "Fixing and coming back") -
// Only the existing commands: the Entries transfer dialog's candidates read and
// its link (`/api/transfers/link`), and the Settings review's settle
// (`/api/transfers/settle`). No route of the page's own.

/**
 * The transfer and the entries that could be its other side, as the Entries
 * transfer dialog reads them. Throws when the entry is gone or the read fails.
 * @returns {Promise<{ entry: any, candidates: any[] }>}
 */
export async function requestTransferMatches(entryId, { signal = undefined, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`/api/transfers/candidates?entryId=${encodeURIComponent(entryId)}`, { cache: "no-store", signal, headers: { Accept: "application/json" } });
  const body = await response.json().catch(() => null);
  if (!response.ok || !isObject(body) || !isObject(body.entry)) {
    throw new Error(isObject(body) && typeof body.error === "string" ? body.error : `The transfer request failed (${response.status}).`);
  }
  return { entry: body.entry, candidates: Array.isArray(body.candidates) ? body.candidates.filter(isObject) : [] };
}

/** Links two entries as one transfer (the Transfer details dialog's own command). Resolves true when it was saved. */
export async function postTransferLink({ fromEntryId, toEntryId }, fetchImpl = fetch) {
  return (await postJson("/api/transfers/link", { fromEntryId, toEntryId }, fetchImpl)).ok;
}

/** "Convert entry" / "Break connection" in the Transfer details dialog. Resolves true when it was saved. */
export async function postTransferSettle(body, fetchImpl = fetch) {
  return (await postJson("/api/transfers/settle", body, fetchImpl)).ok;
}

// ---- Not in any bank file (DOMAIN.md "Not In Any Bank File") ----------------

async function postForAnswer(path, body, fetchImpl) {
  try {
    const response = await fetchImpl(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
    const answer = await response.json().catch(() => null);
    if (response.ok && isObject(answer) && answer.ok === true) {
      return { ok: true, answer };
    }
    return { ok: false, error: isObject(answer) && typeof answer.error === "string" ? answer.error : "" };
  } catch {
    return { ok: false, error: "" };
  }
}

/**
 * "Move to {account}": merges the entry into the bank row the check named.
 * @returns {Promise<{ ok: true, moveId: string, accountName: string } | { ok: false, error: string }>}
 */
export async function postMoveEntry({ entryId, bankEntryId }, fetchImpl = fetch) {
  const result = await postForAnswer("/api/ledger-checkup/move-entry", { entryId, bankEntryId }, fetchImpl);
  if (!result.ok || typeof result.answer.moveId !== "string") {
    return { ok: false, error: result.ok ? "" : result.error };
  }
  return { ok: true, moveId: result.answer.moveId, accountName: typeof result.answer.accountName === "string" ? result.answer.accountName : "" };
}

/** The move's Undo. Resolves { ok } and the server's words when refused. */
export async function postUndoMoveEntry({ moveId }, fetchImpl = fetch) {
  const result = await postForAnswer("/api/ledger-checkup/undo-move-entry", { moveId }, fetchImpl);
  return result.ok ? { ok: true, error: "" } : { ok: false, error: result.error };
}

/** Remove: the Entries delete command. Resolves { ok } and the server's words when refused. */
export async function postDeleteEntry({ entryId, withLinkedSplit }, fetchImpl = fetch) {
  try {
    const response = await fetchImpl("/api/entries/delete", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ entryId, ...(withLinkedSplit ? { withLinkedSplit: true } : {}) }) });
    const answer = await response.json().catch(() => null);
    return response.ok ? { ok: true, error: "" } : { ok: false, error: isObject(answer) && typeof answer.error === "string" ? answer.error : "" };
  } catch {
    return { ok: false, error: "" };
  }
}

// ---- Link clear pairs (docs/flows/check-flow.md, "Link clear pairs") --------

/**
 * The preview of the clear pairs as the dialog reads it, or null when the
 * answer is not one.
 * @returns {{ total: number, cap: number, linkCount: number, remaining: number, firstMonth: string | null, lastMonth: string | null, pairs: Array<{ fromEntryId: string, toEntryId: string }>, rows: Array<{ fromEntryId: string, toEntryId: string, date: string, amountMinor: number, currency: string, fromAccountName: string, toAccountName: string }> } | null}
 */
export function readClearPairsPreview(body) {
  if (!isObject(body) || body.ok !== true || !Array.isArray(body.pairs) || !Array.isArray(body.rows)) {
    return null;
  }
  const count = (value) => (Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0);
  const pairs = body.pairs
    .filter((pair) => isObject(pair) && typeof pair.fromEntryId === "string" && typeof pair.toEntryId === "string")
    .map((pair) => ({ fromEntryId: pair.fromEntryId, toEntryId: pair.toEntryId }));
  const rows = body.rows
    .filter((row) => isObject(row) && typeof row.fromEntryId === "string" && typeof row.toEntryId === "string" && typeof row.date === "string" && Number.isFinite(row.amountMinor))
    .map((row) => ({
      fromEntryId: row.fromEntryId,
      toEntryId: row.toEntryId,
      date: row.date,
      amountMinor: row.amountMinor,
      currency: typeof row.currency === "string" ? row.currency : "SGD",
      fromAccountName: typeof row.fromAccountName === "string" ? row.fromAccountName : "",
      toAccountName: typeof row.toAccountName === "string" ? row.toAccountName : ""
    }));
  return {
    total: count(body.total),
    cap: count(body.cap),
    linkCount: pairs.length,
    remaining: count(body.remaining),
    firstMonth: typeof body.firstMonth === "string" ? body.firstMonth : null,
    lastMonth: typeof body.lastMonth === "string" ? body.lastMonth : null,
    pairs,
    rows
  };
}

export function buildClearPairsPath({ viewId }) {
  const params = new URLSearchParams();
  if (viewId && viewId !== "household") params.set("view", viewId);
  const query = params.toString();
  return `/api/ledger-checkup/clear-pairs${query ? `?${query}` : ""}`;
}

// Throws on any failure: a preview that could not be read is never shown.
export async function requestClearPairsPreview({ viewId, signal = undefined, fetchImpl = fetch }) {
  const response = await fetchImpl(buildClearPairsPath({ viewId }), { cache: "no-store", signal, headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`The pairs request failed (${response.status}).`);
  }
  const preview = readClearPairsPreview(await response.json().catch(() => null));
  if (!preview) {
    throw new Error("The pairs answered with something this page cannot read.");
  }
  return preview;
}

/**
 * Links the pairs the person was shown. Resolves with how many were linked and
 * how many were skipped because they changed; throws when nothing was linked.
 * @returns {Promise<{ linked: number, skipped: number }>}
 */
export async function postLinkClearPairs(pairs, fetchImpl = fetch) {
  const response = await fetchImpl("/api/ledger-checkup/clear-pairs", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ pairs }) });
  const body = await response.json().catch(() => null);
  if (!response.ok || !isObject(body) || body.ok !== true || !Array.isArray(body.linked) || !Array.isArray(body.skipped)) {
    throw new Error(`The link failed (${response.status}).`);
  }
  return { linked: body.linked.length, skipped: body.skipped.length };
}
