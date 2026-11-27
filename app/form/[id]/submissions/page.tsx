"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import Table from "@/components/table/table";
import type { SortState } from "@/dto/table/table";
import { FormService } from "@/services/form/form";
import { SubmissionService } from "@/services/submission/submission";
import type { FormRead } from "@/dto/form/form";
import type { SubmissionRead } from "@/dto/submission/submission";
import { showErrorToast } from "@/utils/toaster/toaster";
import { HttpError } from "@/services/http";
import { useAuth } from "@/app/_providers/auth-provider";
import { AccessDenied } from "@/components/auth/access-denied";
import { canReviewForm } from "@/utils/form/access";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale } from "@/i18n/dynamic";

const formService = new FormService();
const submissionService = new SubmissionService();

const STATUSES = ["in_progress", "submitted", "late", "expired"] as const;

const SORT_KEY_MAP: Record<string, string> = {
  status: "status",
  attempt_number: "attempt_number",
  score_display: "score",
  started_at_display: "started_at",
  submitted_at_display: "submitted_at",
};

export default function FormSubmissionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const t = useTranslations("submissions");
  const locale = useLocale();
  const router = useRouter();
  const { user, isAdmin, permissions, loading: authLoading } = useAuth();
  const COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "submitter_name", name: t("columns.submitter"), type: "text", sortable: false },
    { key: "status", name: t("columns.status"), type: "status" },
    { key: "attempt_number", name: t("columns.attempt"), type: "text" },
    { key: "score_display", name: t("columns.score"), type: "text" },
    { key: "started_at_display", name: t("columns.started"), type: "text" },
    { key: "submitted_at_display", name: t("columns.submitted"), type: "text" },
  ];

  const [form, setForm] = useState<FormRead | null>(null);
  // the backend refused the form outright (no access to it at all)
  const [formForbidden, setFormForbidden] = useState(false);
  const [items, setItems] = useState<SubmissionRead[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState("");
  const [submitterSearch, setSubmitterSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<SortState>({ key: "started_at_display", dir: "desc" });
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  const reqId = useRef(0);

  useEffect(() => {
    formService
      .getById(Number(id))
      .then(setForm)
      .catch((e) => {
        if (e instanceof HttpError && e.status === 403) setFormForbidden(true);
      });
  }, [id]);

  // debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(submitterSearch), 350);
    return () => clearTimeout(timer);
  }, [submitterSearch]);

  const fetchPage = useCallback(
    async (params: {
      page: number;
      limit: number;
      status: string;
      search: string;
      sortKey: string;
      sortDir: string;
    }) => {
      const thisReq = ++reqId.current;
      setLoading(true);
      try {
        const apiSortKey = SORT_KEY_MAP[params.sortKey] ?? "started_at";
        const res = await submissionService.list({
          form_id: Number(id),
          status_in: params.status || undefined,
          submitter_search: params.search || undefined,
          sort_by: apiSortKey,
          sort_dir: params.sortDir,
          limit: params.limit,
          offset: (params.page - 1) * params.limit,
        });
        if (thisReq !== reqId.current) return;
        setItems(res.items);
        setTotal(res.total);
      } catch (e) {
        if (thisReq !== reqId.current) return;
        showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      } finally {
        if (thisReq !== reqId.current) return;
        setLoading(false);
      }
    },
    [id, t]
  );

  useEffect(() => {
    fetchPage({
      page: currentPage,
      limit: itemsPerPage,
      status: statusFilter,
      search: debouncedSearch,
      sortKey: sort.key,
      sortDir: sort.dir,
    });
  }, [fetchPage, currentPage, itemsPerPage, statusFilter, debouncedSearch, sort]);

  function applyStatus(s: string) {
    setStatusFilter(s);
    setCurrentPage(1);
  }

  function handleSort(columnKey: string) {
    setSort((prev) =>
      prev.key === columnKey
        ? { key: columnKey, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key: columnKey, dir: "desc" }
    );
    setCurrentPage(1);
  }

  const totalPages = Math.max(1, Math.ceil(total / itemsPerPage));
  const hasNextPage = currentPage < totalPages;

  const tableRows = useMemo(
    () =>
      items.map((sub) => ({
        ...sub,
        submitter_name: sub.anonymous ? t("anonymous") : sub.submitter_name ?? "—",
        score_display: sub.score == null ? "—" : `${Math.round(sub.score)}/100`,
        started_at_display: formatDate(sub.started_at, locale),
        submitted_at_display: sub.submitted_at ? formatDate(sub.submitted_at, locale) : "—",
      })),
    [items, locale]
  );

  // only the form's reviewers see its submissions; anyone else would just get
  // a list of their own, so say so plainly instead
  const denied =
    formForbidden ||
    (!!form && !authLoading && !canReviewForm(form, { userId: user?.id, isAdmin, permissions }));
  if (denied) return <AccessDenied />;

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-6">
      <Link
        href={`/form/${id}`}
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
        {t("backToForm")}
      </Link>

      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          placeholder={t("searchSubmitter")}
          aria-label={t("searchSubmitter")}
          value={submitterSearch}
          onChange={(e) => {
            setSubmitterSearch(e.target.value);
            setCurrentPage(1);
          }}
          className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary min-w-[180px]"
        />
        <select
          value={statusFilter}
          onChange={(e) => applyStatus(e.target.value)}
          className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
        >
          <option value="">{t("allStatuses")}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`status.${s}`)}
            </option>
          ))}
        </select>
      </div>

      <Table
        name={form ? t("formTitle", { form: form.name }) : t("title")}
        columns={COLUMNS}
        data={tableRows}
        loading={loading}
        query=""
        base="submissions"
        sort={sort}
        onSort={handleSort}
        actions={[
          { name: "view", onClick: (id) => router.push(`/submissions/${id}`), permission: "" },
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

function formatDate(s: string, locale: string): string {
  try {
    return new Date(s).toLocaleString(formatLocale(locale));
  } catch {
    return s;
  }
}
