"use client";

// "Start from a template" (E3.9, T4.5.2): choose one, fill in what is the
// organisation's own, and open the workflow it makes in the builder.

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Loader2, RotateCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { LookupPicker } from "@/components/workflow/settings/id-picker";
import type { WorkflowTemplate } from "@/dto/workflow/workflow";
import { WorkflowService } from "@/services/workflow/workflows";
import { showErrorToast } from "@/utils/toaster/toaster";
import { choiceKey, fillTemplate, type Choice, type Picked } from "@/utils/workflow/template";
import { useDialog } from "./use-dialog";

const service = new WorkflowService();

const KINDS = { form: "forms", role: "roles", unit: "units" } as const;

const plainButton =
  "inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

export function TemplateDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("workflows.list.templates");
  const tc = useTranslations("common");
  const [templates, setTemplates] = useState<WorkflowTemplate[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState<WorkflowTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose, !busy);

  useEffect(() => {
    let cancelled = false;
    service
      .templates()
      .then((found) => !cancelled && setTemplates(found))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-title"
        className="flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg outline-none"
      >
        <h2 id="template-title" className="text-lg font-semibold text-foreground">{chosen ? <bdi>{chosen.name}</bdi> : t("title")}</h2>
        {chosen ? (
          <Fill template={chosen} busy={busy} onBusy={setBusy} onBack={() => setChosen(null)} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{t("hint")}</p>
            {failed ? (
              <div className="flex flex-col items-start gap-2">
                <p role="alert" className="text-sm text-destructive">{t("loadFailed")}</p>
                <button type="button" className={plainButton} onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
                  <RotateCw className="h-4 w-4" aria-hidden="true" />
                  {tc("retry")}
                </button>
              </div>
            ) : templates === null ? (
              <p className="text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></p>
            ) : templates.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("none")}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {templates.map((template) => (
                  <li key={template.key}>
                    <button
                      type="button"
                      onClick={() => setChosen(template)}
                      className="flex w-full cursor-pointer flex-col gap-1 rounded-md border border-border bg-background px-4 py-3 text-start transition-colors hover:bg-accent"
                    >
                      <span dir="auto" className="text-sm font-medium text-foreground">{template.name}</span>
                      <span dir="auto" className="text-sm text-muted-foreground">{template.description}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className={plainButton}>{tc("cancel")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Fill({ template, busy, onBusy, onBack }: {
  template: WorkflowTemplate; busy: boolean; onBusy: (busy: boolean) => void; onBack: () => void;
}) {
  const t = useTranslations("workflows.list.templates");
  const tn = useTranslations("workflows.list.create");
  const router = useRouter();
  const [name, setName] = useState(template.name);
  const [picked, setPicked] = useState<Picked>({});
  // shown from the first try on
  const [tried, setTried] = useState(false);
  const missing = template.choose.filter((c) => !picked[choiceKey(c)]);

  const labelOf = (c: Choice) => {
    const node = template.document.nodes.find((n) => n.id === c.node_id);
    const step = node?.name ?? "";
    if (c.kind === "form") return t("field.form");
    // "decides" only where somebody does: else the role is asked to do, or is told
    const decides = node?.type === "approval";
    if (c.field.includes("escalation")) {
      return t(c.kind === "role" ? "field.stepRole" : decides ? "field.escalation" : "field.stepUnit", { step });
    }
    if (c.kind === "role") return t(decides ? "field.role" : "field.stepRole", { step });
    return t(c.field.includes("role") || decides ? "field.unit" : "field.stepUnit", { step });
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (!name.trim()) return showErrorToast(tn("nameRequired"));
    if (missing.length > 0) {
      document.getElementById(`template-${template.choose.indexOf(missing[0])}`)?.focus();
      return;
    }
    onBusy(true);
    try {
      const created = await service.create({
        name: name.trim(), description: template.description, document: fillTemplate(template, picked),
      });
      router.push(`/workflow/${created.id}`);
      // stays busy: the page is going away
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : tn("failed"));
      onBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <p dir="auto" className="text-sm text-muted-foreground">{template.description}</p>
      <label className="flex flex-col gap-1 text-sm text-foreground">
        {t("name")}
        <input
          autoFocus
          dir="auto"
          value={name}
          maxLength={120}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary disabled:opacity-60"
        />
      </label>
      {template.choose.length > 0 && (
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="text-sm font-semibold text-foreground">{t("fill")}</legend>
          <p className="text-xs text-muted-foreground">{template.choose.some((c) => c.kind === "unit") ? t("fillHint") : t("fillHintForm")}</p>
          {template.choose.map((c, i) => {
            const value = picked[choiceKey(c)];
            const bad = tried && !value;
            return (
              <div key={choiceKey(c)} className="flex flex-col gap-1">
                <label htmlFor={`template-${i}`} className="text-sm text-foreground">{labelOf(c)}</label>
                <LookupPicker
                  id={`template-${i}`}
                  kind={KINDS[c.kind]}
                  value={value?.id ?? null}
                  name={value?.name ?? null}
                  placeholder={t(`choose.${c.kind}`)}
                  label={labelOf(c)}
                  disabled={busy}
                  onPick={(id, found) => setPicked((p) => ({ ...p, [choiceKey(c)]: { id, name: found } }))}
                  aria-invalid={bad ? true : undefined}
                  aria-describedby={bad ? `template-${i}-error` : undefined}
                />
                {c.kind === "form" && <p className="text-xs text-muted-foreground">{t("field.formHint")}</p>}
                {bad && <p id={`template-${i}-error`} className="text-xs text-destructive">{t("needed")}</p>}
              </div>
            );
          })}
        </fieldset>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" onClick={onBack} disabled={busy} className={plainButton}>
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          {t("back")}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? tn("creating") : t("submit")}
        </button>
      </div>
    </form>
  );
}
