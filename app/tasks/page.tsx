"use client";

import { HttpError } from "@/services/http";
import { showErrorToast } from "@/utils/toaster/toaster";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Inbox, RefreshCw, UserPlus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import { ProtectedRoute } from "@/components/protection/authentication";
import { LoadingLabel } from "@/components/loading/loading-label";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import { TaskCard } from "@/components/workflow/tasks/task-card";
import type { TaskSummary } from "@/dto/workflow/task";
import { WorkflowTaskService } from "@/services/workflow/tasks";

const taskService = new WorkflowTaskService();
const PAGE_SIZE = 20;

type Status = "open" | "done";
type Scope = "mine" | "all";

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

export default function TasksPage() {
  const { user } = useAuth();
  // another person signed in: nothing of the last one stays on screen
  // the lists are read once the person is known, and again for another one
  // signed out: sent to sign in, like /workflow
  return (
    <ProtectedRoute>
      <AccountGate>{user ? <TaskInbox key={user.id} /> : null}</AccountGate>
    </ProtectedRoute>
  );
}

function TaskInbox() {
  const t = useTranslations("tasks");
  const { isAdmin, permissions } = useAuth();
  const canSeeAll = isAdmin || !!permissions["workflows:read"];
  const [status, setStatus] = useState<Status>("open");
  // a link can open the whole organisation's tasks (?scope=all)
  const params = useSearchParams();
  const [scope, setScope] = useState<Scope>(params.get("scope") === "all" ? "all" : "mine");
  const [offset, setOffset] = useState(0);
  // what was read, and for which filter and page it was
  const [result, setResult] = useState<{ key: string; items: TaskSummary[]; total: number } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(0);
  // which page the list on screen is for, read by a refresh that comes later
  const shownKey = useRef<string | null>(null);
  const effectiveScope: Scope = canSeeAll ? scope : "mine";
  const key = `${effectiveScope}|${status}|${offset}`;
  const items = result?.key === key ? result.items : null;
  const total = result?.total ?? 0;
  const failed = failedKey === key;

  const load = useCallback(
    async (mode: "load" | "background" | "manual") => {
      const quiet = mode !== "load";
      const call = ++latest.current;
      if (quiet) setRefreshing(true);
      try {
        const page = await taskService.list({ scope: effectiveScope, status, limit: PAGE_SIZE, offset });
        if (call !== latest.current) return;
        // the last page went away (tasks were decided meanwhile): go to the one before
        if (page.items.length === 0 && offset > 0 && page.total > 0) {
          setOffset(Math.max(0, Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE));
          return;
        }
        shownKey.current = key;
        setResult({ key, items: page.items, total: page.total });
        setFailedKey(null);
      } catch (e) {
        if (call !== latest.current) return;
        if (e instanceof HttpError && (e.status === 401 || e.status === 403)) {
          // no longer allowed: nothing stays on screen
          shownKey.current = null;
          setResult(null);
          setFailedKey(key);
        } else if (mode === "load" || shownKey.current !== key) setFailedKey(key);
        else if (mode === "manual") showErrorToast(t("loadFailed"));
        // a background refresh that fails keeps what is shown, quietly
      } finally {
        if (call === latest.current) setRefreshing(false);
      }
    },
    [effectiveScope, status, offset, key, t],
  );

  useEffect(() => {
    // reading from the API on arrival: state is set once the answer comes
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load("load");
  }, [load]);

  // coming back to the window: what was decided or handed over meanwhile
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState === "visible") void load("background");
    };
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, [load]);

  const choose = (nextStatus: Status, nextScope: Scope) => {
    setStatus(nextStatus);
    setScope(nextScope);
    setOffset(0);
  };

  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="min-h-screen min-w-0 flex-1 bg-muted/40">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/tasks/delegation"
              className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent pointer-coarse:min-h-11"
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              {t("delegation.title")}
            </Link>
            <button
              type="button"
              onClick={() => void load("manual")}
              disabled={refreshing || items == null}
              aria-busy={refreshing}
              className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
            >
              <RefreshCw className={["h-4 w-4", refreshing ? "animate-spin" : ""].join(" ")} aria-hidden="true" />
              {t("refresh")}
            </button>
          </div>
        </div>

        <div role="group" aria-label={t("statusLabel")} className="flex flex-wrap gap-2">
          <Tab active={status === "open"} onClick={() => choose("open", scope)}>{t("todo")}</Tab>
          <Tab active={status === "done"} onClick={() => choose("done", scope)}>{t("done")}</Tab>
        </div>

        {canSeeAll && (
          <div role="group" aria-label={t("scope.label")} className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{t("scope.label")}:</span>
            <Tab active={scope === "mine"} onClick={() => choose(status, "mine")}>{t("scope.mine")}</Tab>
            <Tab active={scope === "all"} onClick={() => choose(status, "all")}>{t("scope.all")}</Tab>
          </div>
        )}

        {items == null && !failed && (
          <p className="py-10 text-center text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></p>
        )}

        {failed && (
          <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border border-border bg-card p-6 text-center">
            <p className="text-sm text-destructive">{t("loadFailed")}</p>
            <button
              type="button"
              onClick={() => { setFailedKey(null); void load("load"); }}
              className="rounded-md border border-border bg-background px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              {t("retry")}
            </button>
          </div>
        )}

        {items != null && items.length === 0 && !failed && (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border bg-card p-10 text-center">
            <Inbox className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="font-medium text-foreground">
              {t(status === "open" ? (effectiveScope === "all" ? "emptyOpenAll" : "emptyOpen") : effectiveScope === "all" ? "emptyDoneAll" : "emptyDone")}
            </p>
            <p className="text-sm text-muted-foreground">
              {t(status === "open" ? "emptyOpenHint" : effectiveScope === "all" ? "emptyDoneAllHint" : "emptyDoneHint")}
            </p>
          </div>
        )}

        {items != null && items.length > 0 && (
          <>
            <ul className="flex flex-col gap-3">
              {items.map((task) => (
                <TaskCard key={task.id} task={task} showAssignee={effectiveScope === "all" || status === "open"} />
              ))}
            </ul>
            <nav aria-label={t("paging")} className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <span>{t("range", { from: first, to: last, total })}</span>
              <span className="flex gap-2">
                <button
                  type="button"
                  disabled={offset === 0 || refreshing}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-3 py-2 text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
                >
                  <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
                  {t("previous")}
                </button>
                <button
                  type="button"
                  disabled={offset + PAGE_SIZE >= total || refreshing}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-3 py-2 text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
                >
                  {t("next")}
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
