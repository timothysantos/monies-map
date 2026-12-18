import { useEffect } from "react";

// iPhone Safari keeps the layout viewport when the keyboard opens and only
// shrinks the visual viewport, so a sheet fixed to the bottom of the layout
// viewport would sit under the keyboard with its Save bar. The sheet sets
// `--keyboard-inset` to the height the keyboard covers and lifts itself by
// it (public/styles.css, "Mobile sheet"), then scrolls the focused field
// back into view inside its own scroll area. Smaller gaps (the toolbar
// collapsing) and a pinch zoom are not a keyboard.
//
// The layout height is the height of the box fixed elements are placed in,
// measured with an invisible fixed probe. Neither window size gives it on a
// real iPhone: innerHeight shrinks with the keyboard in some states, and
// documentElement.clientHeight stays at the small (toolbars shown) height
// after Safari collapses its address bar, when fixed elements are placed in
// the taller box (an SE read 547 against 625, and every sheet sat 78 px
// under the keyboard). Whether the keyboard is up is told by how much the
// visual viewport shrank against it, never by where Safari scrolled it
// (tests/keyboard-inset.test.mjs, "a real iPhone keyboard").
const MIN_KEYBOARD_HEIGHT = 120;

function keyboardIsUp({ layoutHeight, viewportHeight, scale }) {
  return scale <= 1.01 && layoutHeight - viewportHeight >= MIN_KEYBOARD_HEIGHT;
}

export function keyboardInsetFor(viewport) {
  if (!keyboardIsUp(viewport)) {
    return 0;
  }
  return Math.max(0, Math.round(viewport.layoutHeight - viewport.viewportHeight - viewport.viewportOffsetTop));
}

/**
 * Whether the keyboard is up, the inset, and the height the keyboard leaves
 * visible (0 with no keyboard). A sheet that must not follow its content (the
 * category list, the Ask page) sizes itself to the visible height, anchored
 * to the bottom of the visible area.
 */
export function keyboardFrameFor(viewport) {
  const keyboard = keyboardIsUp(viewport);
  return { keyboard, inset: keyboardInsetFor(viewport), visibleHeight: keyboard ? Math.round(viewport.viewportHeight) : 0 };
}

const fixedProbes = new WeakMap();

/** The height of the box fixed elements are placed in (see the top of this file). */
function layoutHeightOf(win) {
  const doc = win.document;
  const probed = fixedBoxHeight(doc);
  if (probed > 0) {
    return probed;
  }
  // No document to measure in (a stand-in window): the larger of the two.
  return Math.max(doc?.documentElement?.clientHeight || 0, win.innerHeight || 0);
}

function fixedBoxHeight(doc) {
  if (!doc?.body || typeof doc.createElement !== "function") {
    return 0;
  }
  let probe = fixedProbes.get(doc);
  if (!probe || !probe.isConnected) {
    probe = doc.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.dataset.keyboardProbe = "";
    probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:100%;visibility:hidden;pointer-events:none";
    doc.body.appendChild(probe);
    fixedProbes.set(doc, probe);
  }
  return probe.offsetHeight || 0;
}

/**
 * Keeps `--keyboard-inset` on `element` in step with the phone keyboard
 * until the returned function detaches it, with `--keyboard-visible-height`
 * and a `data-keyboard` flag while the keyboard is up. `win` is the window (a
 * stand-in in tests). Without an element or a visual viewport it does
 * nothing. `scrollFocused: false` is for a sheet already sized to the visible
 * area: scrolling its field into view would only shift the sheet's own head
 * out of sight.
 * @param {HTMLElement | null} element
 * @param {any} [win]
 * `onKeyboard` hears each change of the keyboard being up, and false on detach.
 * @param {{ scrollFocused?: boolean, onKeyboard?: (up: boolean) => void }} [options]
 * @returns {() => void}
 */
export function attachKeyboardInset(element, win = typeof window === "undefined" ? null : window, { scrollFocused = true, onKeyboard } = {}) {
  const viewport = win?.visualViewport ?? null;
  if (!element || !viewport) {
    return () => {};
  }
  let lastInset = -1;
  let lastVisible = -1;
  let lastKeyboard = false;
  let frame = 0;
  const update = () => {
    frame = 0;
    const { keyboard, inset, visibleHeight } = keyboardFrameFor({
      layoutHeight: layoutHeightOf(win),
      viewportHeight: viewport.height,
      viewportOffsetTop: viewport.offsetTop,
      scale: viewport.scale ?? 1
    });
    if (inset === lastInset && visibleHeight === lastVisible) {
      return;
    }
    lastInset = inset;
    lastVisible = visibleHeight;
    element.style.setProperty("--keyboard-inset", `${inset}px`);
    if (keyboard) {
      element.style.setProperty("--keyboard-visible-height", `${visibleHeight}px`);
    } else {
      element.style.removeProperty("--keyboard-visible-height");
    }
    element.toggleAttribute?.("data-keyboard", keyboard);
    if (keyboard !== lastKeyboard) {
      lastKeyboard = keyboard;
      onKeyboard?.(keyboard);
    }
    const focused = win.document.activeElement;
    if (scrollFocused && keyboard && focused instanceof win.HTMLElement && element.contains(focused)) {
      focused.scrollIntoView({ block: "nearest" });
    }
  };
  const schedule = () => {
    if (!frame) {
      frame = win.requestAnimationFrame(update);
    }
  };
  update();
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  return () => {
    viewport.removeEventListener("resize", schedule);
    viewport.removeEventListener("scroll", schedule);
    if (frame) {
      win.cancelAnimationFrame(frame);
    }
    element.style.removeProperty("--keyboard-inset");
    element.style.removeProperty("--keyboard-visible-height");
    element.toggleAttribute?.("data-keyboard", false);
    if (lastKeyboard) {
      lastKeyboard = false;
      onKeyboard?.(false);
    }
  };
}

/**
 * The hook every bottom sheet with a bottom bar uses (EntryMobileSheet, the
 * Splits expense dialog on a phone), so the bar and the focused field stay
 * above the keyboard.
 * @param {HTMLElement | null} element
 * @param {{ scrollFocused?: boolean }} [options]
 */
export function useKeyboardInset(element, options = undefined) {
  const scrollFocused = options?.scrollFocused;
  useEffect(() => attachKeyboardInset(element, undefined, { scrollFocused }), [element, scrollFocused]);
}
