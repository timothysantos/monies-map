import { useEffect, useRef } from "react";

// Tap or hold on one element (design.md "New look", "Gestures"): a press
// kept for HOLD_MS without moving is a hold, and the click that follows its
// release is swallowed, so a hold never also taps. The tap itself stays a
// plain click, so a keyboard, a mouse and a screen reader all reach it.
export const HOLD_MS = 450;
const MOVE_TOLERANCE_PX = 10;

/**
 * @param {{
 *   onHold: (point: { clientX: number, clientY: number }) => void,
 *   onHoldMove?: (point: { clientX: number, clientY: number }) => void,
 *   onRelease?: (point: { clientX: number, clientY: number } | null) => void,
 *   disabled?: boolean
 * }} handlers
 */
export function useHold({ onHold, onHoldMove = undefined, onRelease = undefined, disabled = false }) {
  const press = useRef(/** @type {null | { x: number, y: number, held: boolean, timer: number }} */ (null));
  const swallowClick = useRef(false);
  const latest = useRef({ onHold, onHoldMove, onRelease });
  latest.current = { onHold, onHoldMove, onRelease };

  useEffect(() => () => {
    if (press.current) window.clearTimeout(press.current.timer);
  }, []);

  const end = (point) => {
    const current = press.current;
    press.current = null;
    if (!current) return;
    window.clearTimeout(current.timer);
    if (current.held) {
      swallowClick.current = true;
      latest.current.onRelease?.(point);
    }
  };

  if (disabled) return {};
  return {
    onPointerDown(event) {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      swallowClick.current = false;
      const point = { clientX: event.clientX, clientY: event.clientY };
      const current = { x: event.clientX, y: event.clientY, held: false, timer: 0 };
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      current.timer = window.setTimeout(() => {
        current.held = true;
        // Only a hold keeps the pointer: a tap's click must still reach
        // the child it landed on.
        try {
          target.setPointerCapture?.(pointerId);
        } catch {
          // The pointer is already gone: the release comes anyway.
        }
        latest.current.onHold(point);
      }, HOLD_MS);
      press.current = current;
    },
    onPointerMove(event) {
      const current = press.current;
      if (!current) return;
      const point = { clientX: event.clientX, clientY: event.clientY };
      if (current.held) {
        latest.current.onHoldMove?.(point);
      } else if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > MOVE_TOLERANCE_PX) {
        window.clearTimeout(current.timer);
        press.current = null;
      }
    },
    onPointerUp(event) {
      end({ clientX: event.clientX, clientY: event.clientY });
    },
    onPointerCancel() {
      end(null);
    },
    onClickCapture(event) {
      if (swallowClick.current) {
        swallowClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }
    },
    // A long press on a phone would open the browser's menu.
    onContextMenu(event) {
      event.preventDefault();
    }
  };
}
