// A bottom sheet's Save bar and focused field stay above the phone keyboard:
// iPhone Safari keeps the layout viewport when the keyboard opens and only
// shrinks the visual viewport, so a sheet fixed to the bottom would sit
// under the keyboard. The sheet lifts itself by the keyboard's height.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { attachKeyboardInset, keyboardFrameFor, keyboardInsetFor } from "../src/client/use-keyboard-inset.js";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

test("the inset is the part of the layout viewport the keyboard covers", () => {
  // iPhone 13: 664 px tall, a 336 px keyboard.
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 328, viewportOffsetTop: 0, scale: 1 }), 336);
  // Safari scrolled the visual viewport down to the focused field.
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 328, viewportOffsetTop: 40, scale: 1 }), 296);
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 327.6, viewportOffsetTop: 0, scale: 1 }), 336);
});

test("no keyboard, a toolbar wobble or a pinch zoom never lifts the sheet", () => {
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 664, viewportOffsetTop: 0, scale: 1 }), 0);
  // The toolbar collapsing or a rounding difference is not a keyboard.
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 620, viewportOffsetTop: 0, scale: 1 }), 0);
  // Zoomed in, the visual viewport is small for another reason.
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 300, viewportOffsetTop: 120, scale: 2 }), 0);
  // A visual viewport taller than the layout (overscroll) is not negative.
  assert.equal(keyboardInsetFor({ layoutHeight: 664, viewportHeight: 700, viewportOffsetTop: 0, scale: 1 }), 0);
});

// What a real iPhone reports (iOS 18 Simulator, iPhone 16 Pro, the Ask
// message box focused): Safari shrinks window.innerHeight along with the
// visual viewport and scrolls the page 262 px to bring the field up, while
// the layout viewport (documentElement.clientHeight) keeps its 678 px. An
// inset taken from innerHeight was always 0, so nothing ever lifted.
test("a real iPhone keyboard: innerHeight shrinks too, the layout viewport does not", () => {
  const { win, viewport, fire, runFrames } = fakeWindow({ innerHeight: 678 });
  win.document.documentElement = { clientHeight: 678 };
  const page = fakeElement(win);
  const flags = [];
  page.toggleAttribute = (name, on) => flags.push([name, on]);
  attachKeyboardInset(page, win, { scrollFocused: false });

  win.innerHeight = 416;
  viewport.height = 410;
  viewport.offsetTop = 262;
  fire("resize");
  runFrames();
  // The visual viewport ends 6 px above the layout viewport's bottom.
  assert.equal(page.style.get("--keyboard-inset"), "6px");
  assert.equal(page.style.get("--keyboard-visible-height"), "410px");
  assert.deepEqual(flags.at(-1), ["data-keyboard", true]);

  win.innerHeight = 678;
  viewport.height = 678;
  viewport.offsetTop = 0;
  fire("resize");
  runFrames();
  assert.equal(page.style.get("--keyboard-inset"), "0px");
  assert.equal(page.style.get("--keyboard-visible-height"), undefined);
  assert.deepEqual(flags.at(-1), ["data-keyboard", false]);
});

// Read off an iPhone SE simulator (iOS 18): after a scroll Safari collapses
// its address bar and places fixed elements in a 625 px box, while
// documentElement.clientHeight stays at the 547 px of the toolbars-shown
// page. Measured against 547, every bottom sheet sat 78 px under the keyboard.
test("a collapsed Safari address bar: the layout height is the box fixed elements sit in, measured", () => {
  const { win, viewport, fire, runFrames } = fakeWindow({ innerHeight: 547 });
  const probes = [];
  win.document = {
    documentElement: { clientHeight: 547 },
    body: { appendChild: (node) => { node.isConnected = true; probes.push(node); } },
    createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, isConnected: false, offsetHeight: 625 })
  };
  const sheet = fakeElement(win);
  attachKeyboardInset(sheet, win, { scrollFocused: false });
  assert.equal(probes.length, 1, "one invisible fixed probe measures the box");
  assert.match(probes[0].style.cssText, /position:fixed/);

  viewport.height = 321;
  viewport.offsetTop = 52;
  fire("resize");
  runFrames();
  // 625 - 321 - 52: the sheet's bottom lands on the keyboard's top edge.
  assert.equal(sheet.style.get("--keyboard-inset"), "252px");
  assert.equal(sheet.style.get("--keyboard-visible-height"), "321px");
});

test("negative: with no document to measure in, the taller of innerHeight and clientHeight is the layout height", () => {
  const { win, viewport, fire, runFrames } = fakeWindow({ innerHeight: 625 });
  win.document.documentElement = { clientHeight: 547 };
  const sheet = fakeElement(win);
  attachKeyboardInset(sheet, win, { scrollFocused: false });
  viewport.height = 321;
  viewport.offsetTop = 128;
  fire("resize");
  runFrames();
  // Not 547 - 321 - 128 = 98 (78 px too low, under the keyboard).
  assert.equal(sheet.style.get("--keyboard-inset"), "176px");
});

test("the keyboard is told by how much the visual viewport shrank, not where Safari scrolled it", () => {
  // The page scrolled until the visual viewport nearly reaches the layout
  // bottom: the keyboard is up, the inset is what is left below it.
  assert.equal(keyboardInsetFor({ layoutHeight: 678, viewportHeight: 410, viewportOffsetTop: 262, scale: 1 }), 6);
  assert.deepEqual(keyboardFrameFor({ layoutHeight: 678, viewportHeight: 410, viewportOffsetTop: 262, scale: 1 }), { keyboard: true, inset: 6, visibleHeight: 410 });
  assert.deepEqual(keyboardFrameFor({ layoutHeight: 678, viewportHeight: 678, viewportOffsetTop: 0, scale: 1 }), { keyboard: false, inset: 0, visibleHeight: 0 });
  // Scrolled past the bottom (iOS overscroll) is never a negative inset.
  assert.equal(keyboardInsetFor({ layoutHeight: 678, viewportHeight: 410, viewportOffsetTop: 300, scale: 1 }), 0);
});

// A stand-in window: a visual viewport whose size the test sets, frames run
// when the test says, and an element that records its style and contents.
function fakeWindow({ innerHeight = 664 } = {}) {
  const listeners = new Map();
  const frames = [];
  const viewport = {
    height: innerHeight,
    offsetTop: 0,
    scale: 1,
    addEventListener: (type, listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    removeEventListener: (type, listener) => listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== listener))
  };
  const win = {
    innerHeight,
    visualViewport: viewport,
    document: { activeElement: null },
    requestAnimationFrame: (callback) => frames.push(callback),
    cancelAnimationFrame: () => {},
    HTMLElement: class {}
  };
  return {
    win,
    viewport,
    listenerCount: () => [...listeners.values()].reduce((sum, list) => sum + list.length, 0),
    fire: (type) => (listeners.get(type) ?? []).forEach((listener) => listener()),
    runFrames: () => frames.splice(0).forEach((callback) => callback())
  };
}

function fakeElement(win) {
  const style = new Map();
  const children = new Set();
  return {
    children,
    style: {
      setProperty: (name, value) => style.set(name, value),
      removeProperty: (name) => style.delete(name),
      get: (name) => style.get(name)
    },
    contains: (node) => children.has(node),
    focusable() {
      const field = Object.assign(new win.HTMLElement(), { scrolls: [], scrollIntoView(options) { this.scrolls.push(options); } });
      children.add(field);
      return field;
    }
  };
}

test("an attached sheet follows the keyboard: lifted while it shows, the focused field scrolled into view", () => {
  const { win, viewport, fire, runFrames, listenerCount } = fakeWindow();
  const sheet = fakeElement(win);
  const field = sheet.focusable();
  win.document.activeElement = field;

  const detach = attachKeyboardInset(sheet, win);
  assert.equal(sheet.style.get("--keyboard-inset"), "0px");
  assert.equal(listenerCount(), 2);

  // The keyboard opens: the visual viewport shrinks by 336 px.
  viewport.height = 328;
  fire("resize");
  assert.equal(sheet.style.get("--keyboard-inset"), "0px", "waits for the next frame");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-inset"), "336px");
  assert.deepEqual(field.scrolls, [{ block: "nearest" }]);

  // Safari scrolls the visual viewport: the inset follows, one frame per burst.
  viewport.offsetTop = 40;
  fire("scroll");
  fire("scroll");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-inset"), "296px");

  // The keyboard closes.
  viewport.height = 664;
  viewport.offsetTop = 0;
  fire("resize");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-inset"), "0px");

  detach();
  assert.equal(sheet.style.get("--keyboard-inset"), undefined);
  assert.equal(listenerCount(), 0);
});

test("onKeyboard hears the keyboard come up and go, once each, and goes quiet on detach", () => {
  const { win, viewport, fire, runFrames } = fakeWindow();
  const page = fakeElement(win);
  const heard = [];
  const detach = attachKeyboardInset(page, win, { scrollFocused: false, onKeyboard: (up) => heard.push(up) });
  // Negative: attaching with the keyboard down says nothing.
  assert.deepEqual(heard, []);
  viewport.height = 328;
  fire("resize");
  runFrames();
  // Safari scrolling while it stays up is not a new change.
  viewport.offsetTop = 40;
  fire("scroll");
  runFrames();
  assert.deepEqual(heard, [true]);
  // Detached with the keyboard up: it hears it go, so a held flag is released.
  detach();
  assert.deepEqual(heard, [true, false]);
  const second = [];
  const again = attachKeyboardInset(fakeElement(win), win, { scrollFocused: false, onKeyboard: (up) => second.push(up) });
  viewport.height = 328;
  viewport.offsetTop = 0;
  fire("resize");
  runFrames();
  viewport.height = 664;
  fire("resize");
  runFrames();
  again();
  assert.deepEqual(second, [true, false]);
});

test("a focused field outside the sheet, a pinch zoom or no visual viewport never moves anything", () => {
  const { win, viewport, fire, runFrames } = fakeWindow();
  const sheet = fakeElement(win);
  const outside = Object.assign(new win.HTMLElement(), { scrolls: [], scrollIntoView(options) { this.scrolls.push(options); } });
  win.document.activeElement = outside;
  attachKeyboardInset(sheet, win);
  viewport.height = 328;
  fire("resize");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-inset"), "336px");
  assert.deepEqual(outside.scrolls, []);

  viewport.scale = 2;
  fire("resize");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-inset"), "0px");

  const bare = fakeElement(win);
  const detach = attachKeyboardInset(bare, { ...win, visualViewport: null });
  assert.equal(bare.style.get("--keyboard-inset"), undefined);
  detach();
  assert.doesNotThrow(() => attachKeyboardInset(null, win)());
});

// Every bottom sheet with a BottomActions bar lifts above the keyboard:
// it is an EntryMobileSheet (which attaches the inset) or attaches it
// itself. The browser tests cannot open an iPhone keyboard, so this pins
// the wiring and the CSS that uses the inset.
test("every bottom sheet with a bottom bar lifts itself above the keyboard", () => {
  const clientDir = path.join(root, "src/client");
  const files = readdirSync(clientDir, { recursive: true }).map(String).filter((name) => /\.jsx?$/.test(name));
  const withBar = files.filter((name) => /<BottomActions\b/.test(read(`src/client/${name}`)));
  // The wide-screen inline editors (entries, split expenses) and the open
  // simplified settlement on the page are not sheets and have no keyboard.
  // The picker sheet, the Trips & events list and the shared states (cards and banners with one
  // primary action) have no field to type in, so no keyboard to lift above.
  // Usually shared's sheet only has ticks and buttons, no field to type in.
  // Pick a month (its new-look bar: close and Done) has only month tiles.
  // Ask's panel (Discard under a draft), plan draft and turn draft cards sit in the conversation, not in a sheet.
  const notSheets = new Set(["ask-panel.jsx", "ask-plan-draft-card.jsx", "ask-turn-cards.jsx", "entries-list.jsx", "splits-activity.jsx", "splits-checkpoint-panel.jsx", "splits-usually-shared.jsx", "picker-sheet.jsx", "summary-month-sheet.jsx", "trip-event-views.jsx", "ui-states.jsx"]);
  assert.deepEqual(withBar.sort(), ["ask-panel.jsx", "ask-plan-draft-card.jsx", "ask-turn-cards.jsx", "entries-list.jsx", "entries-panel.jsx", "entries-pick-splits.jsx", "entries-trip-events.jsx", "import-batch-bar.jsx", "import-preview-row-list.jsx", "mobile-context-sheet.jsx", "month-plan-sheet.jsx", "picker-sheet.jsx", "sheet-dialog.jsx", "splits-activity.jsx", "splits-archive-dialog.jsx", "splits-checkpoint-panel.jsx", "splits-dialogs.jsx", "splits-groups-sheet.jsx", "splits-history-dialog.jsx", "splits-usually-shared.jsx", "summary-month-sheet.jsx", "trip-event-edit-sheet.jsx", "trip-event-review-sheet.jsx", "trip-event-views.jsx", "ui-states.jsx"]);
  for (const name of withBar.filter((file) => !notSheets.has(file))) {
    const source = read(`src/client/${name}`);
    const lifted = /useKeyboardInset\(/.test(source) || /<EntryMobileSheet\b/.test(source);
    assert.ok(lifted, `${name} renders a bottom bar in a sheet that does not follow the keyboard`);
  }
  assert.match(read("src/client/entry-mobile-sheet.jsx"), /useKeyboardInset\(sheet\)/);
  assert.match(read("src/client/splits-dialogs.jsx"), /useKeyboardInset\(isMobileLayout \? content : null\)/);

  const styles = read("public/styles.css");
  for (const selector of [".entry-composer.entry-mobile-sheet {", ".note-dialog-content.split-dialog-content {"]) {
    const rule = styles.slice(styles.indexOf(selector), styles.indexOf("}", styles.indexOf(selector)));
    assert.match(rule, /bottom: var\(--keyboard-inset, 0px\)/, selector);
    assert.match(rule, /max-height: min\(calc\([^;]*- var\(--keyboard-inset, 0px\)\)/, selector);
    // Never taller than the area above the keyboard: a real iPhone also
    // scrolls the page, so the inset alone leaves the title and bar out of sight.
    assert.match(rule, /max-height: [^;]*calc\(var\(--keyboard-visible-height, 100dvh\) - 12px\)\)/, selector);
  }
});

// The searchable category sheet must not follow its result count: with the
// keyboard up it is as tall as the visible area (above the keyboard), so the
// search field and the list stay on screen however few rows match.
test("the visible height is what the keyboard leaves, and only while it is up", async () => {
  const { keyboardFrameFor } = await import("../src/client/use-keyboard-inset.js");
  assert.deepEqual(keyboardFrameFor({ layoutHeight: 664, viewportHeight: 328, viewportOffsetTop: 0, scale: 1 }), { keyboard: true, inset: 336, visibleHeight: 328 });
  assert.deepEqual(keyboardFrameFor({ layoutHeight: 664, viewportHeight: 327.6, viewportOffsetTop: 40, scale: 1 }), { keyboard: true, inset: 296, visibleHeight: 328 });
  assert.deepEqual(keyboardFrameFor({ layoutHeight: 664, viewportHeight: 664, viewportOffsetTop: 0, scale: 1 }), { keyboard: false, inset: 0, visibleHeight: 0 });
  assert.deepEqual(keyboardFrameFor({ layoutHeight: 664, viewportHeight: 300, viewportOffsetTop: 120, scale: 2 }), { keyboard: false, inset: 0, visibleHeight: 0 });
});

test("an attached sheet publishes the visible height and a keyboard flag; the category sheet attaches without scrolling the focused field", () => {
  const { win, viewport, fire, runFrames } = fakeWindow();
  const attributes = new Map();
  const sheet = { ...fakeElement(win), toggleAttribute: (name, on) => (on ? attributes.set(name, "") : attributes.delete(name)) };
  const field = sheet.focusable();
  win.document.activeElement = field;
  const detach = attachKeyboardInset(sheet, win, { scrollFocused: false });
  viewport.height = 328;
  fire("resize");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-visible-height"), "328px");
  assert.ok(attributes.has("data-keyboard"));
  assert.deepEqual(field.scrolls, [], "the sheet is already sized to the visible area");
  viewport.height = 400;
  fire("resize");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-visible-height"), "400px");
  viewport.height = 664;
  fire("resize");
  runFrames();
  assert.equal(sheet.style.get("--keyboard-visible-height"), undefined);
  assert.ok(!attributes.has("data-keyboard"));
  detach();

  assert.match(read("src/client/picker-sheet.jsx"), /useKeyboardInset\(categoryPick \? sheet : null, \{ scrollFocused: false \}\)/);
  const css = read("src/client/picker-sheet.css");
  assert.match(css.slice(css.indexOf(".is-category-sheet[data-keyboard]")), /var\(--keyboard-visible-height/);
  assert.match(css, /\.is-category-sheet \{[^}]*height: min\(70dvh/);
});
