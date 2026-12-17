import { useCallback, useEffect, useRef, useState } from "react";

import { declineHabit, requestDoneForYou, requestDoneGroupLines, requestEntryHabits, stopHabit, undoDoneForYou, undoImportFillIns } from "./ask-habits-api";
import { askHabitsCopy } from "./copy/ask-habits-copy";

// Ask's habits for the saved card (docs/flows/ask-flow.md "Hands-off"): one
// request when a saved entry's card opens (Ask applies what the safe set
// allows and says what is left to suggest), and the "Done for you" list for
// the last 30 days (one entry's lines, and each saved file's fill-ins as a
// group with Undo all). No AI; nothing here is a notification, and a failed
// request is simply no row.
//
// `applyCategory(name)` and `applyShare(groupId, firstPersonBasisPoints)` are
// the panel's own saved-card actions (the existing Entries and Splits
// commands), each returning whether it worked. `onChanged()` refreshes the
// panel's entry data after Ask did or undid something.
export function useAskHabits({ entryId, applyCategory, applyShare, onChanged, onApplied = undefined, onUndone = undefined }) {
  const [suggestion, setSuggestion] = useState(null);
  const [items, setItems] = useState([]);
  const [groups, setGroups] = useState([]);
  // A saved file's lines, by group, read when its row is opened.
  const [groupLines, setGroupLines] = useState(() => new Map());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const asked = useRef(new Set());
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const applied = useRef(onApplied);
  applied.current = onApplied;

  const reloadDone = useCallback(async (signal) => {
    const next = await requestDoneForYou({ signal });
    if (!signal?.aborted) {
      setItems(next.items);
      setGroups(next.groups);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void reloadDone(controller.signal);
    return () => controller.abort();
  }, [reloadDone]);

  useEffect(() => {
    if (!entryId || asked.current.has(entryId)) {
      return undefined;
    }
    asked.current.add(entryId);
    const controller = new AbortController();
    void requestEntryHabits(entryId, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || !result) {
        return;
      }
      setSuggestion(result.suggestion);
      if (result.done.length) {
        applied.current?.(result.done);
        void reloadDone();
        changed.current?.();
      }
    });
    return () => controller.abort();
  }, [entryId, reloadDone]);

  const apply = useCallback(async () => {
    if (!suggestion || busy) {
      return;
    }
    setBusy("apply");
    setError("");
    try {
      if (suggestion.category && !(await applyCategory(suggestion.category.categoryName))) {
        setError(askHabitsCopy.suggestion.failed);
        return;
      }
      if (suggestion.split && !(await applyShare(suggestion.split.groupId ?? "split-group-none", suggestion.split.firstPersonBasisPoints))) {
        setError(askHabitsCopy.suggestion.failed);
        return;
      }
      setSuggestion(null);
    } finally {
      setBusy("");
    }
  }, [applyCategory, applyShare, busy, suggestion]);

  const dismiss = useCallback(() => {
    if (!suggestion) {
      return;
    }
    // The cross is a "no": the habits it came from start again from nothing.
    for (const habitId of [suggestion.category?.habitId, suggestion.split?.habitId]) {
      if (habitId) void declineHabit(habitId);
    }
    setSuggestion(null);
    setError("");
  }, [suggestion]);

  const undo = useCallback(async (item) => {
    if (busy) {
      return false;
    }
    setBusy(item.id);
    setError("");
    try {
      const result = await undoDoneForYou(item.id);
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      setItems((current) => current.map((candidate) => (candidate.id === item.id ? { ...candidate, undone: true } : candidate)));
      if (item.groupId) {
        const lines = (groupLines.get(item.groupId) ?? []).map((line) => (line.id === item.id ? { ...line, undone: true } : line));
        setGroupLines((current) => new Map(current).set(item.groupId, lines));
        if (lines.length && lines.every((line) => line.undone)) {
          setGroups((current) => current.map((group) => (group.id === item.groupId ? { ...group, undone: true } : group)));
        }
      }
      onUndone?.(item);
      changed.current?.();
      return true;
    } finally {
      setBusy("");
    }
  }, [busy, groupLines, onUndone]);

  const loadGroupLines = useCallback(async (groupId) => {
    const lines = await requestDoneGroupLines(groupId);
    if (lines) setGroupLines((current) => new Map(current).set(groupId, lines));
  }, []);

  // Undo all for one saved file's fill-ins: one request, all or nothing.
  // Afterwards the list is read again, since a line the person had changed
  // since stays as it is.
  const undoGroup = useCallback(async (group) => {
    if (busy) {
      return false;
    }
    setBusy(group.id);
    setError("");
    try {
      const result = await undoImportFillIns(group.id);
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      // The group reads as undone; a line Undo all left keeps its Undo.
      setGroups((current) => current.map((candidate) => (candidate.id === group.id ? { ...candidate, undone: true } : candidate)));
      changed.current?.();
      if (groupLines.has(group.id)) void loadGroupLines(group.id);
      return true;
    } finally {
      setBusy("");
    }
  }, [busy, groupLines, loadGroupLines]);

  const stop = useCallback(async (item) => {
    if (busy || !item.habitId) {
      return false;
    }
    setBusy(item.id);
    setError("");
    try {
      const result = await stopHabit(item.habitId);
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      setItems((current) => current.map((candidate) => (candidate.habitId === item.habitId ? { ...candidate, habitId: "" } : candidate)));
      setGroupLines((current) => new Map([...current].map(([id, lines]) => [id, lines.map((line) => (line.habitId === item.habitId ? { ...line, habitId: "" } : line))])));
      return true;
    } finally {
      setBusy("");
    }
  }, [busy]);

  const reload = useCallback(() => void reloadDone(), [reloadDone]);

  return { suggestion, items, groups, groupLines, busy, error, apply, dismiss, undo, undoGroup, loadGroupLines, stop, reload };
}
