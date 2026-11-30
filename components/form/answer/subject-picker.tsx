"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Loader2, UserRound, X } from "lucide-react";
import type { RespondentSubject, SubjectOption } from "@/dto/submission/submission";
import { UNIT_TYPES } from "@/dto/unit/unit";
import { SubmissionService } from "@/services/submission/submission";
import { HttpError } from "@/services/http";
import { showErrorToast } from "@/utils/toaster/toaster";

const submissionService = new SubmissionService();

type Pick = { id: number; name: string } | null;

// Who and which branch the response is about (T2.5.1), for signed-in
// respondents. A subject set by a signed link is shown and can't change;
// otherwise the respondent picks what the form asks for, saved on the draft.
export function SubjectPicker({
  submissionId,
  subject,
  readOnly,
}: {
  submissionId: number;
  subject: RespondentSubject;
  // a submitted response being changed: the subject stays
  readOnly?: boolean;
}) {
  const t = useTranslations("exam.subject");
  const [employee, setEmployee] = useState<Pick>(
    subject.employee_id ? { id: subject.employee_id, name: subject.employee_name ?? `#${subject.employee_id}` } : null
  );
  const [unit, setUnit] = useState<Pick>(
    subject.unit_id ? { id: subject.unit_id, name: subject.unit_name ?? `#${subject.unit_id}` } : null
  );
  const [saving, setSaving] = useState(false);

  const fixed = subject.locked || readOnly;
  if (fixed) {
    const about = [employee?.name, unit?.name].filter(Boolean).join(" · ");
    if (!about) return null;
    return (
      <p className="flex items-center gap-2 text-sm text-foreground">
        <UserRound className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        {t("about", { about })}
      </p>
    );
  }

  async function save(nextEmployee: Pick, nextUnit: Pick, unitFollowsEmployee: boolean) {
    setSaving(true);
    try {
      const updated = await submissionService.saveDraft(submissionId, {
        answers: {},
        subject: { employee_id: nextEmployee?.id ?? null, unit_id: unitFollowsEmployee ? null : nextUnit?.id ?? null },
      });
      setEmployee(nextEmployee);
      // picking an employee without a branch gives their own unit
      setUnit(
        updated.subject_unit_id
          ? { id: updated.subject_unit_id, name: updated.subject_unit_name ?? `#${updated.subject_unit_id}` }
          : null
      );
    } catch (err) {
      showErrorToast(err instanceof HttpError ? err.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-md border border-border bg-muted/40 p-4 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium text-foreground">{t("title")}</span>
        {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label={t("saving")} />}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {subject.employee !== "off" && (
          <OptionPicker
            label={t(subject.employee === "required" ? "employeeRequired" : "employee")}
            value={employee}
            disabled={saving}
            submissionId={submissionId}
            kind="employee"
            onPick={(p) => void save(p, unit, subject.unit === "off" || !unit)}
          />
        )}
        {subject.unit !== "off" && (
          <OptionPicker
            label={t(subject.unit === "required" ? "unitRequired" : "unit")}
            value={unit}
            disabled={saving}
            submissionId={submissionId}
            kind="unit"
            onPick={(p) => void save(employee, p, false)}
          />
        )}
      </div>
    </div>
  );
}

function OptionPicker({
  label,
  value,
  disabled,
  submissionId,
  kind,
  onPick,
}: {
  label: string;
  value: Pick;
  disabled: boolean;
  submissionId: number;
  kind: "employee" | "unit";
  onPick: (p: Pick) => void;
}) {
  const t = useTranslations("exam.subject");
  const tu = useTranslations("organisation.unitTypes");
  // an employee's unit, or a unit's type in the page's language
  const detail = (o: SubjectOption) =>
    kind === "unit" && o.detail && (UNIT_TYPES as readonly string[]).includes(o.detail)
      ? tu(o.detail as (typeof UNIT_TYPES)[number])
      : o.detail;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<SubjectOption[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const rows = await submissionService.subjectOptions(submissionId, kind, search || undefined);
        if (!cancelled) setOptions(rows);
      } catch {
        if (!cancelled) setOptions([]);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, search, submissionId, kind]);

  return (
    <div className="relative flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          className="flex-1 min-h-10 flex items-center gap-2 px-3 py-2 rounded-md border border-border bg-background hover:bg-accent text-sm text-foreground text-start disabled:opacity-50"
        >
          <span className={value ? "" : "text-muted-foreground"}>{value?.name ?? t("choose")}</span>
          <ChevronDown className="h-4 w-4 ms-auto text-muted-foreground" />
        </button>
        {value && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPick(null)}
            aria-label={t("clear")}
            title={t("clear")}
            className="p-2 rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-50 pointer-coarse:p-3"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute inset-x-0 top-full mt-1 z-20 rounded-md border border-border bg-card shadow-lg overflow-hidden">
            <div className="p-2 border-b border-border">
              <input
                autoFocus
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("search")}
                className="w-full px-2 py-1.5 rounded border border-border bg-background text-sm text-foreground pointer-coarse:min-h-11 pointer-coarse:text-base"
              />
            </div>
            <ul className="max-h-60 overflow-y-auto py-1 text-sm">
              {options === null ? (
                <li className="px-3 py-2 text-muted-foreground">{t("loading")}</li>
              ) : options.length === 0 ? (
                <li className="px-3 py-2 text-muted-foreground">{t("none")}</li>
              ) : (
                options.map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onPick({ id: o.id, name: o.name });
                        setOpen(false);
                      }}
                      className="w-full text-start px-3 py-2 hover:bg-accent flex flex-col"
                    >
                      <span>{o.name}</span>
                      {detail(o) && <span className="text-xs text-muted-foreground">{detail(o)}</span>}
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
