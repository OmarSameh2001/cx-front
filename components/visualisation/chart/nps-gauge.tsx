"use client";

import { useTranslations } from "next-intl";

import { numberText } from "@/utils/visualisation/format";
import type { Nps } from "@/utils/visualisation/plot";
import { useWriting } from "../texts";

// half a ring of radius 80 around (100, 92)
const at = (score: number) => {
  const angle = Math.PI * (1 - (score + 100) / 200);
  return `${(100 + 80 * Math.cos(angle)).toFixed(2)} ${(92 - 80 * Math.sin(angle)).toFixed(2)}`;
};

/** The score from -100 to 100, and the three groups it is made of (T4.7.2). */
export function NpsGauge({ nps, name }: { nps: Nps; name: string }) {
  const t = useTranslations("visualisation.nps");
  const { locale } = useWriting();
  const share = (n: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(n / nps.answers);
  const groups = [
    { key: "promoters", count: nps.promoters, colour: "bg-success" },
    { key: "passives", count: nps.passives, colour: "bg-muted-foreground" },
    { key: "detractors", count: nps.detractors, colour: "bg-destructive" },
  ] as const;
  const score = new Intl.NumberFormat(locale, { signDisplay: "exceptZero" }).format(nps.score);
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 overflow-y-auto">
      {/* the scale runs the way the page reads */}
      <svg viewBox="0 0 200 104" role="img" aria-label={t("label", { name, score })} className="min-h-0 w-full max-w-64 shrink">
        <g className="rtl:origin-center rtl:-scale-x-100" fill="none" strokeWidth="14" strokeLinecap="round">
          <path d={`M ${at(-100)} A 80 80 0 0 1 ${at(100)}`} className="stroke-muted" />
          {nps.score > -100 && <path d={`M ${at(-100)} A 80 80 0 0 1 ${at(nps.score)}`} stroke="hsl(var(--chart-1))" />}
          <path d="M 100 20 L 100 6" strokeWidth="2" className="stroke-border" />
        </g>
        <text x="100" y="86" textAnchor="middle" direction="ltr" className="fill-foreground text-4xl font-semibold">{score}</text>
      </svg>
      <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {groups.map((g) => (
          <li key={g.key} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-sm ${g.colour}`} />
            {t(g.key)} <span className="font-medium text-foreground tabular-nums">{share(g.count)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{t("answers", { count: nps.answers, shown: numberText(nps.answers, locale) })}</p>
    </div>
  );
}
