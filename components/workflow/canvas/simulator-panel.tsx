"use client";

// "What would happen" (T4.4.2): sample answers, who sends it, what is decided
// on the way, and the steps a run of the draft on the screen would take.

import { useId, useState } from "react";
import { Loader2, Play, TriangleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";

import QuestionCard from "@/components/form/answer/question-card";
import { LookupPicker } from "@/components/workflow/settings/id-picker";
import { questionsOf } from "@/components/workflow/settings/sources";
import type { FormFieldRead } from "@/dto/form/form";
import { outputPorts, type WorkflowDocument, type WorkflowNode } from "@/dto/workflow/document";
import type { SimulationResult, SimulationStep } from "@/dto/workflow/simulation";
import type { WorkflowFormFields } from "@/dto/workflow/workflow";
import { LookupService } from "@/services/lookup/lookup";
import { WorkflowService } from "@/services/workflow/workflows";
import { showErrorToast } from "@/utils/toaster/toaster";
import { button, field, iconButton, primaryButton } from "./styles";
import { usePortLabel } from "./texts";

const service = new WorkflowService();
const lookups = new LookupService();
const findPeople = (text?: string) => lookups.employees(text, 50);

/** A result and the draft it is of. */
export interface Simulated {
  result: SimulationResult;
  document: WorkflowDocument;
}

type Named = { id: number; name: string } | null;

// those that need an upload or the form's own lookups
const LEFT_OUT = new Set(["file", "lookup"]);

const DECIDED = new Set<WorkflowNode["type"]>(["approval", "task", "form", "sub_workflow", "wait"]);

function choicesOf(node: WorkflowNode): string[] {
  if (node.type === "approval") return ["approved", node.config.on_reject === "return" ? "returned" : "rejected"];
  return outputPorts(node);
}

const answered = (value: unknown) =>
  value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);

export function SimulatorPanel({
  workflowId, document, form, names, simulated, onSimulated, onClose,
}: {
  workflowId: number;
  document: WorkflowDocument;
  form: WorkflowFormFields | null;
  names: Record<string, string>;
  simulated: Simulated | null;
  onSimulated: (next: Simulated | null) => void;
  onClose: () => void;
}) {
  const t = useTranslations("workflowCanvas.sim");
  const portLabel = usePortLabel();
  const base = useId();
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [requester, setRequester] = useState<Named>(null);
  const [unit, setUnit] = useState<Named>(null);
  const [subject, setSubject] = useState<Named>(null);
  const [score, setScore] = useState("");
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);

  const questions = questionsOf(form).filter((q) => !LEFT_OUT.has(q.type));
  const skipped = (form?.questions.length ?? 0) > questions.length;
  const decided = document.nodes.filter((n) => DECIDED.has(n.type) && choicesOf(n).length > 1);
  const outdated = simulated !== null && simulated.document !== document;
  // "" for the only way out of a step that just goes on
  const labelOf = (node: WorkflowNode | undefined, port: string) => (node ? (portLabel(node, port) ?? "") : "");

  async function run(event: React.FormEvent) {
    event.preventDefault();
    setRunning(true);
    try {
      const taken = decided.flatMap((n) =>
        // returned and left at that would start over without end: approved the next time
        choicesOf(n).includes(decisions[n.id])
          ? [[n.id, decisions[n.id] === "returned" ? ["returned", "approved"] : [decisions[n.id]]] as [string, string[]]]
          : [],
      );
      const result = await service.simulate(workflowId, {
        document,
        answers: Object.fromEntries(
          questions.flatMap((q) => (answered(answers[q.key!]) ? [[q.key!, answers[q.key!]]] : [])),
        ),
        requester_id: requester?.id ?? null,
        unit_id: unit?.id ?? null,
        subject_id: subject?.id ?? null,
        score: score.trim() === "" ? null : Number(score),
        decisions: Object.fromEntries(taken),
      });
      onSimulated({ result, document });
    } catch (e) {
      onSimulated(null);
      showErrorToast(e instanceof Error ? e.message : t("failed"));
    } finally {
      setRunning(false);
    }
  }

  const people = (step: SimulationStep) => {
    if (step.people.length === 0) return step.hidden_people > 0 ? t("hiddenOnly", { count: step.hidden_people }) : "";
    const named = step.people.map((p) => p.name).join(", ");
    return step.hidden_people > 0 ? `${named} ${t("others", { count: step.hidden_people })}` : named;
  };
  const result = simulated?.result;

  return (
    <section aria-labelledby={`${base}-title`} className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h2 id={`${base}-title`} className="text-base font-semibold text-foreground">{t("title")}</h2>
        <button type="button" className={`${iconButton} max-lg:hidden`} onClick={onClose} aria-label={t("close")} title={t("close")}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <p className="text-sm text-muted-foreground">{t("hint")}</p>

      <form onSubmit={(e) => void run(e)} className="flex flex-col gap-4">
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="text-sm font-semibold text-foreground">{t("answers")}</legend>
          {form === null && <p className="text-xs text-muted-foreground">{t("noForm")}</p>}
          {skipped && <p className="text-xs text-muted-foreground">{t("skipped")}</p>}
          {questions.map((q, i) => (
            <QuestionCard
              key={q.key}
              field={{ ...q, id: i + 1 } as unknown as FormFieldRead}
              value={answers[q.key!]}
              onChange={(value) => setAnswers((a) => ({ ...a, [q.key!]: value }))}
              disabled={running}
            />
          ))}
        </fieldset>
        {(
          [
            ["requester", requester, setRequester, findPeople, "anyPerson"],
            ["subject", subject, setSubject, findPeople, "anySubject"],
            ["unit", unit, setUnit, undefined, "anyUnit"],
          ] as const
        ).map(([key, value, set, find, none]) => (
          <div key={key} className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground" aria-hidden="true">{t(key)}</span>
            <LookupPicker
              kind="units"
              find={find}
              clearable
              value={value?.id ?? null}
              name={value?.name ?? null}
              placeholder={t(none)}
              label={t(key)}
              disabled={running}
              onPick={(id, name) => set({ id, name })}
              onClear={() => set(null)}
            />
          </div>
        ))}
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          {t("score")}
          <input type="number" className={field} value={score} onChange={(e) => setScore(e.target.value)} />
        </label>
        {decided.length > 0 && (
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-semibold text-foreground">{t("decisions")}</legend>
            {decided.map((n) => (
              <label key={n.id} className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                <span>{t("decisionFor", { step: names[n.id] })}</span>
                <select
                  className={field}
                  value={decisions[n.id] ?? choicesOf(n)[0]}
                  onChange={(e) => setDecisions((d) => ({ ...d, [n.id]: e.target.value }))}
                >
                  {choicesOf(n).map((port) => (
                    <option key={port} value={port}>{labelOf(n, port) || port}</option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
        )}
        <button type="submit" className={primaryButton} disabled={running} aria-busy={running}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          {running ? t("running") : t("run")}
        </button>
      </form>

      <div role="status" className="flex flex-col gap-3">
        {result && (
          <>
            <h3 className="border-t border-border pt-4 text-sm font-semibold text-foreground">{t("result")}</h3>
            {outdated && (
              <p className="flex items-start gap-2 rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("outdated")}
              </p>
            )}
            {result.form.problems.length > 0 && (
              <div className="text-sm text-destructive">
                <p className="font-medium">{t("problems")}</p>
                <ul className="list-disc ps-5">
                  {result.form.problems.map((p, i) => (
                    <li key={i} dir="auto">
                      {form?.questions.find((q) => q.key === p.field)?.question ?? p.field}: {p.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ol className="flex flex-col gap-2">
              {result.steps.map((step) => {
                const node = simulated.document.nodes.find((n) => n.id === step.node_id);
                return (
                  <li key={step.n} className="rounded-md border border-border p-2 text-sm">
                    <p className="break-words font-medium text-foreground">
                      {step.n}. <bdi>{step.title || names[step.node_id]}</bdi>
                      {step.port !== null && labelOf(node, step.port) !== "" && (
                        <span className="font-normal text-muted-foreground"> · <bdi>{labelOf(node, step.port)}</bdi></span>
                      )}
                      {step.status === "assumed" && <span className="font-normal text-muted-foreground"> ({t("assumed")})</span>}
                    </p>
                    {people(step) && <p dir="auto" className="break-words text-muted-foreground">{people(step)}</p>}
                    {step.flags.map((flag) => (
                      <p key={flag} className="text-xs text-foreground">{t(`flag.${flag}`)}</p>
                    ))}
                    {step.detail && <p dir="auto" className="break-words text-xs text-muted-foreground">{step.detail}</p>}
                  </li>
                );
              })}
            </ol>
            {result.stopped && (
              <p dir="auto" className="text-sm font-medium text-destructive">{t("stopped", { reason: result.stopped.message })}</p>
            )}
            {result.outcome && <p className="text-sm font-medium text-foreground">{t("ends", { outcome: t(`outcome.${result.outcome}`) })}</p>}
            {result.score !== null && <p className="text-sm text-muted-foreground">{t("score_result", { score: result.score })}</p>}
          </>
        )}
      </div>
      <button type="button" className={`${button} lg:hidden`} onClick={onClose}>{t("close")}</button>
    </section>
  );
}
