import type { FieldType, FormField } from "@/dto/form/form-field";
import type { QuestionConfig } from "@/dto/form/question-config";

// Question tags (T2.7.3). The rules are the API's (cx-api modules/forms/dto.py:
// clean_tags and measures_metric), so the builder only offers what saves.

export const METRIC_TAGS = ["nps", "csat", "ces"] as const;
export type MetricTag = (typeof METRIC_TAGS)[number];

export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 32;

const METRIC_TYPES: Record<MetricTag, ReadonlySet<string>> = {
  nps: new Set(["nps", "scale"]),
  csat: new Set(["scale", "rating", "boolean"]),
  ces: new Set(["scale", "rating"]),
};

export function isMetricTag(tag: string): tag is MetricTag {
  return (METRIC_TAGS as readonly string[]).includes(tag);
}

/** A question of this type (and range) can be in the metric. */
export function fitsMetric(tag: MetricTag, type: FieldType | string, config?: QuestionConfig | null): boolean {
  if (!METRIC_TYPES[tag].has(type)) return false;
  // NPS needs the 0-10 scale its groups are defined on
  if (tag === "nps" && type === "scale") return (config?.min ?? 1) === 0 && (config?.max ?? 5) === 10;
  return true;
}

/** A typed tag as it is stored, or null when it isn't one. */
export function cleanTag(text: string): string | null {
  const tag = text.trim().split(/\s+/).join(" ").toLowerCase();
  if (!tag || tag.length > MAX_TAG_LENGTH) return null;
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_ -]*$/u.test(tag) ? tag : null;
}

/** The question's tags without metrics it can't be in (its type or range changed). */
export function fittingTags(field: Pick<FormField, "type" | "config" | "tags">): string[] | null {
  const kept = (field.tags ?? []).filter((tag) => !isMetricTag(tag) || fitsMetric(tag, field.type, field.config));
  return kept.length > 0 ? kept : null;
}
