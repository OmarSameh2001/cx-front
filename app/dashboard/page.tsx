"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Clock, FileText, RotateCw } from "lucide-react";
import { FormService } from "@/services/form/form";
import type { AssignedFormSummary, MyStatus } from "@/dto/form/form";
import { showErrorToast } from "@/utils/toaster/toaster";
import { useLocale, useTranslations } from "next-intl";
import { formatLocale } from "@/i18n/dynamic";
import { LoadingLabel } from "@/components/loading/loading-label";

const formService = new FormService();

const OPEN_STATUSES: MyStatus[] = ["not_started", "in_progress"];
const DONE_STATUSES: MyStatus[] = ["submitted", "late", "expired"];

export default function DashboardPage() {
  const t = useTranslations("dashboard");
  const tc = useTranslations("common");
  const [tab, setTab] = useState<"open" | "done">("open");
  const [items, setItems] = useState<AssignedFormSummary[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    formService
      .listAssignedToMe({ limit: 100 })
      .then((page) => {
        if (!cancelled) setItems(page.items);
      })
      .catch(() => {
        if (!cancelled) showErrorToast(t("loadFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const filtered = useMemo(() => {
    const allow = tab === "open" ? OPEN_STATUSES : DONE_STATUSES;
    return items.filter((i) => allow.includes(i.my_status));
  }, [items, tab]);

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("subtitle")}
        </p>
      </header>

      <div className="flex gap-2 border-b border-border">
        <TabButton active={tab === "open"} onClick={() => setTab("open")}>
          {t("openTab")}
        </TabButton>
        <TabButton active={tab === "done"} onClick={() => setTab("done")}>
          {t("doneTab")}
        </TabButton>
      </div>

      {loading ? (
        <div className="rounded-lg bg-card text-card-foreground border border-border p-10 text-center text-sm text-muted-foreground">
          <LoadingLabel label={tc("loading")} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg bg-card text-card-foreground border border-border p-10 text-center text-sm text-muted-foreground">
          {tab === "open" ? t("noneOpen") : t("noneDone")}
        </div>
      ) : (
        <div className="grid gap-3 grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((f) => (
            <FormCard key={f.id} form={f} tab={tab} />
          ))}
        </div>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "px-4 py-2 -mb-px text-sm font-medium border-b-2 transition-colors",
        active
          ? "border-primary text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

function FormCard({
  form,
  tab,
}: {
  form: AssignedFormSummary;
  tab: "open" | "done";
}) {
  const t = useTranslations("dashboard");
  const tc = useTranslations("common");
  const locale = useLocale();
  const start = form.can_start !== false;
  const links: { href: string; label: string }[] = [];
  if (tab === "open") {
    if (start) links.push({ href: `/exam/${form.id}`, label: form.my_status === "in_progress" ? t("resume") : t("start") });
  } else {
    links.push({ href: `/submissions/mine?form_id=${form.id}`, label: t("view") });
    if (start) links.push({ href: `/exam/${form.id}`, label: form.type === "exam" ? t("tryAgain") : t("answerAgain") });
  }
  const date = (iso: string) =>
    new Date(iso).toLocaleString(formatLocale(locale), { dateStyle: "medium", timeStyle: "short" });
  const when =
    form.availability === "not_yet_open" && form.opens_at
      ? t("opensOn", { date: date(form.opens_at) })
      : form.availability === "closed" && form.closes_at
        ? t("closedOn", { date: date(form.closes_at) })
        : form.closes_at
          ? t("closesOn", { date: date(form.closes_at) })
          : null;

  return (
    <div className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3 hover:shadow-md transition">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
          <h2 dir="auto" className="text-base font-semibold text-foreground line-clamp-1">
            {form.name}
          </h2>
        </div>
        <span
          className={[
            "shrink-0 text-xs px-2 py-0.5 rounded-full border",
            form.type === "exam"
              ? "bg-primary/10 text-primary border-primary/40"
              : "bg-muted text-muted-foreground border-border",
          ].join(" ")}
        >
          {tc(`formType.${form.type}`)}
        </span>
      </div>
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span>{t("statusLine", { status: tc(`myStatus.${form.my_status}`) })}</span>
        {form.time_limit_minutes != null && (
          <span className="flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {tc("minutes", { count: form.time_limit_minutes })}
          </span>
        )}
        {form.max_attempts != null && (
          <span className="flex items-center gap-1">
            <RotateCw className="h-3 w-3" />
            <span dir="ltr">{form.attempts_used}/{form.max_attempts}</span>
          </span>
        )}
        {when && <span>{when}</span>}
      </div>
      <div className="mt-auto pt-2 border-t border-border flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="inline-flex items-center gap-1 rounded-md px-1 py-1 pointer-coarse:min-h-11 text-primary transition-colors hover:bg-accent"
          >
            {l.label} <span aria-hidden="true" className="rtl:hidden">→</span>
            <span aria-hidden="true" className="ltr:hidden">←</span>
          </Link>
        ))}
        {links.length === 0 && <span className="px-1 py-1 text-muted-foreground font-normal">{t("notOpen")}</span>}
      </div>
    </div>
  );
}
