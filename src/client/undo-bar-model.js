// The new look's one notice line (design.md "New look", "Undo bar"): what
// just happened in a few words and at most one action word ("deleted Cold
// Storage · undo", "couldn't refresh · try again"). Every undo and notice
// of the new look goes through one queue, so two never stack on screen and
// none covers the foot, the add button or a sheet's accent button.
//
// Pure and timer-injected so the unit tests drive the clock
// (tests/undo-bar-model.test.mjs). The view is undo-bar.jsx.
//
// An item:
//   { key, message, actionLabel?, action?, doneMessage?, timeoutMs?, replaces?, className?, onDismiss?, onDone? }
// - `action` runs the undo (or retry) and resolves to { ok, error? }: on ok
//   the line says `doneMessage` (or nothing) and leaves; on a refusal it
//   keeps the error in the line with no action, so nothing is tried twice.
// - `timeoutMs`: how long it stays (null: until dismissed, as the refresh
//   notice did). A timer pauses while the person is on the line (hover or
//   focus) and goes on with the time it had left when they leave it.
// - `replaces`: a source name; a new item from the same source drops the
//   older one (the trip note's one-at-a-time rule). Items from different
//   sources stack: the newest shows, and an older one comes back when the
//   newer leaves, if its own time is not up. So two quick deletes each keep
//   their own undo.

export const UNDO_BAR_TIMEOUT_MS = 9000;
// How long the "undone" words stay after a successful undo.
export const UNDO_BAR_DONE_MS = 2500;

let nextSerial = 0;

/**
 * @param {{ now?: () => number, setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (id: any) => void }} [clock]
 */
export function createUndoBarQueue(clock = {}) {
  const now = clock.now ?? (() => Date.now());
  const setTimer = clock.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = clock.clearTimer ?? ((id) => clearTimeout(id));
  /** @type {Array<any>} */
  let items = [];
  let paused = false;
  let snapshot = { current: null, count: 0 };
  const listeners = new Set();
  const timers = new Map();

  function publish() {
    const top = items.at(-1) ?? null;
    snapshot = { current: top ? { ...top } : null, count: items.length };
    for (const listener of [...listeners]) listener();
  }

  function stopTimer(serial) {
    if (timers.has(serial)) {
      clearTimer(timers.get(serial));
      timers.delete(serial);
    }
  }

  // Only the line on screen counts down; an older one waits underneath
  // with the time it had left.
  function armTop() {
    const top = items.at(-1);
    // The "undone" words leave on time even under the pointer.
    if (!top || (paused && top.state !== "done") || top.state === "working") return;
    const ms = top.state === "done" ? UNDO_BAR_DONE_MS : top.remainingMs;
    if (ms == null || timers.has(top.serial)) return;
    top.armedAt = now();
    timers.set(top.serial, setTimer(() => {
      timers.delete(top.serial);
      remove(top.serial, top.state === "done" ? "done" : "timeout");
    }, ms));
  }

  function freezeTop() {
    const top = items.at(-1);
    if (!top || !timers.has(top.serial) || top.state === "done") return;
    stopTimer(top.serial);
    if (top.state !== "done" && top.remainingMs != null && top.armedAt != null) {
      top.remainingMs = Math.max(0, top.remainingMs - (now() - top.armedAt));
    }
  }

  function remove(serial, reason) {
    const index = items.findIndex((item) => item.serial === serial);
    if (index < 0) return;
    const wasTop = index === items.length - 1;
    const [item] = items.splice(index, 1);
    stopTimer(serial);
    // A new line on top starts its own time: the pointer rested on the old
    // one, which is gone (no leave event comes from a removed line).
    if (wasTop) paused = false;
    item.onDismiss?.(reason);
    armTop();
    publish();
  }

  const queue = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,

    /** Shows a line; returns its key. */
    show(input) {
      freezeTop();
      paused = false;
      nextSerial += 1;
      const key = input.key ?? `undo-${nextSerial}`;
      // A line with the same key is the same notice again (a second
      // failure of the same refresh): it is updated, not stacked.
      const dropped = items.filter((item) => item.key === key || (input.replaces && item.replaces === input.replaces));
      items = items.filter((item) => !dropped.includes(item));
      for (const item of dropped) {
        stopTimer(item.serial);
        if (item.key !== key) item.onDismiss?.("replaced");
      }
      items.push({
        serial: nextSerial,
        key,
        message: String(input.message ?? ""),
        actionLabel: input.action ? String(input.actionLabel ?? "") : "",
        action: input.action ?? null,
        doneMessage: input.doneMessage ?? "",
        replaces: input.replaces ?? "",
        // The old notice's class, so its tests and styles still find it.
        className: input.className ?? "",
        onDismiss: input.onDismiss,
        onDone: input.onDone,
        state: "idle",
        error: "",
        remainingMs: input.timeoutMs === null ? null : Number(input.timeoutMs ?? UNDO_BAR_TIMEOUT_MS),
        armedAt: null
      });
      armTop();
      publish();
      return key;
    },

    /** Removes a line by key, as its close button does. */
    dismiss(key, reason = "dismissed") {
      const item = items.find((candidate) => candidate.key === key);
      if (item) remove(item.serial, reason);
    },

    /** Runs the line's action (undo, try again); one run at a time. */
    async run(key) {
      const item = items.find((candidate) => candidate.key === key);
      if (!item || !item.action || item.state === "working" || item.state === "done") return { ok: false };
      stopTimer(item.serial);
      item.state = "working";
      item.error = "";
      publish();
      let result;
      try {
        result = (await item.action()) ?? { ok: true };
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (!items.includes(item)) return result;
      if (result.ok) {
        item.state = "done";
        item.message = item.doneMessage || item.message;
        item.actionLabel = "";
        item.action = null;
        item.onDone?.(result);
        if (!item.doneMessage) {
          remove(item.serial, "done");
          return result;
        }
      } else {
        // A refusal stays in the line, with no action left to repeat it.
        item.state = "failed";
        item.error = result.error || "";
        item.actionLabel = "";
        item.action = null;
      }
      if (items.at(-1) === item) armTop();
      publish();
      return result;
    },

    /** While the person is on the line its time stands still. */
    pause() {
      if (paused) return;
      freezeTop();
      paused = true;
    },
    resume() {
      if (!paused) return;
      paused = false;
      armTop();
    },

    /** Everything goes (the new look turned off, a test). */
    clear() {
      for (const item of [...items]) remove(item.serial, "cleared");
    }
  };
  return queue;
}

// The one queue of the page: features push to it, the bar shows it.
export const undoBar = createUndoBarQueue();
