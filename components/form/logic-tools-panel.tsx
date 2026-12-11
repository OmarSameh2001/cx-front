"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, GitBranch, Loader2, Play } from "lucide-react";
import { useTranslations } from "next-intl";

import AnswerField from "@/components/form/answer/answer-field";
import { AnswersScope } from "@/components/form/answer/answers-context";
import { useLogicScope } from "@/components/form/logic/logic-context";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { FormRead } from "@/dto/form/form";
import { isDisplayType } from "@/dto/form/form-field";
import type { DryRunRead, LogicWarning } from "@/dto/form/logic-tools";
import { FormService } from "@/services/form/form";
import { orderedSections } from "@/utils/form/logic";

const formService = new FormService();

const selectClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary hover:bg-accent";
const buttonClass =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-background text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Checks the saved draft's logic for dead ends (sections no route reaches,
 * routes that never hold, questions never shown), and lets the builder try a
 * path: answers in, the sections visited, questions shown and skipped, the
 * score and the ending out, as a real response would get them (T2.11.12).
 * Nothing is saved. Both run on the saved draft, so unsaved edits wait.
 */
export default function LogicToolsPanel({ form, unsaved }: { form: FormRead; unsaved: boolean }) {
  const t = useTranslations("builder.logicTools");
  const scope = useLogicScope();
  const [open, setOpen] = useState(false);
  const [warnings, setWarnings] = useState<LogicWarning[] | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [unit, setUnit] = useState<number | null>(null);
  const [role, setRole] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DryRunRead | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  // the check follows the saved draft: a new save is a new fingerprint
  const saved = form.draft_etag ?? `${form.fields.length}`;
  const formId = form.id;
  useEffect(() => {
    let cancelled = false;
    formService
      .logicCheck(formId, "draft")
      .then((r) => {
        if (cancelled) return;
        setWarnings(r.warnings);
        setCheckFailed(false);
      })
      .catch(() => !cancelled && setCheckFailed(true));
    return () => {
      cancelled = true;
    };
  }, [formId, saved]);

  const sections = useMemo(() => orderedSections(form.sections ?? []), [form.sections]);
  const sectionName = useCallback(
    (id: number | null | undefined) => {
      const i = sections.findIndex((s) => s.id === id);
      if (i < 0) return t("someSection");
      const title = sections[i].title.trim();
      return title || t("sectionNumber", { number: i + 1 });
    },
    [sections, t]
  );
  const questions = useMemo(
    () => [...form.fields].sort((a, b) => a.order - b.order).filter((f) => !isDisplayType(f.type) && f.type !== "file"),
    [form.fields]
  );
  const questionName = (id: number | null | undefined) =>
    form.fields.find((f) => f.id === id)?.question.trim() || t("untitledQuestion");

  function describe(w: LogicWarning): string {
    switch (w.code) {
      case "unreached_section":
        return t("warning.unreached_section", { section: sectionName(w.section_id) });
      case "route_never_holds":
        return t("warning.route_never_holds", { section: sectionName(w.section_id) });
      case "route_shadowed":
        return t("warning.route_shadowed", { section: sectionName(w.section_id) });
      case "section_empty":
        return t("warning.section_empty", { section: sectionName(w.section_id) });
      case "question_never_shown":
        return t("warning.question_never_shown", { question: questionName(w.field_id) });
      case "rule_reads_missing":
        return t("warning.rule_reads_missing", {
          where: w.field_id != null ? questionName(w.field_id) : sectionName(w.section_id),
        });
    }
  }

  async function run() {
    setRunning(true);
    setRunError(null);
    try {
      const filled = Object.fromEntries(
        Object.entries(answers).filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0))
      );
      setResult(
        await formService.dryRun(form.id, {
          answers: filled,
          version: "draft",
          respondent: { unit, role },
        })
      );
    } catch (e) {
      setResult(null);
      setRunError(e instanceof Error ? e.message : t("runFailed"));
    } finally {
      setRunning(false);
    }
  }

  const count = warnings?.length ?? 0;
  const nameOfKey = (key: string) => form.fields.find((f) => f.key === key)?.question.trim() || key;

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm" data-testid="logic-tools">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <GitBranch className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("title")}</span>
        {count > 0 && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-destructive"
            data-testid="logic-warning-count"
          >
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {t("warningCount", { count })}
          </span>
        )}
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-6 pb-6 flex flex-col gap-6">
          {unsaved && <p className="text-xs text-muted-foreground">{t("unsaved")}</p>}

          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("checkTitle")}</h3>
            {checkFailed ? (
              <p className="text-sm text-destructive">{t("checkFailed")}</p>
            ) : warnings === null ? (
              <LoadingLabel label={t("checking")} />
            ) : warnings.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="logic-clean">
                {t("noWarnings")}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5" data-testid="logic-warnings">
                {warnings.map((w, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm text-foreground">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                    <span>
                      {describe(w)}
                      {w.code === "rule_reads_missing" && w.key ? ` (${nameOfKey(w.key)})` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-3">
            <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("testTitle")}</h3>
            <p className="text-xs text-muted-foreground">{t("testHint")}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t("asUnit")}</span>
                <select
                  value={unit ?? ""}
                  onChange={(e) => setUnit(e.target.value ? Number(e.target.value) : null)}
                  className={selectClass}
                >
                  <option value="">{t("publicLink")}</option>
                  {scope.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t("asRole")}</span>
                <select
                  value={role ?? ""}
                  onChange={(e) => setRole(e.target.value ? Number(e.target.value) : null)}
                  className={selectClass}
                >
                  <option value="">{t("publicLink")}</option>
                  {scope.roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {questions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noQuestions")}</p>
            ) : (
              <AnswersScope fields={form.fields} answers={answers}>
                <ol className="flex flex-col gap-4" data-testid="logic-test-questions">
                  {questions.map((f, i) => (
                    <li key={f.id} className="flex flex-col gap-1.5" data-testid={`logic-test-q-${f.key}`}>
                      <span id={`logic-test-label-${f.id}`} className="text-sm text-foreground">
                        {i + 1}. {f.question.trim() || t("untitledQuestion")}
                      </span>
                      <AnswerField
                        field={f}
                        value={answers[String(f.id)]}
                        onChange={(v) => setAnswers((prev) => ({ ...prev, [String(f.id)]: v }))}
                        disabled={running}
                        labelId={`logic-test-label-${f.id}`}
                      />
                    </li>
                  ))}
                </ol>
              </AnswersScope>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void run()}
                disabled={running}
                aria-busy={running}
                className={buttonClass}
                data-testid="logic-test-run"
              >
                {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" />}
                {running ? t("running") : t("run")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAnswers({});
                  setResult(null);
                  setRunError(null);
                }}
                disabled={running}
                className={buttonClass}
              >
                {t("clear")}
              </button>
            </div>
            {runError && (
              <p className="text-sm text-destructive" role="alert">
                {runError}
              </p>
            )}
            {result && (
              <div className="flex flex-col gap-3 rounded-md border border-border p-4" data-testid="logic-test-result">
                <p className="text-sm text-foreground" data-testid="logic-test-path">
                  <span className="font-medium">{t("path")}: </span>
                  {result.sections == null
                    ? t("noSections")
                    : result.sections.map((id) => sectionName(id)).join(" → ")}
                </p>
                <div>
                  <p className="text-sm font-medium text-foreground">{t("shown", { count: result.shown.length })}</p>
                  <ul className="list-disc ps-5 text-sm text-foreground" data-testid="logic-test-shown">
                    {result.shown.map((q) => (
                      <li key={q.field_id}>{q.question.trim() || t("untitledQuestion")}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">{t("skipped", { count: result.skipped.length })}</p>
                  <ul className="list-disc ps-5 text-sm text-muted-foreground" data-testid="logic-test-skipped">
                    {result.skipped.map((key) => (
                      <li key={key}>{nameOfKey(key)}</li>
                    ))}
                  </ul>
                </div>
                <p className="text-sm text-foreground" data-testid="logic-test-score">
                  <span className="font-medium">{t("score")}: </span>
                  {result.score && result.score.scored !== false ? `${result.score.total}` : t("notScored")}
                </p>
                <p className="text-sm text-foreground" data-testid="logic-test-ending">
                  <span className="font-medium">{t("ending")}: </span>
                  {result.ending ? result.ending.title : t("noEnding")}
                </p>
                {result.problems.length > 0 && (
                  <div>
                    <p className="text-sm font-medium text-destructive">{t("problems", { count: result.problems.length })}</p>
                    <ul className="list-disc ps-5 text-sm text-foreground" data-testid="logic-test-problems">
                      {result.problems.map((p, i) => (
                        <li key={i}>{p.detail}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
