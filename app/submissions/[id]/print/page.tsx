"use client";

// A filled response to print (T2.10.22): the questions the respondent's path
// showed, in order, with their answers; questions it skipped are left out.
// The API decides who may read it (GET /submissions/{id}/detail), so a
// response of another organisation never reaches this page.

import { use, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

import AnswerView from "@/components/form/answer/answer-view";
import { MediaScope } from "@/components/form/media/media-context";
import { Item, PrintToolbar, QuestionTitle, Sheet, SheetBody } from "@/components/print/print-parts";
import { LoadingLabel } from "@/components/loading/loading-label";
import { isFileAnswer } from "@/dto/file/file";
import { isDisplayType } from "@/dto/form/form-field";
import type { SubmissionDetail } from "@/dto/submission/submission";
import { formatLocale } from "@/i18n/dynamic";
import { SubmissionService } from "@/services/submission/submission";
import { showErrorToast } from "@/utils/toaster/toaster";

const submissionService = new SubmissionService();

function when(value: string, locale: string): string {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? value : at.toLocaleString(formatLocale(locale));
}

export default function PrintResponsePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations("print");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    submissionService
      .getDetail(Number(id))
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((e) => {
        if (cancelled) return;
        setFailed(true);
        showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  if (!detail) {
    return (
      <Sheet>
        {failed ? <p className="text-sm text-muted-foreground">{t("loadFailed")}</p> : <LoadingLabel label={tc("loading")} />}
      </Sheet>
    );
  }

  const revealed = detail.fields.some((f) => f.question != null);
  const shown = [...detail.fields].sort((a, b) => a.order - b.order).filter((f) => !f.skipped);
  const contact = detail.contact;
  const name = contact ? `${contact.first_name} ${contact.last_name}`.trim() : detail.submitter_name;
  let number = 0;

  return (
    <MediaScope links={detail.media}>
      <Sheet>
        <PrintToolbar back={`/submissions/${detail.id}`} />
        <SheetBody>
          <header className="flex flex-col gap-1 border-b border-border pb-4">
            <h1 dir="auto" className="text-xl font-semibold text-foreground">{detail.form_name}</h1>
            <p className="text-sm text-foreground">{t("response", { id: detail.id })}</p>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
              {name && <span>{t("respondent", { name })}</span>}
              {detail.submitted_at && <span>{t("submitted", { date: when(detail.submitted_at, locale) })}</span>}
              {revealed && detail.scores?.scored && detail.score != null && (
                <span>{t("score", { score: Math.round(detail.score * 10) / 10 })}</span>
              )}
            </div>
          </header>
          {!revealed ? (
            <p className="text-sm text-muted-foreground">{t("notRevealed")}</p>
          ) : (
            shown.map((field) => {
              if (isDisplayType(field.type)) {
                if (field.type === "heading" && field.question)
                  return <h2 key={field.id} dir="auto" className="text-base font-semibold text-foreground">{field.question}</h2>;
                return null;
              }
              number += 1;
              const answer = detail.answers?.[String(field.id)];
              const files = field.type === "file" ? (Array.isArray(answer) ? answer : [answer]).filter(isFileAnswer) : [];
              return (
                <Item key={field.id} testId={`print-answer-${field.id}`}>
                  <QuestionTitle number={number} text={field.question ?? ""} />
                  <div className="text-sm text-foreground ps-4">
                    {field.type === "file" ? (
                      files.length ? <bdi>{t("files", { names: files.map((f) => f.name).join(", ") })}</bdi> : "—"
                    ) : (
                      <AnswerView
                        type={field.type}
                        config={field.config}
                        options={field.options}
                        answer={answer}
                        label={detail.lookup_labels?.[String(field.id)]}
                      />
                    )}
                  </div>
                </Item>
              );
            })
          )}
        </SheetBody>
      </Sheet>
    </MediaScope>
  );
}
