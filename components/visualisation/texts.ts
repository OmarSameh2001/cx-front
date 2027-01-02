"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";

import type { CalculatedMeasure, Chart, Measure, SourceField } from "@/dto/visualisation/dashboard";
import { formatLocale } from "@/i18n/dynamic";
import type { Writing } from "@/utils/visualisation/format";
import { SHARED_FIELDS, isShared } from "@/utils/visualisation/source";

type Shared = (typeof SHARED_FIELDS)[number];

/** How values are written in the page's language. */
export function useWriting(): Writing {
  const t = useTranslations("visualisation.values");
  const locale = useLocale();
  return useMemo(
    () => ({
      locale: formatLocale(locale),
      words: {
        noAnswer: t("noAnswer"),
        none: t("none"),
        other: t("other"),
        yes: t("yes"),
        no: t("no"),
        submitted: t("submitted"),
        late: t("late"),
        unknown: t("unknown"),
        week: (day) => t("week", { day }),
        // texts, so the year isn't written with a separator
        quarter: (quarter, year) => t("quarter", { quarter: String(quarter), year: String(year) }),
      },
    }),
    [t, locale],
  );
}

/** The names of fields, measures and charts without a title of their own. */
export function useNames() {
  const t = useTranslations("visualisation");
  return useMemo(() => {
    // `complete` false: some fields aren't known yet, so one that isn't there may still come
    const fieldName = (name: string, fields?: SourceField[] | null, complete = true): string => {
      if (isShared(name)) return t(`fields.${name as Shared}`);
      return fields?.find((f) => f.field === name)?.label || t(fields && complete ? "fields.unknown" : "fields.question");
    };
    const measureName = (measure: Measure, fields?: SourceField[] | null, calculated?: CalculatedMeasure[]): string => {
      if (measure.label) return measure.label;
      if (measure.agg === "calculated") return calculated?.find((c) => c.id === measure.measure_id)?.name ?? t("measures.calculated");
      // a workflow's, a table's or a dataset's rows aren't responses
      const ofForm = !fields?.length || fields.some((f) => f.field === "submitted_at");
      if (!measure.field) return t(ofForm ? "measures.responses" : "measures.rows");
      // without the field's name, when it isn't known
      const field = !isShared(measure.field) ? fields?.find((f) => f.field === measure.field)?.label : fieldName(measure.field);
      return field ? t(`measures.${measure.agg}Of`, { field }) : t(`measures.${measure.agg}`);
    };
    const chartName = (chart: Chart, fields?: SourceField[] | null, calculated?: CalculatedMeasure[]): string => {
      if (chart.title.trim()) return chart.title;
      const measure = chart.query.measures[0] ? measureName(chart.query.measures[0], fields, calculated) : t("measures.responses");
      const by = chart.query.dimensions.map((d) => d.label || fieldName(d.field, fields));
      if (by.length === 0) return measure;
      return by.length === 1 ? t("chart.by", { measure, first: by[0] }) : t("chart.byTwo", { measure, first: by[0], second: by[1] });
    };
    return { fieldName, measureName, chartName };
  }, [t]);
}
