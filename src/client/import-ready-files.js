// Files that look right: the background check of each queued file and
// "Save all" (DOMAIN.md "Ready File"). The rules live in
// import-ready-files-model.js; this module only runs them, one file at a
// time, through the same preview and commit requests the review uses.
import { useEffect, useRef, useState } from "react";

import { assessReadyFile, buildReadyFileCommit, findReasonsBeforePreview, prepareReadyFile } from "./import-ready-files-model";

// How long one background check may take before its file is marked as
// needing a look (a preview of a large statement takes a few seconds).
export const READY_CHECK_TIMEOUT_MS = 45_000;

/**
 * `promise`'s answer, or `fallback` once `ms` have passed without one.
 *
 * @template T, F
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {F} fallback
 * @returns {Promise<T | F>}
 */
export function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Previews one queued file as its review would and says whether it is
 * ready. A file that cannot be ready on its own facts (locked, a plain CSV,
 * an uncertain account...) is never sent. A failed preview is not ready.
 *
 * @param {{ item: object, accounts: object[], memory: object | null, ownerName: string, previewImport: (input: object) => Promise<{ preview: object }> }} input
 * @returns {Promise<{ item: object, assessment: { isReady: boolean, reasons: string[] }, commit: ReturnType<typeof buildReadyFileCommit> | null, prepared: object, preview: object | null }>}
 */
export async function checkReadyFile({ item, accounts, memory, ownerName, previewImport }) {
  const prepared = prepareReadyFile({ item, accounts, memory });
  const early = findReasonsBeforePreview({ item, resolutions: prepared.resolutions });
  if (early.length) {
    return { item, prepared, preview: null, commit: null, assessment: { isReady: false, reasons: early } };
  }
  let preview = null;
  try {
    const data = await previewImport({
      sourceLabel: prepared.sourceLabel,
      sourceType: prepared.statementImportMeta.sourceType,
      rows: prepared.parsed.rows,
      defaultAccountName: prepared.defaultAccountName,
      ownerName,
      statementCheckpoints: prepared.statementCheckpoints,
      statementFixes: [],
      chargedAgainReplacedIds: [],
      diagnosticContext: {
        source: "import_ready_check",
        action: `Check import: ${prepared.sourceLabel} (${prepared.parsed.rows.length} rows, ${prepared.statementImportMeta.sourceType})`,
        previousAction: "",
        requestContext: {
          sourceType: prepared.statementImportMeta.sourceType,
          rowCount: prepared.parsed.rows.length,
          checkpointCount: prepared.statementCheckpoints.length
        }
      }
    });
    preview = data?.preview ?? null;
  } catch {
    preview = null;
  }
  const assessment = assessReadyFile({ item, prepared, preview, accounts });
  return {
    item,
    prepared,
    preview,
    assessment,
    commit: assessment.isReady ? buildReadyFileCommit({ item, prepared, preview, accounts }) : null
  };
}

/**
 * "Save all": each ready file in turn is checked again (an earlier save can
 * change what a later file matches), then saved through the commit request
 * its review would send, then handed to `afterCommit` (the habit fill-in).
 * The first file that is no longer ready, or whose save fails, stops the
 * run: the files saved before it stay saved, it and the files after it are
 * untouched. Each save is its own all-or-nothing commit, so a file is never
 * half saved.
 *
 * @param {object} input
 * @param {object[]} input.items the ready files, in the order to save them
 * @param {(item: object) => Promise<Awaited<ReturnType<typeof checkReadyFile>>>} input.recheck
 * @param {(request: object) => Promise<{ importId: string }>} input.commit
 * @param {(checked: object, commitResult: object) => Promise<unknown>} [input.afterCommit] never stops the run
 * @param {(progress: { index: number, total: number, item: object }) => void} [input.onProgress]
 * @returns {Promise<{ saved: { item: object, checked: object, commitResult: object, afterCommit: unknown }[], stopped: null | { item: object, reason: "changed" | "failed", message?: string, error?: unknown }, untouched: object[] }>}
 */
export async function saveReadyFiles({ items, recheck, commit, afterCommit = undefined, onProgress = undefined }) {
  const saved = [];
  for (const [index, item] of items.entries()) {
    onProgress?.({ index, total: items.length, item });
    let checked = null;
    try {
      checked = await recheck(item);
    } catch {
      checked = null;
    }
    if (!checked?.assessment?.isReady || !checked.commit?.request) {
      return { saved, stopped: { item, reason: "changed" }, untouched: items.slice(index) };
    }
    let commitResult;
    try {
      commitResult = await commit(checked.commit.request);
    } catch (error) {
      return { saved, stopped: { item, reason: "failed", message: error instanceof Error ? error.message : "", error }, untouched: items.slice(index) };
    }
    let afterResult = null;
    try {
      afterResult = await afterCommit?.(checked, commitResult);
    } catch {
      afterResult = null;
    }
    saved.push({ item, checked, commitResult, afterCommit: afterResult });
  }
  return { saved, stopped: null, untouched: [] };
}

/**
 * Checks every queued file that has not been checked yet, one at a time
 * (a phone reading thirty files sends one preview at once), and keeps only
 * each file's answer, never its preview. `recheck()` forgets every answer so
 * the files are checked again (after "Save all", when earlier months are
 * now saved).
 *
 * A check that does not answer within `timeoutMs` marks its file as needing
 * a look and the next one starts; a new `resetKey` drops every answer.
 *
 * @param {{ queue: object[], check: (item: object) => Promise<{ assessment: { isReady: boolean, reasons: string[] } }>, isEnabled: boolean, resetKey?: string, timeoutMs?: number }} input
 * @returns {{ assessments: Map<string, { isReady: boolean, reasons: string[] }>, recheck: () => void }}
 */
export function useReadyFileChecks({ queue, check, isEnabled, resetKey = "", timeoutMs = READY_CHECK_TIMEOUT_MS }) {
  const [assessments, setAssessments] = useState(() => new Map());
  // A change to what files match against (the accounts) drops every answer.
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  // Bumped when a check comes back for a round that was dropped, so the
  // next file starts.
  const [wake, setWake] = useState(0);
  const generationRef = useRef(0);
  const inFlightRef = useRef(/** @type {string | null} */ (null));
  const checkRef = useRef(check);
  checkRef.current = check;
  const queueKey = queue.map((item) => item.id).join("|");
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    generationRef.current += 1;
    setAssessments(new Map());
  }

  useEffect(() => {
    if (!isEnabled || inFlightRef.current) {
      return;
    }
    const next = queue.find((item) => !assessments.has(item.id));
    if (!next) {
      return;
    }
    const generation = generationRef.current;
    inFlightRef.current = next.id;
    void Promise.resolve()
      // A check that never answers is not ready, and the next file starts.
      .then(() => withTimeout(checkRef.current(next), timeoutMs, { assessment: { isReady: false, reasons: ["no_answer"] } }))
      .then((checked) => checked.assessment, () => ({ isReady: false, reasons: ["no_preview"] }))
      .then((assessment) => {
        inFlightRef.current = null;
        if (generation !== generationRef.current) {
          setWake((current) => current + 1);
          return;
        }
        setAssessments((current) => new Map(current).set(next.id, assessment));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- queueKey stands for the queue's files
  }, [assessments, isEnabled, queueKey, timeoutMs, wake]);

  return {
    assessments,
    recheck: () => {
      generationRef.current += 1;
      setAssessments(new Map());
    }
  };
}
