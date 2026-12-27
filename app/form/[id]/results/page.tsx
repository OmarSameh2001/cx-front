"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { use, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChartColumn, ClipboardList, Download, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { AccessDenied } from "@/components/auth/access-denied";
import { LoadingLabel } from "@/components/loading/loading-label";
import FilterBar from "@/components/results/filter-bar";
import OverviewTiles from "@/components/results/overview-tiles";
import QuestionChart from "@/components/results/question-chart";
import type { FormRead } from "@/dto/form/form";
import type { ExportFormat, ResultsOverview, ResultsSummary } from "@/dto/results/results";
import { FormService } from "@/services/form/form";
import { HttpError } from "@/services/http";
import { ResultsService } from "@/services/results/results";
import { saveBlob } from "@/utils/file/save-blob";
import { canReviewForm } from "@/utils/form/access";
import { activeCount, fromQuery, rangeProblem, toQueryString, toResultsFilters, type FilterState } from "@/utils/results/filters";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const formService = new FormService();
const resultsService = new ResultsService();

interface Loaded {
  key: string;
  overview: ResultsOverview | null;
  summary: ResultsSummary | null;
  // why it couldn't be loaded
  error: string | null;
}

// A form's results (E2.7): the headline numbers, NPS, CSAT and CES, a chart
// per question, filters, and the responses as CSV or Excel.
export default function FormResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const formId = Number(id);
  const t = useTranslations("results");
  const tc = useTranslations("common");
  const tv = useTranslations("visualisation.readyMade");
  const searchParams = useSearchParams();
  const { user, isAdmin, permissions, loading: authLoading } = useAuth();

  const [form, setForm] = useState<FormRead | null>(null);
  const [forbidden, setForbidden] = useState(false);
  // links between this page and the submissions carry the filters
  const [filters, setFilters] = useState<FilterState>(() => fromQuery(searchParams));
  // typing a score sends one request, not one per digit
  const [applied, setApplied] = useState(filters);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [tag, setTag] = useState("");
  const [exporting, setExporting] = useState<ExportFormat | null>(null);

  useEffect(() => {
    formService
      .getById(formId)
      .then(setForm)
      .catch((e) => {
        if (e instanceof HttpError && (e.status === 403 || e.status === 404)) setForbidden(true);
      });
  }, [formId]);

  useEffect(() => {
    const timer = setTimeout(() => setApplied(filters), 350);
    return () => clearTimeout(timer);
  }, [filters]);

  const key = `${formId}${toQueryString(applied)}`;
  const problem = rangeProblem(applied);

  useEffect(() => {
    if (problem) return;
    let cancelled = false;
    const wanted = toResultsFilters(applied);
    Promise.all([resultsService.overview(formId, wanted), resultsService.summary(formId, wanted)])
      .then(([overview, summary]) => !cancelled && setLoaded({ key, overview, summary, error: null }))
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof HttpError && (e.status === 403 || e.status === 404)) setForbidden(true);
        setLoaded({ key, overview: null, summary: null, error: e instanceof Error ? e.message : t("loadFailed") });
      });
    return () => {
      cancelled = true;
    };
  }, [formId, applied, key, problem, t]);

  const questions = useMemo(() => loaded?.summary?.questions ?? [], [loaded]);
  const tags = useMemo(() => [...new Set(questions.flatMap((q) => q.tags))].sort(), [questions]);
  const shown = questions
    .map((question, i) => ({ question, number: i + 1 }))
    .filter(({ question }) => !tags.includes(tag) || question.tags.includes(tag));

  const denied = forbidden || (!!form && !authLoading && !canReviewForm(form, { userId: user?.id, isAdmin, permissions }));
  if (denied) return <AccessDenied />;

  async function exportAs(format: ExportFormat) {
    setExporting(format);
    try {
      const blob = await resultsService.export(formId, toResultsFilters(applied), format);
      saveBlob(blob, `results-form-${formId}.${format}`);
      showSuccessToast(t("exported"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("exportFailed"));
    } finally {
      setExporting(null);
    }
  }

  const refreshing = loaded !== null && loaded.key !== key && !problem;
  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href={`/form/${id}`} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
          {t("backToForm")}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {(isAdmin || !!permissions["dashboards:read"]) && (
            <Link
              href={`/visualisation/form/${id}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs border border-border bg-card hover:bg-accent text-foreground"
            >
              <ChartColumn className="h-3.5 w-3.5" aria-hidden="true" />
              {tv("openFromResults")}
            </Link>
          )}
          <Link
            href={`/form/${id}/submissions${toQueryString(filters)}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs border border-border bg-card hover:bg-accent text-foreground"
          >
            <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
            {t("viewSubmissions")}
          </Link>
        </div>
      </div>

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-foreground">{form ? t("title", { form: form.name }) : t("heading")}</h1>
          {loaded?.overview?.scope === "units" && <p className="text-xs text-muted-foreground">{t("unitsOnly")}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {(["xlsx", "csv"] as const).map((format) => (
            <button
              key={format}
              type="button"
              onClick={() => void exportAs(format)}
              disabled={exporting !== null || problem !== null}
              aria-busy={exporting === format}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-card text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            >
              {exporting === format ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {exporting === format ? t("exporting") : t(`export.${format}`)}
            </button>
          ))}
        </div>
      </header>

      <FilterBar formId={formId} value={filters} onChange={setFilters} />

      {loaded === null && !problem ? (
        <div className="rounded-lg bg-card border border-border p-10 text-center text-sm text-muted-foreground">
          <LoadingLabel label={tc("loading")} />
        </div>
      ) : loaded?.error ? (
        <p role="alert" className="rounded-lg bg-card border border-border p-10 text-center text-sm text-destructive">
          {loaded.error}
        </p>
      ) : loaded?.overview && loaded.summary ? (
        <div className="flex flex-col gap-6" aria-busy={refreshing}>
          {refreshing && (
            <p className="text-xs text-muted-foreground">
              <LoadingLabel label={tc("loading")} />
            </p>
          )}
          <OverviewTiles overview={loaded.overview} />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-foreground">{t("questions")}</h2>
            {tags.length > 0 && (
              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                {t("tag")}
                <select
                  aria-label={t("tag")}
                  value={tags.includes(tag) ? tag : ""}
                  onChange={(e) => setTag(e.target.value)}
                  className="px-3 py-1.5 text-sm rounded border border-border bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="">{t("allTags")}</option>
                  {tags.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {loaded.overview.responses === 0 ? (
            <p className="rounded-lg bg-card border border-border p-10 text-center text-sm text-muted-foreground">
              {activeCount(applied) > 0 ? t("noneMatch") : t("none")}
            </p>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
              {shown.map(({ question, number }) => (
                <QuestionChart key={question.key} number={number} question={question} />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
