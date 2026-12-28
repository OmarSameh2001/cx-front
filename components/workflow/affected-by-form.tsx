"use client";

// After a form is published (E6): the live workflows it no longer fits and the
// dashboards with a chart on a question that is gone. Nothing when all is well.

import { useEffect, useState } from "react";
import Link from "next/link";
import { RotateCw, TriangleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import type { AffectedByForm } from "@/dto/workflow/workflow";
import { WorkflowService } from "@/services/workflow/workflows";

const service = new WorkflowService();

const linkCls = "font-medium text-primary hover:underline";

/** `published`: how often the form was published from this page; asks after each, and never for 0. */
export function AffectedByFormNotice({ formId, published }: { formId: number; published: number }) {
  const t = useTranslations("workflows.affected");
  const tc = useTranslations("common");
  const { isAdmin, permissions } = useAuth();
  const allowed = isAdmin || !!permissions["workflows:read"];
  const [asked, setAsked] = useState(0);
  // which asking it answers: an older one says nothing about the form as it is now
  const wanted = `${formId}|${published}|${asked}`;
  const [answer, setAnswer] = useState<{ of: string; found: AffectedByForm | null } | null>(null);
  const [closed, setClosed] = useState("");

  useEffect(() => {
    if (!allowed || published === 0) return;
    let cancelled = false;
    service
      .affectedByForm(formId)
      .then((found) => !cancelled && setAnswer({ of: wanted, found }))
      .catch(() => !cancelled && setAnswer({ of: wanted, found: null }));
    return () => {
      cancelled = true;
    };
  }, [allowed, formId, published, wanted]);

  if (!allowed || published === 0 || answer?.of !== wanted || closed === wanted) return null;
  const { found } = answer;
  if (!found) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground">
        <span className="min-w-0 flex-1">{t("failed")}</span>
        <button
          type="button"
          onClick={() => setAsked((n) => n + 1)}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground hover:bg-accent"
        >
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          {tc("retry")}
        </button>
      </div>
    );
  }
  if (found.workflows.length === 0 && found.dashboards.length === 0) return null;

  return (
    <section role="alert" aria-labelledby="affected-title" className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 id="affected-title" className="font-medium">{t("title")}</h2>
          <p className="text-muted-foreground">{t("body")}</p>
        </div>
        <button
          type="button"
          onClick={() => setClosed(wanted)}
          aria-label={tc("close")}
          title={tc("close")}
          className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {found.workflows.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">{t("workflows")}</h3>
          <ul className="flex flex-col gap-2">
            {found.workflows.map((w) => (
              <li key={w.id}>
                <Link href={`/workflow/${w.id}`} className={linkCls}><bdi>{w.name}</bdi></Link>
                <ul className="list-disc ps-5">
                  {w.issues.map((issue, i) => <li key={i} className="break-words">{issue.message}</li>)}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      )}
      {found.dashboards.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">{t("dashboards")}</h3>
          <ul className="flex flex-col gap-1">
            {found.dashboards.map((d) => (
              <li key={d.id}><Link href={`/visualisation/${d.id}`} className={linkCls}><bdi>{d.name}</bdi></Link></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
