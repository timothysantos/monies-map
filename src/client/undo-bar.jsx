import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { undoBarCopy as copy } from "./copy/undo-bar-copy";
import { undoBar } from "./undo-bar-model";
import "./new-look-undo.css";

// The new look's one notice line (design.md "New look", "Undo bar"): one
// line on a hairline just above the foot and the add button, "deleted Cold
// Storage · undo". The queue is undo-bar-model.js; features push to
// `undoBar`, and this host draws the line on top. It comes with the new
// look's chunk (new-look.jsx), so the old look never loads it.
//
// While a sheet or dialog is open the page under it is inert (a modal),
// so the line goes inside that sheet, just above its top edge where there
// is room (else at the top of the screen), and never over its buttons.
// The words are announced politely; the time stands still while the
// pointer or focus is on the line.

const SHEET_SELECTOR = "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']";
const BAR_ROOM = 64;

// The top open modal sheet or dialog; a popover or menu (inside a popper
// wrapper) is not one, the page stays live under it.
function topOpenSheet() {
  const open = [...document.querySelectorAll(SHEET_SELECTOR)]
    .filter((element) => !element.closest("[data-radix-popper-content-wrapper]"));
  return open.length ? /** @type {HTMLElement} */ (open[open.length - 1]) : null;
}

// Where the line goes: the open sheet, or the page.
function useBarContainer(active) {
  const [sheet, setSheet] = useState(/** @type {HTMLElement | null} */ (null));
  useLayoutEffect(() => {
    if (!active) {
      setSheet(null);
      return undefined;
    }
    const read = () => setSheet((current) => {
      const next = topOpenSheet();
      return next === current ? current : next;
    });
    read();
    // A sheet that opens or closes while the line shows moves it.
    const observer = new MutationObserver(read);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    return () => observer.disconnect();
  }, [active]);
  return sheet;
}

// In a sheet: just above its top edge when that leaves room, else at the
// top of the screen. Returns the inline style for the line.
function useSheetPlacement(sheet) {
  const [style, setStyle] = useState(/** @type {Record<string, string> | undefined} */ (undefined));
  useLayoutEffect(() => {
    if (!sheet) {
      setStyle(undefined);
      return undefined;
    }
    const place = () => {
      const top = sheet.getBoundingClientRect().top;
      setStyle(top >= BAR_ROOM
        ? { bottom: `${Math.round(window.innerHeight - top)}px`, top: "auto" }
        : { top: "calc(env(safe-area-inset-top, 0px) + 4px)", bottom: "auto" });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(sheet);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [sheet]);
  return style;
}

/**
 * The line itself, for a queue item ({ key, message, actionLabel, state, error }).
 * @param {{ item: any, onAction: (key: string) => void, onDismiss: (key: string) => void, onPause: () => void, onResume: () => void, style?: any, inSheet?: boolean }} props
 */
export function UndoBarLine({ item, onAction, onDismiss, onPause, onResume, style = undefined, inSheet = false }) {
  // The words go in after the line is in place, so a screen reader hears
  // them as a change of a live region it already knows.
  const [spoken, setSpoken] = useState("");
  const words = item ? (item.state === "failed" && item.error ? item.error : item.message) : "";
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setSpoken(words));
    return () => window.cancelAnimationFrame(frame);
  }, [words]);
  if (!item) return null;
  const working = item.state === "working";
  return (
    <div
      className={`nl-undo-bar${item.className ? ` ${item.className}` : ""}${inSheet ? " is-in-sheet" : ""}${item.state === "failed" ? " is-failed" : ""}`}
      data-undo-bar={item.key}
      style={style}
      onPointerEnter={onPause}
      onPointerLeave={onResume}
      onFocus={onPause}
      onBlur={(event) => {
        if (!event.currentTarget.contains(/** @type {Node | null} */ (event.relatedTarget))) onResume();
      }}
    >
      <span className="nl-undo-bar-text" role="status" aria-live="polite" aria-atomic="true">{spoken}</span>
      {item.actionLabel ? (
        <button type="button" className="nl-undo-bar-action" disabled={working} aria-busy={working || undefined} onClick={() => onAction(item.key)}>
          {working ? copy.working : item.actionLabel}
        </button>
      ) : null}
      <button type="button" className="nl-undo-bar-close" aria-label={copy.dismiss} disabled={working} onClick={() => onDismiss(item.key)}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}

/**
 * The new look's host for the line. App passes the background refresh
 * notice (use-refresh-notice.js) so "couldn't refresh · try again" is the
 * same line, with the notice's own rules: it stays until dismissed, a
 * route change clears it, and try again reruns every failed refresh.
 * @param {{ refreshNotice?: { id: number } | null, refreshNoticeOwner?: { retry: () => void, dismiss: () => void } | null }} props
 */
export function UndoBarHost({ refreshNotice = null, refreshNoticeOwner = null }) {
  const { current } = useSyncExternalStore(undoBar.subscribe, undoBar.getSnapshot, undoBar.getSnapshot);
  const ownerRef = useRef(refreshNoticeOwner);
  ownerRef.current = refreshNoticeOwner;
  const noticeId = refreshNotice?.id ?? null;

  useEffect(() => {
    if (noticeId == null) {
      undoBar.dismiss("refresh-notice", "cleared");
      return;
    }
    undoBar.show({
      key: "refresh-notice",
      className: "refresh-failure-notice",
      message: copy.refreshFailed,
      actionLabel: copy.refreshAgain,
      timeoutMs: null,
      action: async () => {
        ownerRef.current?.retry();
        return { ok: true };
      },
      onDismiss: (reason) => {
        if (reason === "dismissed") ownerRef.current?.dismiss();
      }
    });
  }, [noticeId]);

  // Nothing stays behind when the new look goes (the switch turned off).
  useEffect(() => () => undoBar.clear(), []);

  const sheet = useBarContainer(Boolean(current));
  const style = useSheetPlacement(sheet);
  if (!current || typeof document === "undefined") return null;
  return createPortal(
    <UndoBarLine
      item={current}
      inSheet={Boolean(sheet)}
      style={style}
      onAction={(key) => void undoBar.run(key)}
      onDismiss={(key) => undoBar.dismiss(key)}
      onPause={() => undoBar.pause()}
      onResume={() => undoBar.resume()}
    />,
    sheet ?? document.body
  );
}
