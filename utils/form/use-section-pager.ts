"use client";

import { useCallback, useMemo, useState } from "react";
import type { SectionTarget } from "@/dto/form/form";
import { isDisplayType } from "@/dto/form/form-field";
import { orderedSections, type Path } from "./logic";

interface PagerSection {
  id: number;
  title: string;
  description?: string | null;
  order?: number | null;
  next_section_id?: SectionTarget | null;
}

interface PagerField {
  id: number;
  type: string;
  section_id?: number | null;
}

/**
 * The longest start of `history` that is also the start of the path the
 * answers lead to. A live path always is; a restored one may predate an
 * edit to the form or the answers, and is cut where it stops matching.
 */
function followedPath(history: number[], ahead: number[]): number[] {
  if (ahead.length === 0) return [];
  const path = [ahead[0]];
  for (let i = 1; i < history.length && i < ahead.length; i++) {
    if (history[0] !== ahead[0] || history[i] !== ahead[i]) break;
    path.push(ahead[i]);
  }
  return path;
}

/**
 * One section per page, following the form's routes (E2.3). `logic` is the
 * path the current answers lead to (utils/form/logic.ts walk): the sections
 * from the first page to the end and the questions shown. `path` is the
 * pages visited so far, so Back returns to the page the respondent came
 * from. Pass null sections to disable paging.
 */
export function useSectionPager<S extends PagerSection>(
  sections: S[] | null,
  logic: Path,
  fields: PagerField[]
) {
  const ordered = useMemo(() => orderedSections(sections ?? []), [sections]);
  const [history, setHistory] = useState<number[]>([]);

  const ahead = sections && sections.length > 0 ? (logic.sections ?? []) : [];
  const path = followedPath(history.length > 0 ? history : ahead.slice(0, 1), ahead);
  const currentId = path.length > 0 ? path[path.length - 1] : null;
  const current = ordered.find((s) => s.id === currentId) ?? null;
  const nextId = currentId == null ? null : (ahead[path.length] ?? null);

  // questions shown on the pages already passed, so numbering follows the
  // path instead of jumping over skipped sections and hidden questions
  const passed = new Set(path.slice(0, -1));
  const questionsBefore = fields.filter(
    (f) =>
      f.section_id != null && passed.has(f.section_id) && !isDisplayType(f.type) && logic.shown.has(f.id)
  ).length;

  /** Puts back a saved path; it is trusted only as far as it still holds. */
  const restore = useCallback((saved: number[]) => setHistory(saved), []);

  return {
    path,
    current,
    questionsBefore,
    // no next section: this page gets Submit instead of Next
    isLast: nextId == null,
    canGoBack: path.length > 1,
    goNext: () => {
      if (nextId != null) setHistory([...path, nextId]);
    },
    goBack: () => {
      if (path.length > 1) setHistory(path.slice(0, -1));
    },
    /** Back to a page already visited, e.g. to fix an answer on it. */
    goTo: (sectionId: number) => {
      const at = path.indexOf(sectionId);
      if (at >= 0) setHistory(path.slice(0, at + 1));
    },
    /** Back to the first page (answers are kept). */
    reset: () => setHistory([]),
    restore,
  };
}
