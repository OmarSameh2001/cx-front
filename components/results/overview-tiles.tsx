"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import type { ResultsOverview } from "@/dto/results/results";
import { durationParts, formatNumber } from "@/utils/results/format";

// The headline numbers (T2.7.1), and NPS, CSAT and CES when questions are
// tagged with them (T2.7.3).
export default function OverviewTiles({ overview }: { overview: ResultsOverview }) {
  const t = useTranslations("results");
  const { nps, csat, ces } = overview.metrics;
  // the score as points or as a percent (T2.11.4); points only when there are some
  const [view, setView] = useState<"percent" | "points">("percent");
  const hasPoints = overview.average_points != null && overview.average_max_points != null;
  const asPoints = hasPoints && view === "points";

  const duration = (seconds: number) => {
    const { key, values } = durationParts(seconds);
    return t(`duration.${key}`, values);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile
          label={t("responses")}
          value={String(overview.responses)}
          note={overview.by_status.late > 0 ? t("lateNote", { count: overview.by_status.late }) : null}
        />
        <Tile
          label={t("completionRate")}
          value={overview.completion_rate == null ? "—" : `${formatNumber(overview.completion_rate)}%`}
          note={t("completionNote", { finished: overview.responses, started: overview.started })}
          hint={t("completionHint")}
        />
        <Tile
          label={t("averageScore")}
          value={
            asPoints
              ? formatNumber(overview.average_points ?? 0)
              : overview.average_score == null
                ? "—"
                : formatNumber(overview.average_score)
          }
          unit={
            asPoints
              ? t("pointsOutOf", { max: formatNumber(overview.average_max_points ?? 0) })
              : overview.average_score == null
                ? undefined
                : "/ 100"
          }
          note={t("scoredNote", { count: overview.scored_responses })}
          extra={
            hasPoints ? (
              <div role="group" aria-label={t("scoreView")} className="flex gap-1 pt-1">
                {(["percent", "points"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => setView(v)}
                    className={`px-2 py-0.5 rounded-md border text-xs transition-colors ${
                      view === v
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-foreground border-border hover:bg-accent"
                    }`}
                  >
                    {v === "percent" ? t("scoreAsPercent") : t("scoreAsPoints")}
                  </button>
                ))}
              </div>
            ) : null
          }
        />
        <Tile
          label={t("averageTime")}
          value={overview.average_seconds == null ? "—" : duration(overview.average_seconds)}
          note={overview.median_seconds == null ? t("untimed") : t("medianNote", { time: duration(overview.median_seconds) })}
        />
      </div>
      {(nps || csat || ces) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {nps && (
            <Tile
              label="NPS"
              value={nps.score == null ? "—" : formatNumber(nps.score)}
              note={t("npsNote", { promoters: nps.promoters, passives: nps.passives, detractors: nps.detractors })}
              hint={t("npsHint", { questions: nps.questions })}
            />
          )}
          {csat && (
            <Tile
              label="CSAT"
              value={csat.score == null ? "—" : `${formatNumber(csat.score)}%`}
              note={t("csatNote", { satisfied: csat.satisfied, answers: csat.answers })}
              hint={t("csatHint", { questions: csat.questions })}
            />
          )}
          {ces && (
            <Tile
              label="CES"
              value={ces.score == null ? "—" : formatNumber(ces.score)}
              unit={ces.score == null ? undefined : "/ 7"}
              note={t("cesNote", { percent: formatNumber(ces.easy_percent ?? 0), answers: ces.answers })}
              hint={t("cesHint", { questions: ces.questions })}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  unit,
  note,
  hint,
  extra,
}: {
  label: string;
  value: string;
  unit?: string;
  note?: string | null;
  hint?: string;
  extra?: React.ReactNode;
}) {
  return (
    <section aria-label={label} title={hint} className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-4 flex flex-col gap-1">
      <h2 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</h2>
      <p className="text-2xl font-semibold text-foreground">
        <bdi>{value}</bdi>
        {unit && <span className="text-sm font-normal text-muted-foreground"> {unit}</span>}
      </p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {extra}
    </section>
  );
}
