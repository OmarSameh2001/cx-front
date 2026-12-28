"use client";

import { formatDateTime } from "@/utils/helper/dates";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useSearchParams } from "next/navigation";
import Table from "@/components/table/table";
import { DecisionCell } from "@/components/submission/decision";
import { SubmissionService } from "@/services/submission/submission";
import type { SubmissionRead } from "@/dto/submission/submission";
import { showErrorToast } from "@/utils/toaster/toaster";
import { useLocale, useTranslations } from "next-intl";

const submissionService = new SubmissionService();

export default function MySubmissionsPage() {
  const t = useTranslations("submissions");
  const locale = useLocale();
  const COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "form_display", name: t("columns.form"), type: "text" },
    { key: "attempt_number", name: t("columns.attempt"), type: "text" },
    { key: "status", name: t("columns.status"), type: "status" },
    { key: "decision_display", name: t("columns.decision"), type: "text" },
    { key: "started_at_display", name: t("columns.started"), type: "text" },
    { key: "submitted_at_display", name: t("columns.submitted"), type: "text" },
    { key: "score_display", name: t("columns.score"), type: "text" },
  ];
  const params = useSearchParams();
  const formId = params.get("form_id");
  const router = useRouter();

  const [items, setItems] = useState<SubmissionRead[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    submissionService
      .listMine({
        limit: itemsPerPage,
        offset: (currentPage - 1) * itemsPerPage,
        form_id: formId ? Number(formId) : undefined,
      })
      .then((page) => {
        if (!cancelled) {
          setItems(page.items);
          setTotal(page.total);
        }
      })
      .catch(() => {
        if (!cancelled) showErrorToast(t("loadMineFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [formId, currentPage, itemsPerPage, t]);

  const totalPages = Math.max(1, Math.ceil(total / itemsPerPage));
  const hasNextPage = currentPage < totalPages;

  const tableRows = useMemo(
    () =>
      items.map((s) => ({
        ...s,
        form_display: s.form_name ?? `#${s.form_id}`,
        decision_display: <DecisionCell decision={s.decision} />,
        started_at_display: formatDate(s.started_at, locale),
        submitted_at_display: s.submitted_at ? formatDate(s.submitted_at, locale) : "—",
        // an unscored questionnaire has no score, not 0
        score_display: s.score == null || !s.scored ? "—" : `${Math.round(s.score)}/100`,
      })),
    [items, locale]
  );

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6">
      <Table
        name={t("mine")}
        columns={COLUMNS}
        data={tableRows}
        loading={loading}
        query=""
        base="submissions"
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
    return formatDateTime(s, locale);
  } catch {
    return s;
  }
}
