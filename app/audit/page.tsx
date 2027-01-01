"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Download, Loader2, Lock, RefreshCw, X } from "lucide-react";
import { useAuth } from "@/app/_providers/auth-provider";
import { ChangeList } from "@/components/audit/change-list";
import { AuditService } from "@/services/audit/audit";
import { showErrorToast, showInfoToast } from "@/utils/toaster/toaster";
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
import { LookupPicker } from "@/components/workflow/settings/id-picker";
import { LookupService } from "@/services/lookup/lookup";
import { WorkflowService } from "@/services/workflow/workflows";

const auditService = new AuditService();
const PAGE_SIZE = 50;
const lookups = new LookupService();
const workflows = new WorkflowService();
const findPeople = (text?: string) => lookups.employees(text, 50);
const findWorkflows = async (text?: string) => (await workflows.list({ q: text, limit: 50 })).items;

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
  workflow_id: string;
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
  workflow_id: "",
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
    workflow_id: f.workflow_id ? Number(f.workflow_id) : undefined,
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

// per kind of record, the keys of `data` that hold an employee's id
const PEOPLE_KEYS: Record<string, string[]> = {
  workflow_instance: ["from_employee", "to_employee"],
  task_delegation: ["employee_id", "delegate_id"],
};

// only a person does these: without an actor it isn't told, not "the system"
const PERSON_ACTIONS = [
  "workflow.task_claimed", "workflow.task_decided", "workflow.task_resubmitted",
  "workflow.deadline_paused", "workflow.deadline_resumed",
];

// the entries whose data holds times to show as times
const TIMED_ACTIONS = [
  "delegation.created", "delegation.ended", "workflow.task_delegated", "workflow.task_undelegated",
  "workflow.deadline_paused", "workflow.deadline_resumed",
];
const TIME_KEYS = ["starts_at", "ends_at", "due_at"];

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

  // the names of what was picked: a page with no entries names nobody
  const [picked, setPicked] = useState<{ person?: string; workflow?: string }>({});
  const [exporting, setExporting] = useState(false);

  async function exportCsv() {
    setExporting(true);
    try {
      const { file, truncated } = await auditService.export(toQuery(applied));
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = "audit-log.csv";
      a.click();
      URL.revokeObjectURL(url);
      if (truncated) showInfoToast(t("export.truncated"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("export.failed"));
    } finally {
      setExporting(false);
    }
  }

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
    applied.actor_id && {
      key: "actor_id",
      label: t("byChip", { name: names.employee?.[applied.actor_id] ?? picked.person ?? t("employeeNumber", { id: applied.actor_id }) }),
    },
    applied.workflow_id && {
      key: "workflow_id",
      label: t("workflowChip", { name: picked.workflow ?? `#${applied.workflow_id}` }),
    },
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
                    // people and workflows belong to an organisation
                    setFilters((f) => ({ ...f, actor_id: "", workflow_id: "" }));
                    setApplied((f) => ({ ...f, actor_id: "", workflow_id: "" }));
                  }}
                  className={`px-3 py-1.5 capitalize ${scope === s ? "bg-primary text-primary-foreground" : "bg-background text-foreground hover:bg-accent"}`}
                >
                  {t(`scope.${s}`)}
                </button>
              ))}
            </div>
          )}
          {scope === "organisation" && (
            <button
              onClick={() => void exportCsv()}
              disabled={exporting}
              aria-busy={exporting}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            >
              {exporting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
              {t("export.button")}
            </button>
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
        {scope === "organisation" && (
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {([
              { key: "actor_id", of: "person", kind: "units", find: findPeople },
              { key: "workflow_id", of: "workflow", kind: "workflows", find: findWorkflows },
            ] as const).map((p) => (
              <div key={p.key} className="text-xs text-muted-foreground space-y-1">
                <span aria-hidden="true">{t(p.of)}</span>
                <LookupPicker
                  kind={p.kind}
                  find={p.find}
                  clearable
                  value={filters[p.key] ? Number(filters[p.key]) : null}
                  name={picked[p.of] ?? (p.of === "person" ? (names.employee?.[filters.actor_id] ?? "") : "")}
                  placeholder={t("any")}
                  label={t(p.of)}
                  onPick={(id, name) => {
                    setPicked((was) => ({ ...was, [p.of]: name }));
                    apply({ [p.key]: String(id) } as Partial<Filters>);
                  }}
                  onClear={() => apply({ [p.key]: "" } as Partial<Filters>)}
                />
              </div>
            ))}
          </div>
        )}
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
                const hasDetails = !!e.masked || e.changes.length > 0 || (e.data && Object.keys(e.data).length > 0) || !!e.correlation_id;
                const questions = (e.data?.questions ?? undefined) as Record<string, string> | undefined;
                // employee ids in data, shown by name; an empty one isn't shown at all
                const people = PEOPLE_KEYS[e.entity_type ?? ""] ?? [];
                const details = Object.entries(e.data ?? {}).filter(
                  ([k, v]) => k !== "questions" && k !== "title" && !(people.includes(k) && v === null),
                );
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
                        {e.masked && (
                          <span className="ms-2 inline-flex items-center gap-1 rounded border border-border bg-muted px-1.5 text-xs text-muted-foreground">
                            <Lock size={12} aria-hidden="true" />
                            {t("masked.badge")}
                          </span>
                        )}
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
                              setPicked((was) => ({ ...was, person: personName(e.actor_id) ?? undefined }));
                              apply({ actor_id: String(e.actor_id) });
                            }}
                          >
                            {personName(e.actor_id)}
                          </button>
                        ) : (
                          <span className="text-muted-foreground">{t(PERSON_ACTIONS.includes(e.action) ? "notShown" : "system")}</span>
                        )}
                      </td>
                      <td className="p-2 whitespace-nowrap font-mono text-xs text-muted-foreground">{e.ip ?? (e.masked ? t("masked.value") : "—")}</td>
                    </tr>
                    {expanded && (
                      <tr className="border-t border-border bg-background">
                        <td />
                        <td colSpan={6} className="p-3 space-y-3">
                          {e.masked && <p className="text-xs text-muted-foreground">{t("masked.note")}</p>}
                          <ChangeList changes={e.changes} entityType={e.entity_type} names={names} questions={questions} />
                          {details.length > 0 && (
                            <dl className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
                              {details.map(([k, v]) => {
                                const person = people.includes(k) && typeof v === "number" ? personName(v) : null;
                                let text = typeof v === "object" ? JSON.stringify(v) : String(v);
                                if (k === "workflow_ids" && v === null && e.entity_type === "task_delegation") text = t("allWorkflows");
                                else if (TIME_KEYS.includes(k) && typeof v === "string" && TIMED_ACTIONS.includes(e.action)) {
                                  text = formatTime(v, locale);
                                }
                                return (
                                  <Fragment key={k}>
                                    <dt className="text-muted-foreground">
                                      {person !== null ? translated(t, `people.${k}`, k) : translated(t, `fields.${k}`, k.replace(/_/g, " "))}
                                    </dt>
                                    <dd className="text-foreground break-all">
                                      {person !== null ? <bdi>{person}</bdi> : text}
                                    </dd>
                                  </Fragment>
                                );
                              })}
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
