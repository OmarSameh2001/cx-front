"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import { ProtectedRoute } from "@/components/protection/authentication";
import { DelegationCard } from "@/components/workflow/delegation/delegation-card";
import { DelegationForm } from "@/components/workflow/delegation/delegation-form";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import type { Delegation } from "@/dto/workflow/delegation";
import { HttpError } from "@/services/http";
import { DelegationService } from "@/services/workflow/delegations";
import { showConfirmToast, showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";

const service = new DelegationService();
const PAGE_SIZE = 20;
// as on the task page: who may search the whole organisation for a person
const PICKER_PERMISSIONS = ["employees:create", "employees:update", "units:create", "units:update"];

type Scope = "mine" | "all";

const pageButton =
  "inline-flex items-center gap-1 rounded-md border border-border bg-background px-3 py-2 text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11";

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={[
        "pointer-coarse:min-h-11 rounded-md border px-4 py-2 text-sm font-medium transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
          : "border-border bg-background text-foreground hover:bg-accent",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

export default function DelegationPage() {
  const { user } = useAuth();
  // another person signed in: nothing of the last one stays on screen
  return (
    <ProtectedRoute>
      <AccountGate>{user ? <DelegationScreen key={user.id} userId={user.id} /> : null}</AccountGate>
    </ProtectedRoute>
  );
}

function DelegationScreen({ userId }: { userId: number }) {
  const t = useTranslations("tasks.delegation");
  const tt = useTranslations("tasks");
  const tc = useTranslations("common");
  const { user, isAdmin, permissions } = useAuth();
  const admin = isAdmin || !!user?.is_admin || !!user?.is_platform_admin;
  const pickerScope = admin || PICKER_PERMISSIONS.some((p) => permissions[p]) ? "organisation" : "units";
  const [scope, setScope] = useState<Scope>("mine");
  const [ended, setEnded] = useState(false);
  const [offset, setOffset] = useState(0);
  // what was read, and for which filter and page it was
  const [result, setResult] = useState<{ key: string; items: Delegation[]; total: number } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [ending, setEnding] = useState<number | null>(null);
  // counts up to read the list again
  const [version, setVersion] = useState(0);
  const latest = useRef(0);
  const effectiveScope: Scope = admin ? scope : "mine";
  const key = `${effectiveScope}|${ended}|${offset}`;
  const items = result?.key === key ? result.items : null;
  const total = result?.total ?? 0;
  const failed = failedKey === key;

  const load = useCallback(async () => {
    const call = ++latest.current;
    try {
      const page = await service.list({ scope: effectiveScope, ended, limit: PAGE_SIZE, offset });
      if (call !== latest.current) return;
      // the last page went away: go to the one before
      if (page.items.length === 0 && offset > 0 && page.total > 0) {
        setOffset(Math.max(0, Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE));
        return;
      }
      setResult({ key, items: page.items, total: page.total });
      setFailedKey(null);
    } catch {
      if (call !== latest.current) return;
      setResult(null);
      setFailedKey(key);
    }
  }, [effectiveScope, ended, offset, key]);

  // after an End: the filter shown by then
  const reload = useRef(load);

  useEffect(() => {
    reload.current = load;
    // reading from the API on arrival: state is set once the answer comes
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  const choose = (nextScope: Scope, nextEnded: boolean) => {
    setScope(nextScope);
    setEnded(nextEnded);
    setOffset(0);
  };

  function created(forSomeoneElse: boolean) {
    // the filters may have changed since it was sent, so this goes by none of them
    if (forSomeoneElse) setScope("all");
    setEnded(false);
    setOffset(0);
    setVersion((v) => v + 1);
  }

  function end(d: Delegation) {
    showConfirmToast({
      title: t("end.confirmTitle"),
      message: t("end.confirmBody"),
      confirmText: t("end.confirm"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        setEnding(d.id);
        const toast = showLoadingToast(t("end.working"));
        try {
          await service.end(d.id);
          showLoadingSuccess(toast, t("end.done"));
          await reload.current();
        } catch (e) {
          showLoadingError(toast, e instanceof Error ? e.message : tt("actionFailed"));
          if (e instanceof HttpError && (e.status === 403 || e.status === 404)) await reload.current();
        } finally {
          setEnding(null);
        }
      },
    });
  }

  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="min-h-screen min-w-0 flex-1 bg-muted/40">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-8">
        <Link href="/tasks" className="inline-flex items-center gap-2 self-start text-sm text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          {tt("backToInbox")}
        </Link>
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
          <p className="text-sm text-muted-foreground">{t("hint")}</p>
        </div>

        <DelegationForm userId={userId} admin={admin} pickerScope={pickerScope} onCreated={created} />

        {admin && (
          <div role="group" aria-label={t("scope.label")} className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{t("scope.label")}:</span>
            <Tab active={scope === "mine"} onClick={() => choose("mine", ended)}>{t("scope.mine")}</Tab>
            <Tab active={scope === "all"} onClick={() => choose("all", ended)}>{t("scope.all")}</Tab>
          </div>
        )}
        <div role="group" aria-label={tt("statusLabel")} className="flex flex-wrap gap-2">
          <Tab active={!ended} onClick={() => choose(scope, false)}>{t("current")}</Tab>
          <Tab active={ended} onClick={() => choose(scope, true)}>{t("past")}</Tab>
        </div>

        {items == null && !failed && (
          <p className="py-10 text-center text-sm text-muted-foreground"><LoadingLabel label={tt("loading")} /></p>
        )}
        {failed && (
          <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border border-border bg-card p-6 text-center">
            <p className="text-sm text-destructive">{t("loadFailed")}</p>
            <button
              type="button"
              onClick={() => { setFailedKey(null); void load(); }}
              className="rounded-md border border-border bg-background px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              {tt("retry")}
            </button>
          </div>
        )}
        {items != null && items.length === 0 && (
          <p className="rounded-lg border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">
            {t(ended ? "emptyPast" : "empty")}
          </p>
        )}
        {items != null && items.length > 0 && (
          <>
            <ul className="flex flex-col gap-3">
              {items.map((d) => (
                <DelegationCard key={d.id} delegation={d} userId={userId} ending={ending === d.id} disabled={ending != null} onEnd={() => end(d)} />
              ))}
            </ul>
            <nav aria-label={tt("paging")} className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <span>{tt("range", { from: first, to: last, total })}</span>
              <span className="flex gap-2">
                <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))} className={pageButton}>
                  <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
                  {tt("previous")}
                </button>
                <button type="button" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)} className={pageButton}>
                  {tt("next")}
                  <ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
                </button>
              </span>
            </nav>
          </>
        )}
      </div>
    </div>
  );
}
