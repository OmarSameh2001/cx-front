"use client";

// A blank form to print and fill in by hand (T2.10.22). The questions as the
// editor holds them, in order, by section; an exam's answer key is never
// printed. A question shown by a rule says so, since paper can't hide it.

import { use, useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { BlankAnswer, Item, PrintToolbar, QuestionTitle, Sheet, SheetBody } from "@/components/print/print-parts";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { FormFieldRead, FormRead } from "@/dto/form/form";
import { isDisplayType } from "@/dto/form/form-field";
import { FormService } from "@/services/form/form";
import { showErrorToast } from "@/utils/toaster/toaster";

const formService = new FormService();

export default function PrintFormPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations("print");
  const tc = useTranslations("common");
  const [form, setForm] = useState<FormRead | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    formService
      .getById(Number(id))
      .then((f) => {
        if (!cancelled) setForm(f);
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

  if (!form) {
    return (
      <Sheet>
        {failed ? <p className="text-sm text-muted-foreground">{t("loadFailed")}</p> : <LoadingLabel label={tc("loading")} />}
      </Sheet>
    );
  }

  const fields = [...form.fields].sort((a, b) => a.order - b.order);
  const sections = [...(form.sections ?? [])].sort((a, b) => a.order - b.order);
  // with sections, each one's fields under its title; a question outside them comes first
  type Group = { title?: string; description?: string | null; fields: FormFieldRead[] };
  const groups: Group[] = sections.length
    ? ([
        { fields: fields.filter((f) => !sections.some((s) => s.id === f.section_id)) },
        ...sections.map((s) => ({ title: s.title, description: s.description, fields: fields.filter((f) => f.section_id === s.id) })),
      ] as Group[]).filter((g) => g.fields.length > 0 || g.title)
    : [{ fields }];
  let number = 0;

  return (
    <Sheet>
      <PrintToolbar back={`/form/${form.id}`} />
      <SheetBody>
        <header className="flex flex-col gap-2 border-b border-border pb-4">
          <h1 dir="auto" className="text-xl font-semibold text-foreground">{form.name}</h1>
          {form.description && <p dir="auto" className="text-sm text-muted-foreground whitespace-pre-wrap">{form.description}</p>}
          <div className="flex flex-wrap gap-6 pt-2 text-sm text-foreground">
            {[t("name"), t("date")].map((label) => (
              <span key={label} className="flex items-end gap-2 flex-1 min-w-48">
                <span>{label}:</span>
                <span aria-hidden className="flex-1 border-b border-foreground h-5" />
              </span>
            ))}
          </div>
        </header>
        {groups.map((group, g) => (
          <div key={g} className="flex flex-col gap-5">
            {group.title && (
              <div className="break-after-avoid">
                <h2 dir="auto" className="text-base font-semibold text-foreground">{group.title}</h2>
                {group.description && <p dir="auto" className="text-sm text-muted-foreground">{group.description}</p>}
              </div>
            )}
            {group.fields.map((field) => {
              if (isDisplayType(field.type)) {
                if (field.type === "heading" && field.question)
                  return <h3 key={field.id} dir="auto" className="text-sm font-semibold text-foreground">{field.question}</h3>;
                if (field.type === "paragraph" && (field.question || field.help_text))
                  return (
                    <p key={field.id} dir="auto" className="text-sm text-muted-foreground whitespace-pre-wrap">
                      {field.question || field.help_text}
                    </p>
                  );
                return null;
              }
              number += 1;
              return (
                <Item key={field.id} testId={`print-question-${field.id}`}>
                  <QuestionTitle number={number} text={field.question} required={field.is_required} />
                  {field.help_text && <p dir="auto" className="text-xs text-muted-foreground">{field.help_text}</p>}
                  {field.visible_if && <p className="text-xs italic text-muted-foreground">{t("onlyIf")}</p>}
                  <BlankAnswer field={field} />
                </Item>
              );
            })}
          </div>
        ))}
      </SheetBody>
    </Sheet>
  );
}
