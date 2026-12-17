import { Check, ChevronDown, ChevronRight, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { askHabitsCopy, fillInCounts } from "./copy/ask-habits-copy";

const copy = askHabitsCopy;

// When a line was done: "Today, 6:42 pm", "Yesterday, 9:05 am" or "12 Oct,
// 7:30 pm", in the browser's own time zone.
export function formatDoneWhen(isoTime, now = new Date()) {
  const when = new Date(isoTime);
  if (Number.isNaN(when.getTime())) {
    return "";
  }
  const dayStart = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysAgo = Math.round((dayStart(now) - dayStart(when)) / 86_400_000);
  const day = daysAgo === 0 ? copy.done.today : daysAgo === 1 ? copy.done.yesterday : when.toLocaleDateString("en-SG", { day: "numeric", month: "short" });
  return copy.done.when(day, when.toLocaleTimeString("en-SG", { hour: "numeric", minute: "2-digit" }));
}

// The one quiet suggestion under an entry's card: what its habits say, with
// a tick to do it and a cross for "not this time". It never moves anything
// by itself and never asks twice.
// While the card's chip row carries "Do this" (filled, first) and "Not this
// time", the row shows only the sentence; the tick and cross come back when
// the row is the only place to answer it (something newer owns the chips).
export function AskSuggestionRow({ suggestion, busy, error, onApply, onDismiss, inChips = false }) {
  if (!suggestion) {
    return null;
  }
  return (
    <div className="ask-habit-row" role="group" aria-label={copy.suggestion.group} data-ask-habit-suggestion>
      <p className="ask-habit-text">{suggestion.text}</p>
      {inChips ? null : (
        <div className="ask-habit-actions">
          <button type="button" className="ask-habit-button is-apply" aria-label={copy.suggestion.apply} title={copy.suggestion.apply} disabled={busy === "apply"} onClick={onApply}>
            <Check size={18} aria-hidden="true" />
          </button>
          <button type="button" className="ask-habit-button" aria-label={copy.suggestion.dismiss} title={copy.suggestion.dismiss} disabled={busy === "apply"} onClick={onDismiss}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      )}
      {error ? <p className="ask-habit-error" role="alert">{error}</p> : null}
    </div>
  );
}

// What Ask did by itself to this entry, right under its card, with Undo.
export function AskDoneInline({ items, busy, error, onUndo }) {
  const live = items.filter((item) => !item.undone);
  if (!live.length) {
    return null;
  }
  return (
    <div className="ask-habit-row is-done" role="group" aria-label={copy.done.inlineLabel} data-ask-done-inline>
      <ul className="ask-habit-lines">
        {live.map((item) => (
          <li key={item.id}>
            <span className="ask-habit-text">{item.summary}</span>
            <button type="button" className="ask-habit-undo" disabled={Boolean(busy)} onClick={() => void onUndo(item)}>
              <Undo2 size={14} aria-hidden="true" />
              {busy === item.id ? copy.done.undoing : copy.done.undo}
            </button>
          </li>
        ))}
      </ul>
      {error ? <p className="ask-habit-error" role="alert">{error}</p> : null}
    </div>
  );
}

// The last 30 days of what Ask did by itself: what, which entry, when, Undo,
// and Stop doing this for the habit behind it. Folded until opened. A saved
// file's fill-ins are one row ("18 entries from UOB activity") with Undo all;
// tapping it opens its lines, each with its own Undo. `openGroupId` (the
// Imports done card's "See them") opens the list on that file's row.
export function AskDoneForYou({ items, groups = [], groupLines = new Map(), busy, error, onUndo, onUndoGroup = undefined, onOpenGroup = undefined, onStop, openGroupId = "" }) {
  const [open, setOpen] = useState(Boolean(openGroupId));
  const [openGroups, setOpenGroups] = useState(() => new Set(openGroupId ? [openGroupId] : []));
  const sectionRef = useRef(/** @type {HTMLElement | null} */ (null));
  const hasTarget = groups.some((group) => group.id === openGroupId);
  useEffect(() => {
    if (!openGroupId || !hasTarget) return;
    setOpen(true);
    setOpenGroups((current) => (current.has(openGroupId) ? current : new Set([...current, openGroupId])));
    void onOpenGroup?.(openGroupId);
    sectionRef.current?.scrollIntoView({ block: "start" });
    // Once per way in; onOpenGroup is the hook's stable loader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasTarget, openGroupId]);
  if (!items.length && !groups.length) {
    return null;
  }
  const Chevron = open ? ChevronDown : ChevronRight;
  const rows = [
    ...groups.map((group) => ({ type: "group", at: group.at, group })),
    ...items.map((item) => ({ type: "item", at: item.at, item }))
  ].sort((left, right) => right.at.localeCompare(left.at));
  const toggleGroup = (id) => {
    if (!openGroups.has(id) && !groupLines.has(id)) void onOpenGroup?.(id);
    setOpenGroups((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <section ref={sectionRef} className="ask-done" aria-label={copy.done.title} data-ask-done-list>
      <button type="button" className="ask-done-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <span className="ask-done-title">{copy.done.title}</span>
        <span className="ask-done-count">{copy.done.count(items.length + groups.length)}</span>
        <Chevron size={16} aria-hidden="true" />
      </button>
      {open ? (
        <div className="ask-done-body">
          <p className="ask-done-hint">{copy.done.hint}</p>
          <ul className="ask-done-items">
            {rows.map((row) => (row.type === "item" ? (
              <DoneLine key={row.item.id} item={row.item} busy={busy} onUndo={onUndo} onStop={onStop} />
            ) : (
              <li key={row.group.id} className={`ask-done-item is-group${row.group.undone ? " is-undone" : ""}`} data-done-group={row.group.id}>
                <div className="ask-done-group-head">
                  <button type="button" className="ask-done-main ask-done-group-toggle" aria-expanded={openGroups.has(row.group.id)} onClick={() => toggleGroup(row.group.id)}>
                    <strong>{copy.done.groupTitle(row.group.entryCount, row.group.label)}</strong>
                    <small>{fillInCounts(row.group.categoryCount, row.group.splitCount)} · {formatDoneWhen(row.group.at)}</small>
                  </button>
                  {row.group.undone ? (
                    <span className="ask-done-state">{copy.done.undone}</span>
                  ) : (
                    <div className="ask-done-actions">
                      <button type="button" className="ask-habit-undo" disabled={Boolean(busy)} onClick={() => void onUndoGroup?.(row.group)}>
                        <Undo2 size={14} aria-hidden="true" />
                        {busy === row.group.id ? copy.done.undoing : copy.done.undoAll}
                      </button>
                    </div>
                  )}
                </div>
                {openGroups.has(row.group.id) && groupLines.get(row.group.id)?.length ? (
                  <ul className="ask-done-items ask-done-group-lines">
                    {groupLines.get(row.group.id).map((item) => <DoneLine key={item.id} item={item} busy={busy} onUndo={onUndo} onStop={onStop} />)}
                  </ul>
                ) : null}
              </li>
            )))}
          </ul>
          {error ? <p className="ask-habit-error" role="alert">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function DoneLine({ item, busy, onUndo, onStop }) {
  return (
    <li className={`ask-done-item${item.undone ? " is-undone" : ""}`} data-done-kind={item.kind}>
      <div className="ask-done-main">
        <strong>{item.summary}</strong>
        <small>{item.entryDescription} · {formatDoneWhen(item.at)}</small>
      </div>
      {item.undone ? (
        <span className="ask-done-state">{copy.done.undone}</span>
      ) : (
        <div className="ask-done-actions">
          <button type="button" className="ask-habit-undo" disabled={Boolean(busy)} onClick={() => void onUndo(item)}>
            <Undo2 size={14} aria-hidden="true" />
            {busy === item.id ? copy.done.undoing : copy.done.undo}
          </button>
          {item.habitId ? (
            <button type="button" className="ask-habit-stop" disabled={Boolean(busy)} onClick={() => void onStop(item)}>
              {copy.done.stop}
            </button>
          ) : null}
        </div>
      )}
    </li>
  );
}
