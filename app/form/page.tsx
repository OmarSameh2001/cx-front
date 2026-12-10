"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import Table from "@/components/table/table";
import { FormService } from "@/services/form/form";
import { useAuth } from "@/app/_providers/auth-provider";
import type { FormSummary } from "@/dto/form/form";
import { canReviewForm, canViewForm, type Viewer } from "@/utils/form/access";
import { useTranslations } from "next-intl";
import { translated } from "@/i18n/dynamic";

const formService = new FormService();

type ScopeFilter = "all" | "mine" | "my_units";
type StatusFilter = "all" | "active" | "inactive" | "archived";

export default function FormListPage() {
  const t = useTranslations("forms");
  const tc = useTranslations("common");
  const COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "name", name: t("columns.name"), type: "text" },
    { key: "type_display", name: t("columns.type"), type: "text" },
    { key: "submitter_type_display", name: t("columns.submitters"), type: "text" },
    { key: "status_display", name: t("columns.status"), type: "status" },
    { key: "created_at", name: t("columns.created"), type: "date" },
  ];
  const { user, isAdmin, permissions } = useAuth();
  const router = useRouter();
  const viewer: Viewer = { userId: user?.id, isAdmin, permissions };

  const [items, setItems] = useState<FormSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [nameQuery, setNameQuery] = useState("");
  const [formType, setFormType] = useState("");
  const [submitterFilter, setSubmitterFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  const cache = useRef<Map<string, { items: FormSummary[]; total: number }>>(new Map());
  const reqId = useRef(0);

  const fetchPage = useCallback(
    async (params: {
      page: number;
      limit: number;
      name: string;
      formType: string;
      submitter: string;
      status: StatusFilter;
      scope: ScopeFilter;
    }) => {
      if (!user) return;

      const thisReq = ++reqId.current;
      const { active, archived } = statusToFlags(params.status);
      const key = JSON.stringify(params);
      const hit = cache.current.get(key);
      if (hit) {
        setItems(hit.items);
        setTotal(hit.total);
        return;
      }

      setLoading(true);
      setError(null);
      const offset = (params.page - 1) * params.limit;
      try {
        let res;
        if (params.scope === "my_units") {
          res = await formService.listAssignedToMe({
            name: params.name || undefined,
            form_type: params.formType || undefined,
            limit: params.limit,
            offset,
          });
        } else {
          res = await formService.list({
            name: params.name || undefined,
            form_type: params.formType || undefined,
            submitter_type: params.submitter || undefined,
            is_active: active,
            is_archived: archived,
            created_by: params.scope === "mine" ? user.id : undefined,
            limit: params.limit,
            offset,
          });
        }

        if (thisReq !== reqId.current) return;

        let fetchedItems = res.items as FormSummary[];
        if (params.scope === "my_units" && params.submitter) {
          fetchedItems = fetchedItems.filter((f) =>
            f.submitter_type.includes(params.submitter)
          );
        }

        const entry = { items: fetchedItems, total: res.total };
        cache.current.set(key, entry);
        setItems(entry.items);
        setTotal(entry.total);
      } catch {
        if (thisReq !== reqId.current) return;
        setError(t("loadFailed"));
      } finally {
        if (thisReq !== reqId.current) return;
        setLoading(false);
      }
    },
    [user, t]
  );

  useEffect(() => {
    fetchPage({ page: currentPage, limit: itemsPerPage, name: nameQuery, formType, submitter: submitterFilter, status: statusFilter, scope: scopeFilter });
  }, [fetchPage, currentPage, itemsPerPage, nameQuery, formType, submitterFilter, statusFilter, scopeFilter]);

  function applyFilter(change: Partial<{ nameQuery: string; formType: string; submitterFilter: string; statusFilter: StatusFilter; scopeFilter: ScopeFilter }>) {
    if (change.nameQuery !== undefined) setNameQuery(change.nameQuery);
    if (change.formType !== undefined) setFormType(change.formType);
    if (change.submitterFilter !== undefined) setSubmitterFilter(change.submitterFilter);
    if (change.statusFilter !== undefined) setStatusFilter(change.statusFilter);
    if (change.scopeFilter !== undefined) setScopeFilter(change.scopeFilter);
    setCurrentPage(1);
  }

  const totalPages = Math.max(1, Math.ceil(total / itemsPerPage));
  const hasNextPage = currentPage < totalPages;

  const tableRows = useMemo(
    () =>
      items.map((form) => ({
        ...form,
        type_display: translated(tc, `formType.${form.type}`, form.type),
        submitter_type_display: form.submitter_type.map((s) => translated(tc, `submitterType.${s}`, s)).join(", "),
        status_display: form.is_archived ? "archived" : form.is_active ? "active" : "inactive",
      })),
    [items, tc]
  );

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-4">
      {error && <p className="text-sm text-red-500">{error}</p>}

      <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-40">
            <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchLabel")}
              value={nameQuery}
              onChange={(e) => applyFilter({ nameQuery: e.target.value })}
              className="w-full ps-8 pe-3 py-1.5 text-sm rounded border border-border bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
          <select
            aria-label={t("filterByType")}
            value={formType}
            onChange={(e) => applyFilter({ formType: e.target.value })}
            className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="">{t("allTypes")}</option>
            <option value="questionnaire">{t("questionnaire")}</option>
            <option value="exam">{t("exam")}</option>
          </select>
          <select
            aria-label={t("filterBySubmitter")}
            value={submitterFilter}
            onChange={(e) => applyFilter({ submitterFilter: e.target.value })}
            className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="">{t("allSubmitters")}</option>
            <option value="employee">{t("employee")}</option>
            <option value="customer">{t("customer")}</option>
          </select>
          <select
            aria-label={t("filterByStatus")}
            value={statusFilter}
            onChange={(e) => applyFilter({ statusFilter: e.target.value as StatusFilter })}
            className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="all">{t("allStatuses")}</option>
            <option value="active">{t("active")}</option>
            <option value="inactive">{t("inactive")}</option>
            <option value="archived">{t("archived")}</option>
          </select>
          <select
            aria-label={t("filterByScope")}
            value={scopeFilter}
            onChange={(e) => applyFilter({ scopeFilter: e.target.value as ScopeFilter })}
            className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="all">{t("allForms")}</option>
            <option value="mine">{t("mine")}</option>
            <option value="my_units">{t("myUnits")}</option>
          </select>
        </div>

        <Table
          name={t("title")}
          columns={COLUMNS}
          data={tableRows}
          loading={loading}
          query=""
          base="form"
          addNew={() => router.push("/form/create")}
          addNewPermission="forms:create"
          buttonName={t("create")}
          actions={[
            // only where the page would open; respondents answer from their dashboard
            {
              name: "view",
              onClick: (id) => router.push(`/form/${id}`),
              visible: (row: FormSummary) => canViewForm(row, viewer),
            },
            {
              name: "submissions",
              onClick: (id) => router.push(`/form/${id}/submissions`),
              visible: (row: FormSummary) => canReviewForm(row, viewer),
            },
          ]}
          pagination={{
            currentPage,
            setCurrentPage,
            totalPages,
            hasNextPage,
            itemsPerPage,
            setItemsPerPage: (n) => {
              setItemsPerPage(n);
              setCurrentPage(1);
            },
          }}
        />
    </div>
  );
}

function statusToFlags(status: StatusFilter): { active: boolean | undefined; archived: boolean | undefined } {
  if (status === "active") return { active: true, archived: false };
  if (status === "inactive") return { active: false, archived: false };
  if (status === "archived") return { active: undefined, archived: true };
  return { active: undefined, archived: undefined };
}
