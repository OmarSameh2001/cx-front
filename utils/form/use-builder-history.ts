"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Undo, redo and saving by itself, for the form builder (T2.10.11).
//
// The page hands over a snapshot of everything it edits, a key that says
// whether two snapshots save the same (field ids aside), and how to put a
// snapshot back. Edits within half a second of each other are one step;
// twenty steps are kept. With `autosave` on, a change is saved two seconds
// after the last edit.

const STEPS = 20;
const GROUP_MS = 500;

export interface BuilderHistory {
  canUndo: boolean;
  canRedo: boolean;
  /** what is on the page isn't saved yet */
  dirty: boolean;
  undo: () => void;
  redo: () => void;
  /** a form was (re)loaded: the history starts over, and what loads is saved */
  markLoaded: () => void;
  /** a save went through. With the key of what was sent, that is what is
   * saved (edits made while it was on their way aren't); without, what the
   * page holds once the save is put back on it. */
  markSaved: (sentKey?: string) => void;
  keyOf: (snapshot: unknown) => string;
}

export function useBuilderHistory<S>({
  snapshot,
  keyOf,
  apply,
  save,
  autosave,
  delay = 2000,
}: {
  snapshot: S;
  keyOf: (s: S) => string;
  apply: (s: S) => void;
  save?: () => void;
  autosave: boolean;
  delay?: number;
}): BuilderHistory {
  const key = useMemo(() => keyOf(snapshot), [keyOf, snapshot]);
  const [history, setHistory] = useState<{ past: S[]; future: S[] }>({ past: [], future: [] });
  const [savedKey, setSavedKey] = useState<string | null>(null);
  // bumped by markLoaded/markSaved, so the baseline is taken even when
  // nothing on the page changed
  const [baselineTick, setBaselineTick] = useState(0);

  const latest = useRef({ snapshot, key, apply, save });
  const lastSeen = useRef<S | null>(null);
  const groupStart = useRef<S | null>(null);
  const groupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applying = useRef(false);
  const baseline = useRef<"load" | "save" | null>(null);

  useEffect(() => {
    latest.current = { snapshot, key, apply, save };
  });

  // a baseline (what is on the page now is what is saved), or an edit (the
  // step before it goes on the history, once edits pause)
  useEffect(() => {
    const before = lastSeen.current;
    lastSeen.current = latest.current.snapshot;
    const kind = baseline.current;
    if (kind) {
      baseline.current = null;
      groupStart.current = null;
      if (groupTimer.current) clearTimeout(groupTimer.current);
      const timer = setTimeout(() => {
        setSavedKey(latest.current.key);
        if (kind === "load") setHistory({ past: [], future: [] });
      }, 0);
      return () => clearTimeout(timer);
    }
    if (applying.current) {
      applying.current = false;
      return;
    }
    if (before === null) return;
    if (groupStart.current === null) groupStart.current = before;
    if (groupTimer.current) clearTimeout(groupTimer.current);
    groupTimer.current = setTimeout(() => {
      const start = groupStart.current;
      groupStart.current = null;
      if (start !== null) setHistory((h) => ({ past: [...h.past, start].slice(-STEPS), future: [] }));
    }, GROUP_MS);
  }, [baselineTick, key]);

  useEffect(() => () => {
    if (groupTimer.current) clearTimeout(groupTimer.current);
  }, []);

  // saving by itself, a while after the last edit. What the page holds is
  // tried once: a save the server refused would be refused again, so after
  // a failure the next try waits for another edit (or the retry button)
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!autosave || savedKey === null || key === savedKey || tried.current === key) return;
    const timer = setTimeout(() => {
      tried.current = key;
      latest.current.save?.();
    }, delay);
    return () => clearTimeout(timer);
  }, [autosave, delay, key, savedKey]);

  // leaving with unsaved edits asks first
  const dirty = savedKey !== null && key !== savedKey;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // the steps waiting to be grouped count as one already
  const pendingPast = useCallback((): S[] => {
    const start = groupStart.current;
    if (start === null) return history.past;
    if (groupTimer.current) clearTimeout(groupTimer.current);
    groupStart.current = null;
    return [...history.past, start].slice(-STEPS);
  }, [history.past]);

  const goTo = useCallback((target: S) => {
    const { key: now, apply: put } = latest.current;
    // putting back what is already there changes nothing, so no render would clear the flag
    applying.current = keyOf(target) !== now;
    put(target);
  }, [keyOf]);

  const undo = useCallback(() => {
    const past = pendingPast();
    if (past.length === 0) return;
    const target = past[past.length - 1];
    const now = latest.current.snapshot;
    goTo(target);
    setHistory((h) => ({ past: past.slice(0, -1), future: [now, ...h.future].slice(0, STEPS) }));
  }, [goTo, pendingPast]);

  const redo = useCallback(() => {
    const past = pendingPast();
    const [target, ...rest] = history.future;
    if (target === undefined) return;
    const now = latest.current.snapshot;
    goTo(target);
    setHistory({ past: [...past, now].slice(-STEPS), future: rest });
  }, [goTo, history.future, pendingPast]);

  // Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y (Cmd on a Mac); a text box keeps its own undo
  const keys = useRef({ undo, redo });
  useEffect(() => {
    keys.current = { undo, redo };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      const letter = e.key.toLowerCase();
      if (letter === "z" && !e.shiftKey) {
        e.preventDefault();
        keys.current.undo();
      } else if ((letter === "z" && e.shiftKey) || letter === "y") {
        e.preventDefault();
        keys.current.redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const markLoaded = useCallback(() => {
    baseline.current = "load";
    setBaselineTick((n) => n + 1);
  }, []);
  const markSaved = useCallback((sentKey?: string) => {
    // what was tried before belongs to an older draft: going back to it is an edit like any other
    tried.current = null;
    if (sentKey !== undefined) return setSavedKey(sentKey);
    baseline.current = "save";
    setBaselineTick((n) => n + 1);
  }, []);

  return {
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    dirty,
    undo,
    redo,
    markLoaded,
    markSaved,
    keyOf: keyOf as (snapshot: unknown) => string,
  };
}
