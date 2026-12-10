"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, History } from "lucide-react";
import { ChangeList } from "@/components/audit/change-list";
import { timeAgo } from "@/components/notifications/bell";
import { AuditService } from "@/services/audit/audit";
import type { AuditEvent } from "@/dto/audit/audit";
import { useTranslations } from "next-intl";
import { formatLocale, translated } from "@/i18n/dynamic";
import { useLocale } from "next-intl";
import { LoadingLabel } from "@/components/loading/loading-label";

const auditService = new AuditService();

export type HistoryRecordType = "role" | "employee" | "unit" | "form" | "organisation" | "submission";

// What a record's history entry says, with the record itself implied:
// "Role changed" reads better as "Changed" under the role.
function shortLabel(e: AuditEvent, t: ReturnType<typeof useTranslations<"audit">>): string {
  const verb = e.action.split(".")[1];
  if (verb === "updated") return t("history.changed");
  if (verb === "created") return t("history.created");
  return translated(t, `actions.${e.action}`, e.action_label);
}

const DOT: Record<string, string> = {
  warning: "bg-warning",
  error: "bg-destructive",
  critical: "bg-destructive",
  notice: "bg-primary",
};

/**
 * A record's change log, Odoo-style: who changed what and when, newest
 * first. Shown to anyone who can open the record. Starts folded in dialogs
 * (`defaultOpen` false) so it costs nothing until asked for.
 */
export function RecordHistory({
  entityType,
  entityId,
  defaultOpen = false,
}: {
  entityType: HistoryRecordType;
  entityId: number;
  defaultOpen?: boolean;
}) {
  const t = useTranslations("audit");
  const tn = useTranslations("notifications");
  const locale = useLocale();
  const [open, setOpen] = useState(defaultOpen);
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [names, setNames] = useState<Record<string, Record<string, string>>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!open || loaded) return;
    let stale = false;
    auditService
      .recordHistory(entityType, entityId)
      .then((page) => {
        if (stale) return;
        setItems(page.items);
        setNames(page.names);
        setCursor(page.next_cursor);
        setError(null);
      })
      .catch((e) => {
        if (!stale) setError(e instanceof Error ? e.message : t("history.loadFailed"));
      })
      .finally(() => {
        if (!stale) setLoaded(true);
      });
    return () => {
      stale = true;
    };
  }, [open, loaded, entityType, entityId, t]);

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await auditService.recordHistory(entityType, entityId, cursor);
      setItems((prev) => [...prev, ...page.items]);
      setNames((prev) => {
        const merged = { ...prev };
        for (const [kind, found] of Object.entries(page.names)) merged[kind] = { ...merged[kind], ...found };
        return merged;
      });
      setCursor(page.next_cursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("loadMoreFailed"));
    } finally {
      setLoadingMore(false);
    }
  }

  const person = (id: number | null) =>
    id === null ? t("system") : names.employee?.[String(id)] ?? t("employeeNumber", { id });

  return (
    <section className="rounded-lg border border-border bg-card" data-testid="record-history">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-sm font-medium text-card-foreground hover:bg-accent rounded-lg"
        aria-expanded={open}
      >
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} className="rtl:-scale-x-100" />}
        <History size={16} /> {t("history.title")}
      </button>
      {open && (
        <div className="border-t border-border px-3 py-3">
          {!loaded && <p className="text-sm text-muted-foreground"><LoadingLabel label={t("loading")} /></p>}
          {loaded && error && <p className="text-sm text-destructive">{error}</p>}
          {loaded && !error && items.length === 0 && (
            <p className="text-sm text-muted-foreground">{t("history.empty")}</p>
          )}
          <ol className="space-y-3">
            {items.map((e) => {
              const questions = (e.data?.questions ?? undefined) as Record<string, string> | undefined;
              const version = typeof e.data?.version === "number" ? e.data.version : null;
              return (
                <li key={e.id} className="flex gap-3">
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[e.severity] ?? "bg-muted-foreground"}`} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm">
                      <span className="font-medium text-foreground">{person(e.actor_id)}</span>
                      <span className="text-muted-foreground"> · </span>
                      <span className="text-muted-foreground" title={new Date(e.occurred_at).toLocaleString(formatLocale(locale))}>
                        {timeAgo(e.occurred_at, tn)}
                      </span>
                    </p>
                    <p className="text-sm text-foreground">
                      {shortLabel(e, t)}
                      {version !== null && <span className="text-muted-foreground"> {t("history.version", { version })}</span>}
                    </p>
                    <ChangeList changes={e.changes} entityType={e.entity_type} names={names} questions={questions} />
                  </div>
                </li>
              );
            })}
          </ol>
          {cursor && (
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="mt-3 text-sm text-primary hover:underline disabled:opacity-50"
            >
              {loadingMore ? t("loading") : t("history.showOlder")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
