"use client";

import { useTranslations } from "next-intl";

import type { PlotNote } from "@/utils/visualisation/plot";

/** What the chart leaves out, so nobody takes a part for the whole. */
export function ChartNotes({ notes }: { notes: PlotNote[] }) {
  const t = useTranslations("visualisation.notes");
  if (notes.length === 0) return null;
  return (
    <ul className="shrink-0 space-y-0.5 text-xs text-muted-foreground">
      {notes.map((note) => (
        <li key={note.kind}>
          {note.kind === "truncated"
            ? t("truncated", { shown: note.shown })
            : note.kind === "series" || note.kind === "categories"
              ? t(note.kind, { shown: note.shown, total: note.total })
              : note.kind === "noPlace" || note.kind === "noPoint"
                ? t(note.kind, { count: note.count })
                : t(note.kind)}
        </li>
      ))}
    </ul>
  );
}
