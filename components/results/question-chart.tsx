"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { ChartView } from "@/components/visualisation/chart/chart-view";

import type { FieldType } from "@/dto/form/form-field";
import { NOT_APPLICABLE, OTHER } from "@/dto/form/question-config";
import type { ChartKind, QuestionSummary } from "@/dto/results/results";
import type { Chart, QueryResult } from "@/dto/visualisation/dashboard";
import { formatNumber, percentOf } from "@/utils/results/format";

// One question's answers, drawn the way its type is read (T2.7.2): bars per
// option or point, NPS groups, a grid's counts, the latest texts. Every bar
// carries its count, so nothing depends on colour or hovering. `charts`: what
// was chosen for the question (T4.8.2), in order.
export default function QuestionChart({ number, question, charts }: { number: number; question: QuestionSummary; charts: ChartKind[] }) {
  const t = useTranslations("results");
  const tb = useTranslations("builder");
  const q = question;
  return (
    <section
      aria-label={q.question}
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-4"
    >
      <header className="flex flex-col gap-1">
        <h3 dir="auto" className="text-sm font-medium text-foreground">
          {number}. {q.question}
        </h3>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{tb(`fieldType.${q.type as FieldType}`)}</span>
          <span aria-hidden="true">·</span>
          <span>{t("answered", { count: q.answered })}</span>
          {q.tags.map((tag) => (
            <span key={tag} className="px-2 py-0.5 rounded-full border border-border bg-muted">
              {tag}
            </span>
          ))}
        </div>
      </header>
      {q.answered === 0 ? <p className="text-sm text-muted-foreground">{t("noAnswers")}</p> : charts.map((kind) => <Body key={kind} question={q} kind={kind} />)}
    </section>
  );
}

function Body({ question: q, kind }: { question: QuestionSummary; kind: ChartKind }) {
  const t = useTranslations("results");
  const tc = useTranslations("common");
  const ts = useTranslations("submissions");
  const label = (value: string) => {
    if (q.type === "boolean") return value === "true" ? tc("yes") : tc("no");
    if (q.type === "scale" && value === NOT_APPLICABLE) return ts("notApplicable");
    // every "Other" text counted together (T2.10.2)
    if (value === OTHER) return t("other");
    // a picker's codes, by name (T2.10.10)
    return q.labels?.[value] ?? value;
  };
  const choices = q.type === "single_choice" || q.type === "multi_choice";
  const rows = q.distribution?.map((d) => ({ key: d.value, label: label(d.value), count: d.count }));
  return (
    <>
      {kind === "nps" && q.nps && <NpsBar nps={q.nps} />}
      {kind === "average" && q.avg != null && (
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <Figure name={t("average")} value={q.avg} />
          {!q.distribution && q.min != null && <Figure name={t("lowest")} value={q.min} />}
          {!q.distribution && q.max != null && <Figure name={t("highest")} value={q.max} />}
        </dl>
      )}
      {kind === "bar" && rows && <Bars rows={rows} answered={q.answered} />}
      {kind === "pie" && rows && <Pie rows={rows} name={q.question} />}
      {kind === "table" && rows && <CountTable rows={rows} answered={q.answered} name={q.question} />}
      {kind === "table" && q.grid && <GridTable grid={q.grid} />}
      {kind === "table" && q.ranking && <RankingTable ranking={q.ranking} answered={q.answered} />}
      {kind === "answers" && q.samples && q.samples.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">{choices ? t("otherAnswers") : t("latestAnswers")}</p>
          <ul className="flex flex-col gap-2">
            {q.samples.map((text, i) => (
              <li key={i} dir="auto" className="text-sm text-foreground whitespace-pre-line break-words border-s-2 border-border ps-3">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

type Counted = { key: string; label: string; count: number }[];

// Drawn as a dashboard draws one
function Pie({ rows, name }: { rows: Counted; name: string }) {
  const t = useTranslations("results");
  const { chart, result } = useMemo(() => {
    const field = "answers.question";
    const chart: Chart = {
      schema: "chart/1.0", type: "pie", title: name,
      query: {
        schema: "query/1.0", source: { type: "form", form_id: 0 }, dimensions: [{ field }],
        measures: [{ name: "count", agg: "count", label: t("responses") }], sort: [], limit: 1000,
      },
    };
    const result: QueryResult = {
      columns: [
        { key: field, kind: "dimension", type: "choice", bucket: null, label: name, options: rows.map((r) => ({ value: r.key, label: r.label })) },
        { key: "count", kind: "measure", type: "number", bucket: null, label: t("responses"), options: null },
      ],
      rows: rows.filter((r) => r.count > 0).map((r) => ({ [field]: r.key, count: r.count })),
      labels: {}, truncated: false, scope: "organisation", timezone: "UTC", applied_filters: [],
    };
    return { chart, result };
  }, [rows, name, t]);
  return (
    <div className="h-72">
      <ChartView chart={chart} result={result} fields={null} name={name} />
    </div>
  );
}

function CountTable({ rows, answered, name }: { rows: Counted; answered: number; name: string }) {
  const t = useTranslations("results");
  return (
    <div className="overflow-x-auto">
      <table aria-label={name} className="min-w-full text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="text-start font-normal pb-1 pe-4">{t("charts.answer")}</th>
            <th scope="col" className="text-end font-normal pb-1 pe-4">{t("charts.count")}</th>
            <th scope="col" className="text-end font-normal pb-1">{t("charts.share")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-border hover:bg-accent">
              <td dir="auto" className="py-1.5 pe-4 text-foreground">{r.label}</td>
              <td className="py-1.5 pe-4 text-end tabular-nums text-foreground">{r.count}</td>
              <td className="py-1.5 text-end tabular-nums text-foreground" dir="ltr">{formatNumber(percentOf(r.count, answered))}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Figure({ name, value }: { name: string; value: number }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-xs text-muted-foreground">{name}</dt>
      <dd className="font-semibold text-foreground">
        <bdi>{formatNumber(value, 2)}</bdi>
      </dd>
    </div>
  );
}

// One hue, longest = most answers; the share is of everyone who answered, so
// multiple-choice shares can add up to more than 100%.
// A ranking's options, best placed first (T2.10.9).
function RankingTable({ ranking, answered }: { ranking: NonNullable<QuestionSummary["ranking"]>; answered: number }) {
  const t = useTranslations("results");
  const rows = [...ranking].sort((a, b) => (a.average ?? Infinity) - (b.average ?? Infinity));
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="text-start font-normal pb-1 pe-4">{t("rankOption")}</th>
            <th scope="col" className="text-end font-normal pb-1 pe-4">{t("rankAverage")}</th>
            <th scope="col" className="text-end font-normal pb-1">{t("rankFirst")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.option} className="border-t border-border">
              <td dir="auto" className="py-1.5 pe-4 text-foreground">{r.option}</td>
              <td className="py-1.5 pe-4 text-end tabular-nums text-foreground">{r.average == null ? "—" : r.average}</td>
              <td className="py-1.5 text-end tabular-nums text-foreground">
                {r.first} <span className="text-muted-foreground">/ {answered}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bars({ rows, answered }: { rows: { key: string; label: string; count: number }[]; answered: number }) {
  const top = Math.max(1, ...rows.map((r) => r.count));
  // points need little room; words get their own line on a phone
  const short = rows.every((r) => r.label.length <= 3);
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => {
        const share = percentOf(r.count, answered);
        return (
          <li
            key={r.key}
            title={`${r.label}: ${r.count} (${formatNumber(share)}%)`}
            className={[
              "grid items-center gap-x-3 gap-y-1 rounded px-1 py-0.5 text-sm hover:bg-accent",
              short ? "grid-cols-[2rem_1fr_5.5rem]" : "grid-cols-[1fr_5.5rem] sm:grid-cols-[minmax(2rem,30%)_1fr_5.5rem]",
            ].join(" ")}
          >
            <span dir="auto" className={["text-foreground text-start", short ? "" : "col-span-2 break-words sm:col-span-1"].join(" ")}>{r.label}</span>
            <span className="h-3 rounded-sm bg-muted overflow-hidden" aria-hidden="true">
              <span className="block h-full rounded-e bg-primary" style={{ width: `${(100 * r.count) / top}%` }} />
            </span>
            <span className="text-xs text-muted-foreground text-end whitespace-nowrap" dir="ltr">
              <span className="text-foreground font-medium">{r.count}</span> · {formatNumber(share)}%
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// Detractors to promoters in one bar, with a legend that names and counts each
function NpsBar({ nps }: { nps: NonNullable<QuestionSummary["nps"]> }) {
  const t = useTranslations("results");
  const total = nps.promoters + nps.passives + nps.detractors;
  const groups = [
    { key: "detractors", count: nps.detractors, tone: "text-destructive bg-current" },
    { key: "passives", count: nps.passives, tone: "text-muted-foreground bg-current opacity-40" },
    { key: "promoters", count: nps.promoters, tone: "bg-primary" },
  ] as const;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">
        <span className="text-xs text-muted-foreground">NPS </span>
        <bdi className="text-xl font-semibold text-foreground">{nps.score == null ? "—" : formatNumber(nps.score)}</bdi>
      </p>
      <div className="flex gap-0.5 h-4" aria-hidden="true">
        {groups
          .filter((g) => g.count > 0)
          .map((g) => (
            <span
              key={g.key}
              title={`${t(g.key)}: ${g.count}`}
              className={`h-full rounded-sm hover:opacity-80 ${g.tone}`}
              style={{ width: `${(100 * g.count) / Math.max(1, total)}%` }}
            />
          ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        {groups.map((g) => (
          <li key={g.key} className="inline-flex items-center gap-1.5">
            <span className={`h-2.5 w-2.5 rounded-sm ${g.tone}`} aria-hidden="true" />
            {t(g.key)}
            <span className="text-foreground font-medium" dir="ltr">
              {g.count} · {formatNumber(percentOf(g.count, total))}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Counts per row and column, shaded by each cell's share of its row
function GridTable({ grid }: { grid: NonNullable<QuestionSummary["grid"]> }) {
  const columns = Object.keys(grid[0]?.counts ?? {});
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="p-2" />
            {columns.map((c) => (
              <th key={c} scope="col" className="p-2 font-medium text-center">
                <bdi>{c}</bdi>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row) => {
            const total = columns.reduce((n, c) => n + row.counts[c], 0);
            return (
              <tr key={row.row} className="border-t border-border hover:bg-accent">
                <th scope="row" className="p-2 text-start font-normal text-foreground">
                  <bdi>{row.row}</bdi>
                </th>
                {columns.map((c) => {
                  const share = percentOf(row.counts[c], total);
                  return (
                    <td
                      key={c}
                      title={`${row.row} · ${c}: ${row.counts[c]} (${formatNumber(share)}%)`}
                      className="p-2 text-center text-foreground"
                      style={{ backgroundColor: `hsl(var(--primary) / ${(0.4 * share) / 100})` }}
                    >
                      {row.counts[c]}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
