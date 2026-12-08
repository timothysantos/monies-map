// Ask's conversation scroll (design.md "Ask conversation scroll"): news goes
// to the bottom, but the top of the card or answer to read is never cut.
import assert from "node:assert/strict";
import test from "node:test";

import { isReadingBack, threadScrollTarget, watchReadingBack } from "../src/client/ask-thread-scroll.js";

test("a card taller than the room left keeps its top just under the header", () => {
  // A 600 px card that starts at 900 px in a conversation 1,560 px long,
  // shown 560 px tall: pinning the bottom would start the view at 1,000 px,
  // 100 px below the card's name and amount.
  assert.equal(threadScrollTarget({ scrollHeight: 1560, clientHeight: 560, focusTop: 900 }), 892);
});

test("a short item still sits on the chip row at the bottom", () => {
  assert.equal(threadScrollTarget({ scrollHeight: 1560, clientHeight: 560, focusTop: 1300 }), 1000);
});

test("with nothing to keep in view the conversation goes to its end", () => {
  assert.equal(threadScrollTarget({ scrollHeight: 1560, clientHeight: 560 }), 1000);
  assert.equal(threadScrollTarget({ scrollHeight: 1560, clientHeight: 560, focusTop: Number.NaN }), 1000);
});

test("never scrolls above the start or below the end", () => {
  assert.equal(threadScrollTarget({ scrollHeight: 400, clientHeight: 560, focusTop: 3 }), 0);
  assert.equal(threadScrollTarget({ scrollHeight: 1560, clientHeight: 560, focusTop: 4 }), 0);
});

test("reading back: more than 160 px above the end, never at or near it", () => {
  assert.equal(isReadingBack({ scrollHeight: 2000, clientHeight: 600, scrollTop: 1400 }), false);
  assert.equal(isReadingBack({ scrollHeight: 2000, clientHeight: 600, scrollTop: 1300 }), false);
  assert.equal(isReadingBack({ scrollHeight: 2000, clientHeight: 600, scrollTop: 900 }), true);
});

test("only the person's own scroll counts as reading back; the app's scroll to news and a sent message clear nothing they did not do", () => {
  const listeners = new Map();
  const on = (target) => (type, listener) => listeners.set(`${target}:${type}`, listener);
  const box = { scrollHeight: 2000, clientHeight: 600, scrollTop: 1400, addEventListener: on("box"), removeEventListener: () => {} };
  const win = {
    document: { scrollingElement: { scrollHeight: 0 } },
    getComputedStyle: () => ({ overflowY: "auto" }),
    addEventListener: on("win"),
    removeEventListener: () => {}
  };
  const watcher = watchReadingBack(box, win);

  // The app scrolls up (no touch, wheel or key first): not reading back.
  box.scrollTop = 500;
  listeners.get("box:scroll")();
  assert.equal(watcher.readingBack(), false);

  // The person drags the conversation up.
  listeners.get("box:touchmove")();
  listeners.get("box:scroll")();
  assert.equal(watcher.readingBack(), true);

  // Back near the end by their own hand: no longer reading back.
  box.scrollTop = 1380;
  listeners.get("box:wheel")();
  listeners.get("box:scroll")();
  assert.equal(watcher.readingBack(), false);

  // A typed letter is not a scroll key.
  watcher.reset();
  box.scrollTop = 500;
  listeners.get("win:keydown")({ type: "keydown", key: "a" });
  listeners.get("box:scroll")();
  assert.equal(watcher.readingBack(), false);

  // Sending a message clears it.
  listeners.get("win:keydown")({ type: "keydown", key: "PageUp" });
  listeners.get("box:scroll")();
  assert.equal(watcher.readingBack(), true);
  watcher.reset();
  assert.equal(watcher.readingBack(), false);
});
