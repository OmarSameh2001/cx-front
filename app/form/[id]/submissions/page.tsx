"use client";

import { formatDateTime } from "@/utils/helper/dates";
import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ChartColumn, PenLine } from "lucide-react";
import Table from "@/components/table/table";
import FilterBar from "@/components/results/filter-bar";
import type { SortState } from "@/dto/table/table";
import { FormService } from "@/services/form/form";
import { SubmissionService } from "@/services/submission/submission";
import type { FormRead } from "@/dto/form/form";
import { REVIEW_FILTERS, type ReviewFilter, type SubmissionRead } from "@/dto/submission/submission";
import { showErrorToast } from "@/utils/toaster/toaster";
import { HttpError } from "@/services/http";
import { useAuth } from "@/app/_providers/auth-provider";
import { AccessDenied } from "@/components/auth/access-denied";
import { canReviewForm } from "@/utils/form/access";
import { fromQuery, rangeProblem, toListParams, toQueryString, type FilterState } from "@/utils/results/filters";
import { useLocale, useTranslations } from "next-intl";

const formService = new FormService();
const submissionService = new SubmissionService();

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
  const searchParams = useSearchParams();
  const { user, isAdmin, permissions, loading: authLoading } = useAuth();
  const COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "submitter_name", name: t("columns.submitter"), type: "text", sortable: false },
    { key: "about_display", name: t("columns.about"), type: "text", sortable: false },
    { key: "status", name: t("columns.status"), type: "status" },
    { key: "review_display", name: t("columns.review"), type: "text", sortable: false },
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

  // the results page's link carries its filters (T2.7.4)
  const [filters, setFilters] = useState<FilterState>(() => fromQuery(searchParams));
  const [submitterSearch, setSubmitterSearch] = useState("");
  // the review a response is at (T2.10.13); "" is any
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter | "">("");
  // what is typed is applied once typing stops; a page number belongs to the
  // search and filters it was reached with, so the two change together
  const [applied, setApplied] = useState({ search: "", filters });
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

  useEffect(() => {
    if (submitterSearch === applied.search && filters === applied.filters) return;
    const timer = setTimeout(() => {
      setApplied({ search: submitterSearch, filters });
      setCurrentPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [submitterSearch, filters, applied]);

  const fetchPage = useCallback(
    async (params: {
      page: number;
      limit: number;
      filters: FilterState;
      search: string;
      sortKey: string;
      sortDir: string;
      review: ReviewFilter | "";
    }) => {
      const thisReq = ++reqId.current;
      setLoading(true);
      try {
        const apiSortKey = SORT_KEY_MAP[params.sortKey] ?? "started_at";
        const res = await submissionService.list({
          form_id: Number(id),
          ...toListParams(params.filters),
          submitter_search: params.search || undefined,
          review_in: params.review || undefined,
          sort_by: apiSortKey,
          sort_dir: params.sortDir,
          limit: params.limit,
          offset: (params.page - 1) * params.limit,
        });
        if (thisReq !== reqId.current) return;
        setItems(res.items);
        setTotal(res.total);
        // responses went away since: show the last page there still is
        if (res.items.length === 0 && res.total > 0 && params.page > 1) {
          setCurrentPage(Math.ceil(res.total / params.limit));
        }
      } catch (e) {
        if (thisReq !== reqId.current) return;
        showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      } finally {
        if (thisReq === reqId.current) setLoading(false);
      }
    },
    [id, t]
  );

  useEffect(() => {
    // the bar says what's wrong with a range; the list stays as it is
    if (rangeProblem(applied.filters)) return;
    fetchPage({
      page: currentPage,
      limit: itemsPerPage,
      filters: applied.filters,
      search: applied.search,
      sortKey: sort.key,
      sortDir: sort.dir,
      review: reviewFilter,
    });
  }, [fetchPage, currentPage, itemsPerPage, applied, sort, reviewFilter]);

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
        about_display: [sub.subject_employee_name, sub.subject_unit_name].filter(Boolean).join(" · ") || "—",
        // an unscored questionnaire has no score, not 0
        score_display: sub.score == null || !sub.scored ? "—" : `${Math.round(sub.score)}/100`,
        started_at_display: formatDate(sub.started_at, locale),
        submitted_at_display: sub.submitted_at ? formatDate(sub.submitted_at, locale) : "—",
        review_display: sub.review?.status
          ? `${t(`review.${sub.review.status}`)}${sub.review.overdue ? ` · ${t("review.overdue")}` : ""}`
          : "—",
      })),
    [items, locale, t]
  );

  // only the form's reviewers see its submissions; anyone else would just get
  // a list of their own, so say so plainly instead
  const denied =
    formForbidden ||
    (!!form && !authLoading && !canReviewForm(form, { userId: user?.id, isAdmin, permissions }));
  if (denied) return <AccessDenied />;

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={`/form/${id}`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
          {t("backToForm")}
        </Link>
        {form && (form.type === "exam" || form.scoring?.enabled) && (
          <Link
            href={`/form/${id}/grade`}
            data-testid="bulk-grade-link"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs border border-border bg-card hover:bg-accent text-foreground ms-auto"
          >
            <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
            {t("bulk.open")}
          </Link>
        )}
        <Link
          href={`/form/${id}/results${toQueryString(filters)}`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs border border-border bg-card hover:bg-accent text-foreground"
        >
          <ChartColumn className="h-3.5 w-3.5" aria-hidden="true" />
          {t("viewResults")}
        </Link>
      </div>

      <FilterBar formId={Number(id)} value={filters} onChange={setFilters}>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("columns.review")}</span>
          <select
            value={reviewFilter}
            onChange={(e) => {
              setReviewFilter(e.target.value as ReviewFilter | "");
              setCurrentPage(1);
            }}
            className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="">{t("review.any")}</option>
            {REVIEW_FILTERS.map((r) => (
              <option key={r} value={r}>
                {t(`review.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("columns.submitter")}</span>
          <input
            type="text"
            placeholder={t("searchSubmitter")}
            aria-label={t("searchSubmitter")}
            value={submitterSearch}
            maxLength={100}
            onChange={(e) => setSubmitterSearch(e.target.value)}
            className="w-full px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </label>
      </FilterBar>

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
      <p className="text-xs text-muted-foreground">{t("total", { count: total })}</p>
    </div>
  );
}

function formatDate(s: string, locale: string): string {
  try {
    return formatDateTime(s, locale);
  } catch {
    return s;
  }
}
