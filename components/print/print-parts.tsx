"use client";

// Pieces of the print pages (T2.10.22): a blank form to fill in on paper and
// a filled response. The browser prints them; "Save as PDF" in its print
// window gives the PDF, Arabic included, with nothing made on the server.

import Link from "next/link";
import { ArrowLeft, Printer } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import type { FormFieldRead } from "@/dto/form/form";
import { isGridType } from "@/dto/form/form-field";
import { pointRange, type QuestionConfig } from "@/dto/form/question-config";

/** On screen only: back, and the button that opens the print window. */
export function PrintToolbar({ back }: { back: string }) {
  const t = useTranslations("print");
  return (
    <div className="print:hidden flex flex-wrap items-center gap-3 justify-between rounded-lg border border-border bg-card p-3">
      <Link href={back} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
        {t("back")}
      </Link>
      <span className="flex-1 text-xs text-muted-foreground">{t("printHint")}</span>
      <button
        type="button"
        onClick={() => window.print()}
        className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:opacity-90"
      >
        <Printer className="h-4 w-4" />
        {t("print")}
      </button>
    </div>
  );
}

/** The sheet itself: white paper, the same width on screen as printed. */
export function Sheet({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 min-w-0 min-h-screen bg-muted/40 print:bg-background">
      <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4 print:p-0 print:max-w-none">{children}</div>
    </div>
  );
}

export function SheetBody({ children }: { children: ReactNode }) {
  return (
    <article className="rounded-lg border border-border bg-background text-foreground p-6 flex flex-col gap-5 print:border-0 print:p-0">
      {children}
    </article>
  );
}

/** One question or block; a page break never cuts through it. */
export function Item({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="flex flex-col gap-2 break-inside-avoid">
      {children}
    </section>
  );
}

export function QuestionTitle({ number, text, required }: { number: number; text: string; required?: boolean }) {
  const t = useTranslations("print");
  return (
    <p className="text-sm font-medium text-foreground">
      <span>{number}. </span>
      <bdi>{text}</bdi>
      {required && (
        <span className="text-destructive" aria-label={t("required")} title={t("required")}>
          {" "}*
        </span>
      )}
    </p>
  );
}

// a mark to fill in by hand: a circle for one answer, a box for several
function Mark({ round }: { round: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 h-3.5 w-3.5 border border-foreground ${round ? "rounded-full" : "rounded-sm"}`}
    />
  );
}

function Line({ grow = true }: { grow?: boolean }) {
  return <span aria-hidden className={`inline-block border-b border-foreground h-5 ${grow ? "flex-1 min-w-24" : "w-40"}`} />;
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function Options({ options, round, other }: { options: string[]; round: boolean; other?: boolean }) {
  const t = useTranslations("print");
  return (
    <ul className="flex flex-col gap-1.5">
      {options.map((o, i) => (
        <li key={`${i}-${o}`} className="flex items-center gap-2 text-sm text-foreground">
          <Mark round={round} />
          <bdi>{o}</bdi>
        </li>
      ))}
      {other && (
        <li className="flex items-center gap-2 text-sm text-foreground">
          <Mark round={round} />
          <span>{t("other")}</span>
          <Line />
        </li>
      )}
    </ul>
  );
}

function Points({ type, config, options }: { type: string; config?: QuestionConfig | null; options?: string[] | null }) {
  const t = useTranslations("print");
  const [low, high] = pointRange(type, config);
  // a scale keeps its end labels in its options; NPS and rating in their config
  const lowLabel = type === "scale" ? options?.[0] : config?.low_label;
  const highLabel = type === "scale" ? options?.[1] : config?.high_label;
  const points = Array.from({ length: Math.max(0, high - low + 1) }, (_, i) => low + i);
  return (
    <div className="flex flex-col gap-1">
      <div dir="ltr" className="flex flex-wrap gap-1.5">
        {points.map((p) => (
          <span key={p} className="inline-flex items-center justify-center h-7 w-7 border border-foreground rounded-sm text-xs">
            {p}
          </span>
        ))}
      </div>
      {(lowLabel || highLabel) && (
        <div dir="ltr" className="flex justify-between gap-4 text-xs text-muted-foreground max-w-md">
          <bdi>{lowLabel ?? ""}</bdi>
          <bdi>{highLabel ?? ""}</bdi>
        </div>
      )}
      {config?.allow_na && <Hint>{t("notApplicable")}: ☐</Hint>}
    </div>
  );
}

function Grid({ field }: { field: FormFieldRead }) {
  const rows = field.config?.rows ?? [];
  const columns = field.config?.columns ?? [];
  const round = field.type !== "checkbox_grid";
  return (
    <table className="text-sm border-collapse">
      <thead>
        <tr>
          <th />
          {columns.map((c, i) => (
            <th key={`${i}-${c}`} className="px-2 py-1 text-xs font-normal text-muted-foreground align-bottom">
              <bdi>{c}</bdi>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={`${i}-${r}`} className="border-t border-border">
            <td className="pe-3 py-1.5">
              <bdi>{r}</bdi>
            </td>
            {columns.map((c, j) => (
              <td key={`${j}-${c}`} className="px-2 py-1.5 text-center">
                <Mark round={round} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Where a respondent writes or marks their answer to `field` on paper. */
export function BlankAnswer({ field }: { field: FormFieldRead }) {
  const t = useTranslations("print");
  const tc = useTranslations("common");
  const options = (field.options ?? []).filter((o) => o.trim());
  const config = field.config;
  switch (field.type) {
    case "single_choice":
    case "dropdown":
    case "image_choice":
      return (
        <>
          <Hint>{t("chooseOne")}</Hint>
          <Options options={options} round other={!!config?.allow_other} />
        </>
      );
    case "multi_choice":
      return (
        <>
          <Hint>{t("chooseAny")}</Hint>
          <Options options={options} round={false} other={!!config?.allow_other} />
        </>
      );
    case "boolean":
      return <Options options={[tc("yes"), tc("no")]} round />;
    case "ranking":
      return (
        <>
          <Hint>{t("rankThem")}</Hint>
          <ul className="flex flex-col gap-1.5">
            {options.map((o, i) => (
              <li key={`${i}-${o}`} className="flex items-center gap-2 text-sm">
                <span aria-hidden className="inline-block h-6 w-8 border border-foreground rounded-sm" />
                <bdi>{o}</bdi>
              </li>
            ))}
          </ul>
        </>
      );
    case "scale":
    case "nps":
    case "rating":
      return <Points type={field.type} config={config} options={field.options} />;
    case "long_text":
      return (
        <div className="flex flex-col gap-3 pt-1">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} aria-hidden className="block border-b border-foreground h-5" />
          ))}
        </div>
      );
    case "file":
      return <Hint>{t("attach")}</Hint>;
    default:
      if (isGridType(field.type)) return <Grid field={field} />;
      // a line to write on, with the unit or currency it is in
      return (
        <div className="flex items-end gap-2 text-sm">
          <Line />
          {(config?.unit || config?.currency) && <span className="text-muted-foreground">{config?.unit ?? config?.currency}</span>}
        </div>
      );
  }
}
