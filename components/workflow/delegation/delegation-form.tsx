"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { EmployeePicker, type PickedEmployee } from "@/components/employee-picker";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { LookupResult } from "@/dto/lookup/lookup";
import { LookupService } from "@/services/lookup/lookup";
import { DelegationService } from "@/services/workflow/delegations";
import { showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";

const service = new DelegationService();
const lookupService = new LookupService();
const MAX_WORKFLOWS = 50;

const inputCls =
  "w-full min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground disabled:opacity-60 pointer-coarse:min-h-11";

export function DelegationForm({
  userId, admin, pickerScope, onCreated,
}: {
  userId: number;
  admin: boolean;
  pickerScope: "units" | "organisation";
  onCreated: (forSomeoneElse: boolean) => void;
}) {
  const t = useTranslations("tasks.delegation.form");
  const [employee, setEmployee] = useState<PickedEmployee | null>(null);
  const [delegate, setDelegate] = useState<PickedEmployee | null>(null);
  // as the inputs give them: the person's local date and time
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  // a half-typed time reads as "": only the input itself knows
  const fromInput = useRef<HTMLInputElement>(null);
  const untilInput = useRef<HTMLInputElement>(null);
  const [chosenOnly, setChosenOnly] = useState(false);
  const [chosen, setChosen] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [nobody, setNobody] = useState(false);

  const employeeId = employee && employee.id !== userId ? employee.id : undefined;

  // whether the picker has anybody at all to offer
  useEffect(() => {
    if (pickerScope !== "units") return;
    let cancelled = false;
    lookupService
      .employees(undefined, 2, "units")
      .then((list) => { if (!cancelled) setNobody(!list.some((p) => p.id !== userId)); })
      // the picker says itself that it couldn't load
      .catch(() => {});
    return () => { cancelled = true; };
  }, [pickerScope, userId]);

  function chooseEmployee(next: PickedEmployee | null) {
    setEmployee(next);
    setChosen([]);
    setError(null);
    // nobody delegates to themselves: cleared "for whom" means the user
    if (delegate?.id === (next?.id ?? userId)) setDelegate(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const starts = from ? new Date(from) : null;
    const ends = until ? new Date(until) : null;
    let problem: string | null = null;
    if (fromInput.current?.validity.badInput || untilInput.current?.validity.badInput) problem = t("badTime");
    else if (!delegate) problem = t("needDelegate");
    else if (!ends) problem = t("needUntil");
    else if (ends.getTime() <= Date.now()) problem = t("untilPast");
    else if (starts && ends <= starts) problem = t("untilBeforeFrom");
    else if (chosenOnly && chosen.length === 0) problem = t("needWorkflow");
    else if (chosenOnly && chosen.length > MAX_WORKFLOWS) problem = t("tooMany", { max: MAX_WORKFLOWS });
    setError(problem);
    if (problem || !delegate || !ends) return;

    setSaving(true);
    const toast = showLoadingToast(t("saving"));
    try {
      await service.create({
        employee_id: employeeId,
        delegate_id: delegate.id,
        starts_at: starts ? starts.toISOString() : null,
        ends_at: ends.toISOString(),
        workflow_ids: chosenOnly ? chosen : null,
      });
      showLoadingSuccess(toast, t("saved"));
      setEmployee(null);
      setDelegate(null);
      setFrom("");
      setUntil("");
      setChosenOnly(false);
      setChosen([]);
      onCreated(employeeId !== undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : t("failed");
      setError(message);
      showLoadingError(toast, message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void submit(e)}
      noValidate
      aria-labelledby="delegation-new"
      className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm"
    >
      <h2 id="delegation-new" className="text-base font-semibold text-foreground">{t("title")}</h2>
      {admin && (
        <div className="flex flex-col gap-1">
          <label htmlFor="delegation-employee" className="text-xs text-muted-foreground">{t("forWhom")}</label>
          <EmployeePicker id="delegation-employee" value={employee} onChange={chooseEmployee} placeholder={t("myself")} />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor="delegation-delegate" className="text-xs text-muted-foreground">{t("delegate")}</label>
        <EmployeePicker
          id="delegation-delegate"
          value={delegate}
          onChange={(next) => { setDelegate(next); setError(null); }}
          excludeId={employeeId ?? userId}
          scope={pickerScope}
          placeholder={t("delegatePlaceholder")}
        />
        {nobody && <p role="note" className="text-xs text-muted-foreground">{t("nobody")}</p>}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
          {t("from")}
          <input ref={fromInput} type="datetime-local" value={from} disabled={saving} onChange={(e) => { setFrom(e.target.value); setError(null); }} className={inputCls} />
          <span>{t("fromHint")}</span>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
          {t("until")}
          <input ref={untilInput} type="datetime-local" value={until} min={from || undefined} required disabled={saving} onChange={(e) => { setUntil(e.target.value); setError(null); }} className={inputCls} />
        </label>
      </div>
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1 text-xs text-muted-foreground">{t("scope")}</legend>
        <div className="flex flex-wrap gap-2">
          {[false, true].map((only) => (
            <label
              key={String(only)}
              className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground hover:bg-accent has-[:checked]:border-primary pointer-coarse:min-h-11"
            >
              <input type="radio" name="delegation-scope" checked={chosenOnly === only} disabled={saving}
                onChange={() => { setChosenOnly(only); setError(null); }} className="h-4 w-4 accent-primary" />
              {t(only ? "chosen" : "all")}
            </label>
          ))}
        </div>
        {chosenOnly && (
          // another employee: their own list, read anew
          <WorkflowChoices key={employeeId ?? "me"} employeeId={employeeId} value={chosen} disabled={saving}
            onChange={(next) => { setChosen(next); setError(null); }} />
        )}
      </fieldset>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <button
        type="submit"
        disabled={saving}
        aria-busy={saving}
        className="inline-flex items-center justify-center gap-2 self-start rounded-md bg-primary px-5 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <UserPlus className="h-4 w-4" aria-hidden="true" />}
        {saving ? t("saving") : t("submit")}
      </button>
    </form>
  );
}

function WorkflowChoices({
  employeeId, value, disabled, onChange,
}: {
  employeeId?: number;
  value: number[];
  disabled: boolean;
  onChange: (next: number[]) => void;
}) {
  const t = useTranslations("tasks.delegation.form");
  const tt = useTranslations("tasks");
  const [list, setList] = useState<LookupResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    service
      .workflows(employeeId)
      .then((read) => { if (!cancelled) setList(read); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [employeeId, attempt]);

  if (failed) {
    return (
      <p className="flex flex-wrap items-center gap-3 text-sm text-destructive">
        {t("workflowsFailed")}
        <button type="button" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}
          className="rounded-md border border-border bg-background px-3 py-1.5 text-foreground transition-colors hover:bg-accent">
          {tt("retry")}
        </button>
      </p>
    );
  }
  if (list == null) return <p className="text-sm text-muted-foreground"><LoadingLabel label={tt("loading")} /></p>;
  if (list.length === 0) return <p className="text-sm text-muted-foreground">{t("noWorkflows")}</p>;
  return (
    <ul className="flex max-h-60 flex-col overflow-y-auto rounded-md border border-border">
      {list.map((w) => (
        <li key={w.id}>
          <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm text-foreground hover:bg-accent pointer-coarse:min-h-11">
            <input type="checkbox" checked={value.includes(w.id)} disabled={disabled}
              onChange={(e) => onChange(e.target.checked ? [...value, w.id] : value.filter((id) => id !== w.id))}
              className="h-4 w-4 shrink-0 accent-primary" />
            <span dir="auto" className="min-w-0 break-words">{w.name}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}
