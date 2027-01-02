"use client";

import { useId, useRef, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, primaryButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { ChartChoices, ChartKind, QuestionSummary } from "@/dto/results/results";
import { ResultsService } from "@/services/results/results";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const service = new ResultsService();
const same = (a: ChartKind[], b: ChartKind[]) => a.length === b.length && a.every((k) => b.includes(k));

/** Which charts the results show for each question, and which sections they leave out (T4.8.2). */
export function ChartsDialog({
  choices, questions, onDone, onClose,
}: {
  choices: ChartChoices;
  questions: QuestionSummary[];
  onDone: (saved: ChartChoices) => void;
  onClose: () => void;
}) {
  const t = useTranslations("results.charts");
  const tc = useTranslations("common");
  const titleId = useId();
  const box = useRef<HTMLFormElement>(null);
  const [chosen, setChosen] = useState<Record<string, ChartKind[]>>(() => Object.fromEntries(choices.questions.map((q) => [q.key, q.charts])));
  const [hidden, setHidden] = useState<number[]>(() => choices.sections.filter((s) => s.hidden).map((s) => s.id));
  const [busy, setBusy] = useState(false);
  useDialog(box, onClose, !busy);

  const textOf = (key: string) => questions.find((q) => q.key === key)?.question ?? key;
  const drawn = choices.questions.filter((q) => q.kinds.length > 0);
  const groups = [
    { id: null, title: "", questions: drawn.filter((q) => !choices.sections.some((s) => s.id === q.section_id)) },
    ...choices.sections.map((s) => ({ id: s.id, title: s.title, questions: drawn.filter((q) => q.section_id === s.id) })),
  ].filter((g) => g.questions.length > 0);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      // one that shows its usual charts isn't a choice: it follows them if they change
      const changed = choices.questions.filter((q) => !same(chosen[q.key], q.usual));
      const saved = await service.saveCharts(
        choices.form_id,
        // in the order they are offered in
        { questions: Object.fromEntries(changed.map((q) => [q.key, q.kinds.filter((k) => chosen[q.key].includes(k))])), hidden_sections: hidden },
        choices.etag,
      );
      showSuccessToast(t("saved"));
      onDone(saved);
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : tc("unknownError"));
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <form
        ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={(e) => void send(e)}
        className="flex max-h-full w-full max-w-2xl flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <h2 id={titleId} className="text-lg font-semibold text-foreground">{t("title")}</h2>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
        {groups.map((group) => {
          const shown = group.id === null || !hidden.includes(group.id);
          return (
            <section key={group.id ?? "none"} className="flex flex-col gap-2">
              {group.id !== null && (
                <label className="flex cursor-pointer items-center gap-2 rounded-md p-1 text-sm font-semibold text-foreground hover:bg-accent">
                  <input
                    type="checkbox" checked={shown} disabled={busy} className="cursor-pointer"
                    onChange={() => setHidden(shown ? [...hidden, group.id!] : hidden.filter((s) => s !== group.id))}
                  />
                  <bdi>{group.title || t("section")}</bdi>
                </label>
              )}
              {shown && group.questions.map((q) => (
                <fieldset key={q.key} disabled={busy} className="flex flex-col gap-1 rounded-md border border-border p-3">
                  <legend className="px-1 text-sm text-foreground"><bdi>{textOf(q.key)}</bdi></legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {q.kinds.map((kind) => (
                      <label key={kind} className="inline-flex cursor-pointer items-center gap-2 rounded-md px-1 text-sm text-foreground hover:bg-accent">
                        <input
                          type="checkbox" checked={chosen[q.key].includes(kind)} className="cursor-pointer"
                          onChange={(e) => setChosen({ ...chosen, [q.key]: e.target.checked ? [...chosen[q.key], kind] : chosen[q.key].filter((k) => k !== kind) })}
                        />
                        {t(`kinds.${kind}`)}
                      </label>
                    ))}
                  </div>
                  {chosen[q.key].length === 0 && <p className="text-xs text-muted-foreground">{t("questionHidden")}</p>}
                </fieldset>
              ))}
            </section>
          );
        })}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button" className={`${button} me-auto`} disabled={busy}
            onClick={() => {
              setChosen(Object.fromEntries(choices.questions.map((q) => [q.key, q.usual])));
              setHidden([]);
            }}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            {t("reset")}
          </button>
          <button type="button" onClick={onClose} disabled={busy} className={button}>{tc("cancel")}</button>
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? tc("saving") : tc("save")}
          </button>
        </div>
      </form>
    </div>
  );
}
