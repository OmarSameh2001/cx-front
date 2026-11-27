"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw, X } from "lucide-react";
import { useAuth } from "@/app/_providers/auth-provider";
import { ChangeList } from "@/components/audit/change-list";
import { AuditService } from "@/services/audit/audit";
import { showErrorToast } from "@/utils/toaster/toaster";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale, translated } from "@/i18n/dynamic";
import {
  SEVERITIES,
  type AuditCatalogue,
  type AuditEvent,
  type AuditQuery,
  type Severity,
} from "@/dto/audit/audit";
import { LoadingLabel } from "@/components/loading/loading-label";

const auditService = new AuditService();
const PAGE_SIZE = 50;

const SEVERITY_STYLES: Record<Severity, string> = {
  debug: "bg-muted text-muted-foreground border-border",
  info: "bg-muted text-foreground border-border",
  notice: "bg-primary/10 text-primary border-primary/30",
  warning: "bg-warning/15 text-foreground border-warning/50",
  error: "bg-destructive/15 text-destructive border-destructive/40",
  critical: "bg-destructive text-destructive-foreground border-destructive",
};

type Filters = {
  min_severity: Severity | "";
  area: string;
  action: string;
  entity_type: string;
  entity_id: string;
  actor_id: string;
  correlation_id: string;
  from: string;
  to: string;
};

const EMPTY_FILTERS: Filters = {
  min_severity: "",
  area: "",
  action: "",
  entity_type: "",
  entity_id: "",
  actor_id: "",
  correlation_id: "",
  from: "",
  to: "",
};

function toQuery(f: Filters): AuditQuery {
  return {
    min_severity: f.min_severity || undefined,
    actions: f.action ? [f.action] : undefined,
    action_prefix: !f.action && f.area ? `${f.area}.` : undefined,
    entity_type: f.entity_type || undefined,
    entity_id: f.entity_type && f.entity_id ? Number(f.entity_id) : undefined,
    actor_id: f.actor_id ? Number(f.actor_id) : undefined,
    correlation_id: f.correlation_id || undefined,
    // whole days in the viewer's time zone; "to" includes that day
    occurred_from: f.from ? new Date(`${f.from}T00:00:00`).toISOString() : undefined,
    occurred_to: f.to ? new Date(new Date(`${f.to}T00:00:00`).getTime() + 86_400_000).toISOString() : undefined,
    limit: PAGE_SIZE,
  };
}

function fetchPage(scope: "organisation" | "platform", f: Filters, cursor?: string) {
  const query = { ...toQuery(f), cursor };
  return scope === "platform" ? auditService.listPlatform(query) : auditService.list(query);
}

function SeverityBadge({ severity }: { severity: Severity }) {
  const t = useTranslations("audit");
  return (
    <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium capitalize ${SEVERITY_STYLES[severity]}`}>
      {t(`severity.${severity}`)}
    </span>
  );
}

function formatTime(iso: string, locale: string) {
  return new Date(iso).toLocaleString(formatLocale(locale), {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

const inputClass =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";

export default function AuditPage() {
  const t = useTranslations("audit");
  const locale = useLocale();
  const { user } = useAuth();
  const isPlatformAdmin = !!user?.is_platform_admin;

  const [scope, setScope] = useState<"organisation" | "platform">("organisation");
  const [catalogue, setCatalogue] = useState<AuditCatalogue | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [names, setNames] = useState<Record<string, Record<string, string>>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  // true until the first page arrives; handlers that reload set it again
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());

  useEffect(() => {
    auditService.catalogue().then(setCatalogue).catch((e) => showErrorToast(e.message));
  }, []);

  // bumped by the refresh button to load the same filters again
  const [reloadKey, setReloadKey] = useState(0);

  // The first page for the current scope and filters. State is only set
  // when the answer arrives, and an answer for filters changed meanwhile
  // is dropped. Handlers that change the filters turn `loading` on.
  useEffect(() => {
    let stale = false;
    fetchPage(scope, applied)
      .then((page) => {
        if (stale) return;
        setItems(page.items);
        setNames(page.names);
        setCursor(page.next_cursor);
        setOpen(new Set());
      })
      .catch((e) => {
        if (!stale) showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [scope, applied, reloadKey, t]);

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(scope, applied, cursor);
      setItems((prev) => [...prev, ...page.items]);
      // names are per page: merge so earlier rows keep theirs
      setNames((prev) => {
        const merged = { ...prev };
        for (const [kind, found] of Object.entries(page.names)) merged[kind] = { ...merged[kind], ...found };
        return merged;
      });
      setCursor(page.next_cursor);
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("loadMoreFailed"));
    } finally {
      setLoadingMore(false);
    }
  }

  const areas = useMemo(() => {
    const prefixes = new Set((catalogue?.actions ?? []).map((a) => a.name.split(".")[0]));
    return [...prefixes];
  }, [catalogue]);

  const areaActions = useMemo(
    () => (catalogue?.actions ?? []).filter((a) => !filters.area || a.name.startsWith(`${filters.area}.`)),
    [catalogue, filters.area]
  );

  function apply(next: Partial<Filters>) {
    const merged = { ...filters, ...next };
    setLoading(true);
    setFilters(merged);
    setApplied(merged);
  }

  function reload() {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }

  function toggle(id: number) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function personName(id: number | null) {
    if (id === null) return null;
    return names.employee?.[String(id)] ?? t("employeeNumber", { id });
  }

  function recordName(e: AuditEvent) {
    if (!e.entity_type) return null;
    const title = typeof e.data?.title === "string" ? e.data.title : null;
    const name = e.entity_id !== null ? names[e.entity_type]?.[String(e.entity_id)] : undefined;
    return name ?? title ?? (e.entity_id !== null ? `#${e.entity_id}` : null);
  }

  const chips = [
    applied.actor_id && { key: "actor_id", label: t("byChip", { name: personName(Number(applied.actor_id)) ?? "" }) },
    applied.entity_type && applied.entity_id && {
      key: "entity",
      label: t("historyChip", {
        type: entityLabel(applied.entity_type),
        name: names[applied.entity_type]?.[applied.entity_id] ?? `#${applied.entity_id}`,
      }),
    },
    applied.correlation_id && { key: "correlation_id", label: t("sameRequestChip") },
  ].filter(Boolean) as { key: string; label: string }[];

  // the API's words are the fallback for anything not translated yet
  function actionLabel(name: string, fallback: string) {
    return translated(t, `actions.${name}`, fallback);
  }
  function entityLabel(type: string) {
    return translated(t, `entityTypes.${type}`, type);
  }

  function clearChip(key: string) {
    if (key === "entity") apply({ entity_type: "", entity_id: "" });
    else apply({ [key]: "" } as Partial<Filters>);
  }

  return (
    <div className="flex-1 min-w-0 min-h-screen p-3 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t("title")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isPlatformAdmin && (
            <div className="inline-flex rounded-md border border-border overflow-hidden text-sm">
              {(["organisation", "platform"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    if (s === scope) return;
                    setLoading(true);
                    setScope(s);
                  }}
                  className={`px-3 py-1.5 capitalize ${scope === s ? "bg-primary text-primary-foreground" : "bg-background text-foreground hover:bg-accent"}`}
                >
                  {t(`scope.${s}`)}
                </button>
              ))}
            </div>
          )}
          <button
            onClick={reload}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent"
            title={t("refresh")}
          >
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} /> {t("refresh")}
          </button>
        </div>
      </div>

      {/* filters */}
      <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <label className="text-xs text-muted-foreground space-y-1">
            <span>{t("severityLabel")}</span>
            <select
              className={inputClass}
              value={filters.min_severity}
              onChange={(e) => apply({ min_severity: e.target.value as Severity | "" })}
            >
              <option value="">{t("any")}</option>
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {t(`severityAbove.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground space-y-1">
            <span>{t("area")}</span>
            <select className={inputClass} value={filters.area} onChange={(e) => apply({ area: e.target.value, action: "" })}>
              <option value="">{t("everything")}</option>
              {areas.map((a) => (
                <option key={a} value={a}>{translated(t, `areas.${a}`, a)}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground space-y-1">
            <span>{t("event")}</span>
            <select className={inputClass} value={filters.action} onChange={(e) => apply({ action: e.target.value })}>
              <option value="">{t("anyEvent")}</option>
              {areaActions.map((a) => (
                <option key={a.name} value={a.name}>{actionLabel(a.name, a.label)}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground space-y-1">
            <span>{t("from")}</span>
            <input type="date" className={inputClass} value={filters.from} onChange={(e) => apply({ from: e.target.value })} />
          </label>
          <label className="text-xs text-muted-foreground space-y-1">
            <span>{t("to")}</span>
            <input type="date" className={inputClass} value={filters.to} onChange={(e) => apply({ to: e.target.value })} />
          </label>
        </div>
        {chips.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {chips.map((c) => (
              <span key={c.key} className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-3 py-1 text-xs text-foreground">
                {c.label}
                <button onClick={() => clearChip(c.key)} aria-label={t("removeChip", { label: c.label })} className="hover:text-destructive">
                  <X size={14} />
                </button>
              </span>
            ))}
            <button onClick={() => apply(EMPTY_FILTERS)} className="text-xs text-primary hover:underline">
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* entries */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-muted text-xs uppercase text-muted-foreground">
              <tr>
                <th className="w-8 p-2" />
                <th className="p-2 text-start whitespace-nowrap">{t("columns.when")}</th>
                <th className="p-2 text-start">{t("columns.severity")}</th>
                <th className="p-2 text-start">{t("columns.event")}</th>
                <th className="p-2 text-start">{t("columns.record")}</th>
                <th className="p-2 text-start">{t("columns.by")}</th>
                <th className="p-2 text-start">{t("columns.ip")}</th>
              </tr>
            </thead>
            <tbody>
              {loading && items.length === 0 && (
                <tr><td colSpan={7} className="p-6 text-center text-muted-foreground"><LoadingLabel label={t("loading")} /></td></tr>
              )}
              {!loading && items.length === 0 && (
                <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">{t("empty")}</td></tr>
              )}
              {items.map((e) => {
                const expanded = open.has(e.id);
                const hasDetails = e.changes.length > 0 || (e.data && Object.keys(e.data).length > 0) || !!e.correlation_id;
                const questions = (e.data?.questions ?? undefined) as Record<string, string> | undefined;
                const details = Object.entries(e.data ?? {}).filter(([k]) => k !== "questions" && k !== "title");
                return (
                  <Fragment key={e.id}>
                    <tr
                      className={`border-t border-border ${hasDetails ? "cursor-pointer" : ""} hover:bg-accent hover:text-accent-foreground`}
                      onClick={() => hasDetails && toggle(e.id)}
                    >
                      <td className="p-2 text-muted-foreground">
                        {hasDetails && (expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} className="rtl:-scale-x-100" />)}
                      </td>
                      <td className="p-2 whitespace-nowrap text-muted-foreground">{formatTime(e.occurred_at, locale)}</td>
                      <td className="p-2"><SeverityBadge severity={e.severity} /></td>
                      <td className="p-2">
                        <span className="font-medium text-foreground">{actionLabel(e.action, e.action_label)}</span>
                        {e.changes.length > 0 && (
                          <span className="ms-2 text-xs text-muted-foreground">
                            {t("fieldCount", { count: e.changes.length })}
                          </span>
                        )}
                      </td>
                      <td className="p-2">
                        {e.entity_type && (
                          <button
                            className="text-start hover:underline"
                            title={t("showRecordHistory")}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              if (e.entity_id !== null)
                                apply({ ...EMPTY_FILTERS, entity_type: e.entity_type!, entity_id: String(e.entity_id) });
                            }}
                          >
                            <span className="text-xs text-muted-foreground capitalize">{entityLabel(e.entity_type)} </span>
                            <span className="text-foreground">{recordName(e)}</span>
                          </button>
                        )}
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        {e.actor_id !== null ? (
                          <button
                            className="hover:underline"
                            title={t("showPersonActions")}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              apply({ actor_id: String(e.actor_id) });
                            }}
                          >
                            {personName(e.actor_id)}
                          </button>
                        ) : (
                          <span className="text-muted-foreground">{t("system")}</span>
                        )}
                      </td>
                      <td className="p-2 whitespace-nowrap font-mono text-xs text-muted-foreground">{e.ip ?? "—"}</td>
                    </tr>
                    {expanded && (
                      <tr className="border-t border-border bg-background">
                        <td />
                        <td colSpan={6} className="p-3 space-y-3">
                          <ChangeList changes={e.changes} entityType={e.entity_type} names={names} questions={questions} />
                          {details.length > 0 && (
                            <dl className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
                              {details.map(([k, v]) => (
                                <Fragment key={k}>
                                  <dt className="text-muted-foreground">{translated(t, `fields.${k}`, k.replace(/_/g, " "))}</dt>
                                  <dd className="text-foreground break-all">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
                                </Fragment>
                              ))}
                            </dl>
                          )}
                          {e.correlation_id && (
                            <button
                              onClick={() => apply({ ...EMPTY_FILTERS, correlation_id: e.correlation_id! })}
                              className="text-xs text-primary hover:underline"
                            >
                              {t("sameRequest")}
                            </button>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {cursor && (
          <div className="border-t border-border p-3 text-center">
            <button
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-md border border-border px-4 py-2 text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {loadingMore ? t("loading") : t("loadOlder")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
