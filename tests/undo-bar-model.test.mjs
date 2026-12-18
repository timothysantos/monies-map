import assert from "node:assert/strict";
import test from "node:test";

import { UNDO_BAR_DONE_MS, UNDO_BAR_TIMEOUT_MS, createUndoBarQueue } from "../src/client/undo-bar-model.js";

// A hand-driven clock: timers fire only when the test moves time on.
function fakeClock() {
  let time = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimer(fn, ms) {
      nextId += 1;
      timers.set(nextId, { fn, at: time + ms });
      return nextId;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      const until = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
      }
      time = until;
    },
    pending: () => timers.size
  };
}

function setup() {
  const clock = fakeClock();
  const queue = createUndoBarQueue(clock);
  return { clock, queue, current: () => queue.getSnapshot().current };
}

test("a line shows its words and action, and leaves on its own after its time", () => {
  const { clock, queue, current } = setup();
  const dismissed = [];
  queue.show({ key: "a", message: "deleted Cold Storage", actionLabel: "undo", action: async () => ({ ok: true }), onDismiss: (reason) => dismissed.push(reason) });
  assert.equal(current().message, "deleted Cold Storage");
  assert.equal(current().actionLabel, "undo");
  clock.advance(UNDO_BAR_TIMEOUT_MS - 1);
  assert.equal(current().key, "a");
  clock.advance(1);
  assert.equal(current(), null);
  assert.deepEqual(dismissed, ["timeout"]);
});

test("timeoutMs null stays until dismissed, as the refresh notice did", () => {
  const { clock, queue, current } = setup();
  queue.show({ key: "refresh", message: "couldn't refresh", actionLabel: "try again", action: async () => ({ ok: true }), timeoutMs: null });
  clock.advance(10 * 60_000);
  assert.equal(current().key, "refresh");
  assert.equal(clock.pending(), 0);
  queue.dismiss("refresh");
  assert.equal(current(), null);
});

test("undo runs once, the line says what happened, then leaves", async () => {
  const { clock, queue, current } = setup();
  let runs = 0;
  let release;
  const done = [];
  queue.show({ key: "a", message: "took Grab off splits", actionLabel: "undo", doneMessage: "put back on splits", action: () => { runs += 1; return new Promise((resolve) => { release = resolve; }); }, onDone: () => done.push("a") });
  const first = queue.run("a");
  // A second tap while it runs does nothing.
  const second = await queue.run("a");
  assert.equal(second.ok, false);
  assert.equal(current().state, "working");
  // No timer runs out on a line that is working.
  clock.advance(UNDO_BAR_TIMEOUT_MS * 2);
  assert.equal(current().key, "a");
  release({ ok: true });
  await first;
  assert.equal(runs, 1);
  assert.deepEqual(done, ["a"]);
  assert.equal(current().message, "put back on splits");
  assert.equal(current().actionLabel, "", "nothing left to undo");
  clock.advance(UNDO_BAR_DONE_MS);
  assert.equal(current(), null);
});

test("a refused undo keeps the refusal in the line with no action to repeat it", async () => {
  const { queue, current } = setup();
  const done = [];
  queue.show({ key: "a", message: "deleted split", actionLabel: "undo", action: async () => ({ ok: false, error: "Its entry is now linked to another split." }), onDone: () => done.push("a") });
  const result = await queue.run("a");
  assert.equal(result.ok, false);
  assert.equal(current().state, "failed");
  assert.equal(current().error, "Its entry is now linked to another split.");
  assert.equal(current().actionLabel, "");
  assert.deepEqual(done, []);
  // A thrown error is a refusal too, never an unhandled rejection.
  queue.show({ key: "b", message: "x", actionLabel: "undo", action: async () => { throw new Error("offline"); } });
  assert.deepEqual(await queue.run("b"), { ok: false, error: "offline" });
});

test("two quick deletes: the newest shows, and each undoes its own record", async () => {
  const { clock, queue, current } = setup();
  const undone = [];
  queue.show({ key: "one", message: "deleted A", actionLabel: "undo", action: async () => { undone.push("A"); return { ok: true }; } });
  clock.advance(2000);
  queue.show({ key: "two", message: "deleted B", actionLabel: "undo", action: async () => { undone.push("B"); return { ok: true }; } });
  assert.equal(current().key, "two");
  assert.equal(queue.getSnapshot().count, 2);
  await queue.run("two");
  // B is undone and gone; A comes back with the time it had left.
  assert.equal(current().key, "one");
  await queue.run("one");
  assert.deepEqual(undone, ["B", "A"]);
  assert.equal(current(), null);
});

test("an older line waits underneath with the time it had left, and times out from there", () => {
  const { clock, queue, current } = setup();
  queue.show({ key: "one", message: "A", actionLabel: "undo", action: async () => ({ ok: true }) });
  clock.advance(3000);
  queue.show({ key: "two", message: "B", actionLabel: "undo", action: async () => ({ ok: true }) });
  clock.advance(UNDO_BAR_TIMEOUT_MS);
  assert.equal(current().key, "one", "B's time is up; A is back");
  clock.advance(UNDO_BAR_TIMEOUT_MS - 3000 - 1);
  assert.equal(current().key, "one");
  clock.advance(1);
  assert.equal(current(), null);
});

test("the same source replaces its older line (the trip note's one at a time)", () => {
  const { queue, current } = setup();
  const reasons = [];
  queue.show({ key: "trip-1", replaces: "trip", message: "put on Bali", onDismiss: (reason) => reasons.push(reason) });
  queue.show({ key: "split-1", message: "took Grab off splits" });
  queue.show({ key: "trip-2", replaces: "trip", message: "moved to Japan" });
  assert.equal(current().key, "trip-2");
  assert.equal(queue.getSnapshot().count, 2, "the split line stays underneath");
  assert.deepEqual(reasons, ["replaced"]);
});

test("the same key again updates the line instead of stacking a second", () => {
  const { queue, current } = setup();
  queue.show({ key: "refresh", message: "couldn't refresh", timeoutMs: null });
  queue.show({ key: "refresh", message: "couldn't refresh", timeoutMs: null });
  assert.equal(queue.getSnapshot().count, 1);
  assert.equal(current().key, "refresh");
});

test("while the person is on the line its time stands still", () => {
  const { clock, queue, current } = setup();
  queue.show({ key: "a", message: "A", actionLabel: "undo", action: async () => ({ ok: true }) });
  clock.advance(5000);
  queue.pause();
  clock.advance(60_000);
  assert.equal(current().key, "a");
  queue.resume();
  clock.advance(UNDO_BAR_TIMEOUT_MS - 5000 - 1);
  assert.equal(current().key, "a");
  clock.advance(1);
  assert.equal(current(), null);
});

test("a line with no action has no action word, and dismiss of an unknown key does nothing", () => {
  const { queue, current } = setup();
  queue.show({ key: "a", message: "moved 3 to Bali", actionLabel: "undo" });
  assert.equal(current().actionLabel, "");
  queue.dismiss("missing");
  assert.equal(current().key, "a");
  queue.clear();
  assert.equal(current(), null);
});

test("the undone words leave on time even while the pointer rests on the line", async () => {
  const { clock, queue, current } = setup();
  queue.show({ key: "b", message: "B", actionLabel: "undo", doneMessage: "B is back", action: async () => ({ ok: true }) });
  queue.show({ key: "a", message: "A", actionLabel: "undo", doneMessage: "A is back", action: async () => ({ ok: true }) });
  queue.pause();
  await queue.run("a");
  assert.equal(current().message, "A is back");
  clock.advance(UNDO_BAR_DONE_MS);
  // B is back on screen with the time it had left, counting again.
  assert.equal(current().key, "b");
  clock.advance(UNDO_BAR_TIMEOUT_MS);
  assert.equal(current(), null);
});

test("a pause ends with its line: the next line counts down even though no leave came", () => {
  const { clock, queue, current } = setup();
  queue.show({ key: "a", message: "A", actionLabel: "undo", action: async () => ({ ok: true }) });
  queue.pause();
  queue.dismiss("a");
  queue.show({ key: "b", message: "B", actionLabel: "undo", action: async () => ({ ok: true }) });
  clock.advance(UNDO_BAR_TIMEOUT_MS);
  assert.equal(current(), null);
});
