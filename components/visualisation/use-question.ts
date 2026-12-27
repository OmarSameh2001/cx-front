"use client";

import { useCallback, useEffect, useRef } from "react";
import toast from "react-hot-toast";

import { showConfirmToast } from "@/utils/toaster/toaster";

type Question = Parameters<typeof showConfirmToast>[0];

/** The question's first button, once it is on the page: cancel, so Enter alone changes nothing. */
function focusQuestion(stillAsked: () => boolean, tries = 20) {
  requestAnimationFrame(() => {
    if (!stillAsked()) return;
    const first = document.querySelector<HTMLElement>("[role=alertdialog] button");
    if (first) first.focus();
    else if (tries > 0) focusQuestion(stillAsked, tries - 1);
  });
}

/**
 * showConfirmToast for a component that may go away: the question goes with
 * it, and is never answered for it afterwards (another person may be signed in
 * by then). The keyboard is taken to it, from inside a dialog too, and back.
 */
export function useQuestion() {
  const alive = useRef(true);
  const open = useRef<string | null>(null);
  // what had the focus; asking again from the question itself doesn't change it
  const from = useRef<HTMLElement | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (open.current) toast.dismiss(open.current);
      open.current = null;
    };
  }, []);

  return useCallback((question: Question) => {
    const focused = document.activeElement as HTMLElement | null;
    if (!focused?.closest("[role=alertdialog]")) from.current = focused;
    const answered = (then?: () => void) => () => {
      if (!alive.current) return;
      open.current = null;
      if (from.current && document.contains(from.current)) from.current.focus();
      then?.();
    };
    open.current = showConfirmToast({ ...question, onConfirm: answered(question.onConfirm), onCancel: answered(question.onCancel) });
    focusQuestion(() => open.current !== null);
  }, []);
}
