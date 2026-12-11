"use client";

// Builder settings for the Google Forms options (E2.10): response validation,
// "Other", shuffling and how many to pick, grid options, how many files, date
// and time forms, rating icons, and the answer keys of grids and short answers.

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { gridKeyText, parseGridKey, parseRankingKey, rankedCount, type FormField, type GridKey } from "@/dto/form/form-field";
import RankingList from "@/components/form/answer/ranking-list";
import { useLogicScope } from "@/components/form/logic/logic-context";
import type { LookupListSummary } from "@/dto/lookup/lookup-list";
import { LookupListService } from "@/services/lookup/lookup-lists";
import {
  COUNTRIES_WITH_CITIES,
  LOOKUP_SOURCES,
  MAX_FILES_CHOICES,
  MAX_PATTERN_LENGTH,
  MAX_VALIDATION_MESSAGE,
  RATING_ICONS,
  VALIDATION_RULES,
  type AnswerValidation,
  type ValidationKind,
} from "@/dto/form/question-config";
import { ratingIcon } from "@/components/form/rating-icon";
import { CheckSetting, NumberSetting, SelectSetting, SettingsGrid, TextSetting } from "./settings";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
}

type Config = NonNullable<FormField["config"]>;

function useConfig(field: FormField, onChange: Props["onChange"]) {
  return (patch: Partial<Config>) => onChange({ config: { ...(field.config ?? {}), ...patch } });
}

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

// ── choices (T2.10.2–T2.10.4) ─────────────────────────────────────────────────

/** "Other", shuffling, and for several answers how many to pick. */
export function ChoiceSettings({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  const canOther = field.type === "single_choice" || field.type === "multi_choice";
  const several = field.type === "multi_choice" || (field.type === "image_choice" && !!c.multiple);
  const most = (field.options?.length ?? 0) + (c.allow_other ? 1 : 0);
  // the option renamed or removed since: no longer set (the API would refuse it)
  const stale = !!c.exclusive_option && !(field.options ?? []).includes(c.exclusive_option);
  const exclusive = stale ? "" : c.exclusive_option ?? "";
  useEffect(() => {
    if (stale) set({ exclusive_option: null });
  }, [stale]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {canOther && <CheckSetting label={t("allowOther")} checked={!!c.allow_other} onChange={(v) => set({ allow_other: v })} />}
        <CheckSetting label={t("shuffleOptions")} checked={!!c.shuffle_options} onChange={(v) => set({ shuffle_options: v })} />
      </div>
      {field.type === "multi_choice" && (
        <SelectSetting
          label={t("noneOfTheAbove")}
          value={exclusive}
          options={[
            { value: "", label: t("noneOfTheAboveOff") },
            ...(field.options ?? []).filter((o) => o.trim()).map((o) => ({ value: o, label: o })),
          ]}
          onChange={(v) => set({ exclusive_option: v || null })}
        />
      )}
      {several && (
        <SettingsGrid>
          <NumberSetting
            label={t("minSelected")}
            value={c.min_selected}
            min={1}
            max={most}
            step={1}
            placeholder={t("noLimit")}
            onChange={(v) => set({ min_selected: v == null || v < 1 ? null : Math.round(v) })}
          />
          <NumberSetting
            label={t("maxSelected")}
            value={c.max_selected}
            min={1}
            max={most}
            step={1}
            placeholder={t("noLimit")}
            onChange={(v) => set({ max_selected: v == null || v < 1 ? null : Math.round(v) })}
          />
        </SettingsGrid>
      )}
    </div>
  );
}

// ── pickers (T2.10.10) ────────────────────────────────────────────────────────

const lookupListService = new LookupListService();

/**
 * What a picker offers: countries, cities (of one country, or of the
 * country an earlier question picks), the organisation's branches, or one
 * of its own answer lists (kept under Organisation).
 */
export function LookupSettings({ field, onChange }: Props) {
  const t = useTranslations("builder.lookup");
  const locale = useLocale();
  const { fields } = useLogicScope();
  const c = field.config ?? {};
  const source = c.source ?? "country";
  const [lists, setLists] = useState<LookupListSummary[] | null>(null);
  const [listsDenied, setListsDenied] = useState(false);

  useEffect(() => {
    if (source !== "list") return;
    let cancelled = false;
    lookupListService
      .list()
      .then((found) => !cancelled && setLists(found))
      .catch(() => !cancelled && setListsDenied(true));
    return () => {
      cancelled = true;
    };
  }, [source]);

  // only what fits the source is kept, so the API takes it
  const setSource = (next: (typeof LOOKUP_SOURCES)[number]) =>
    onChange({ config: { image: c.image ?? null, source: next } });
  const countryNames = new Intl.DisplayNames([locale], { type: "region" });
  const countryPickers = fields.filter(
    (f) => f.id !== field.id && f.type === "lookup" && (f.config?.source ?? "country") === "country"
  );
  const cityOf = c.country_key ? `key:${c.country_key}` : c.country ? `country:${c.country}` : "";

  return (
    <div className="flex flex-col gap-3">
      <SettingsGrid>
        <SelectSetting
          label={t("source")}
          value={source}
          options={LOOKUP_SOURCES.map((s) => ({ value: s, label: t(`sources.${s}`) }))}
          onChange={setSource}
        />
        {source === "city" && (
          <SelectSetting
            label={t("citiesOf")}
            value={cityOf}
            options={[
              { value: "", label: t("anyCountry") },
              ...COUNTRIES_WITH_CITIES.map((code) => ({ value: `country:${code}`, label: countryNames.of(code) ?? code })),
              ...countryPickers.map((f) => ({ value: `key:${f.key}`, label: t("countryPickedIn", { question: f.question || "…" }) })),
            ]}
            onChange={(v) =>
              onChange({
                config: {
                  image: c.image ?? null,
                  source: "city",
                  country: v.startsWith("country:") ? v.slice(8) : null,
                  country_key: v.startsWith("key:") ? v.slice(4) : null,
                },
              })
            }
          />
        )}
        {source === "list" && lists && (
          <SelectSetting<number>
            label={t("list")}
            value={c.list_id ?? 0}
            options={[{ value: 0, label: t("pickList") }, ...lists.map((l) => ({ value: l.id, label: `${l.name} (${l.item_count})` }))]}
            onChange={(v) => onChange({ config: { image: c.image ?? null, source: "list", list_id: v || null } })}
          />
        )}
      </SettingsGrid>
      {source === "list" && listsDenied && <p className="text-xs text-muted-foreground">{t("listsDenied")}</p>}
      {source === "list" && lists && lists.length === 0 && <p className="text-xs text-muted-foreground">{t("noLists")}</p>}
      {source === "branch" && (
        <CheckSetting
          label={t("setsSubject")}
          checked={!!c.sets_subject}
          onChange={(v) => onChange({ config: { image: c.image ?? null, source: "branch", sets_subject: v } })}
        />
      )}
    </div>
  );
}

// ── ranking (T2.10.9) ─────────────────────────────────────────────────────────

/** How many options to put in order, and whether their order is shuffled. */
export function RankingSettings({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  const all = field.options?.length ?? 0;
  return (
    <div className="flex flex-col gap-3">
      <SettingsGrid>
        <SelectSetting
          label={t("rankHowMany")}
          value={c.top_n && c.top_n < all ? c.top_n : 0}
          options={[
            { value: 0, label: t("rankAll") },
            ...Array.from({ length: Math.max(0, all - 2) }, (_, i) => i + 2).map((n) => ({ value: n, label: t("rankTop", { count: n }) })),
          ]}
          onChange={(v) => set({ top_n: v || null })}
        />
      </SettingsGrid>
      <CheckSetting label={t("shuffleOptions")} checked={!!c.shuffle_options} onChange={(v) => set({ shuffle_options: v })} />
    </div>
  );
}

/** A ranking's right order. */
export function RankingKeyInput({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const options = (field.options ?? []).filter((o) => o.trim());
  const count = rankedCount(options, field.config);
  const key = parseRankingKey(field.right_answer).filter((k) => options.includes(k));
  return (
    <div className="flex flex-col gap-1 sm:col-span-2">
      <span className="text-xs text-muted-foreground">{t("rankingKey")}</span>
      <RankingList
        options={options}
        ranked={key}
        count={count}
        label={t("rankingKey")}
        onChange={(next) => onChange({ right_answer: next.length === count ? JSON.stringify(next) : undefined })}
      />
      <span className="text-xs text-muted-foreground">{t("rankingKeyHint")}</span>
    </div>
  );
}

// ── grids (T2.10.4, T2.10.5) ──────────────────────────────────────────────────

export function GridSettings({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  const keyed = field.type === "choice_grid" || field.type === "checkbox_grid";
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      <CheckSetting label={t("shuffleRows")} checked={!!c.shuffle_rows} onChange={(v) => set({ shuffle_rows: v })} />
      {keyed && (
        <CheckSetting label={t("onePerColumn")} checked={!!c.one_per_column} onChange={(v) => set({ one_per_column: v })} />
      )}
    </div>
  );
}

// ── files, dates, times, ratings (T2.10.6–T2.10.8) ────────────────────────────

export function FileCountSetting({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  return (
    <SettingsGrid>
      <SelectSetting
        label={t("maxFiles")}
        value={field.config?.max_files ?? 1}
        options={MAX_FILES_CHOICES.map((n) => ({ value: n, label: String(n) }))}
        onChange={(v) => set({ max_files: v })}
      />
    </SettingsGrid>
  );
}

export function DateSettings({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const c = field.config ?? {};
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      <CheckSetting label={t("includeYear")} checked={c.include_year ?? true} onChange={(v) => set({ include_year: v })} />
      <CheckSetting label={t("includeTime")} checked={!!c.include_time} onChange={(v) => set({ include_time: v })} />
    </div>
  );
}

export function TimeModeSetting({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  return (
    <SettingsGrid>
      <SelectSetting
        label={t("timeMode")}
        value={field.config?.mode ?? "time_of_day"}
        options={[
          { value: "time_of_day", label: t("timeOfDay") },
          { value: "duration", label: t("duration") },
        ]}
        onChange={(v) => set({ mode: v })}
      />
    </SettingsGrid>
  );
}

export function RatingIconSetting({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const set = useConfig(field, onChange);
  const current = field.config?.icon ?? "star";
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      {t("ratingIcon")}
      <div role="radiogroup" aria-label={t("ratingIcon")} className="flex gap-2">
        {RATING_ICONS.map((icon) => {
          const Icon = ratingIcon(icon);
          return (
            <button
              key={icon}
              type="button"
              role="radio"
              aria-checked={current === icon}
              aria-label={t(`ratingIcons.${icon}`)}
              title={t(`ratingIcons.${icon}`)}
              onClick={() => set({ icon })}
              className={[
                "h-9 w-9 inline-flex items-center justify-center rounded-md border transition-colors",
                current === icon ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:bg-accent",
              ].join(" ")}
            >
              <Icon className="h-4 w-4" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── response validation (T2.10.1) ─────────────────────────────────────────────

const NEEDS_VALUE: Record<ValidationKind, readonly string[]> = {
  number: ["gt", "gte", "lt", "lte", "eq", "ne", "between", "not_between"],
  text: ["contains", "not_contains"],
  length: ["min", "max"],
  regex: ["contains", "not_contains", "matches", "not_matches"],
};

function startRule(kind: ValidationKind): AnswerValidation {
  if (kind === "number") return { kind, op: "gte", value: 0 };
  if (kind === "text") return { kind, op: "contains", value: "" };
  if (kind === "length") return { kind, op: "max", value: 100 };
  return { kind, op: "matches", value: "" };
}

/**
 * A rule a typed answer must meet, as Google Forms offers them. Long answers
 * take only length and pattern rules. The API checks every rule again.
 */
export function ValidationEditor({ field, onChange, kinds }: Props & { kinds: ValidationKind[] }) {
  const t = useTranslations("builder.validation");
  const set = useConfig(field, onChange);
  const rule = field.config?.validation ?? null;
  const update = (patch: Partial<AnswerValidation>) => set({ validation: { ...rule, ...patch } as AnswerValidation });
  const needsValue = rule ? NEEDS_VALUE[rule.kind].includes(rule.op) : false;
  const range = rule?.kind === "number" && (rule.op === "between" || rule.op === "not_between");

  return (
    <div className="flex flex-col gap-3">
      <SettingsGrid>
        <SelectSetting<"" | ValidationKind>
          label={t("label")}
          value={rule?.kind ?? ""}
          options={[{ value: "", label: t("none") }, ...kinds.map((k) => ({ value: k, label: t(`kind.${k}`) }))]}
          onChange={(kind) => set({ validation: kind ? startRule(kind) : null })}
        />
        {rule && (
          <SelectSetting
            label={t("rule")}
            value={rule.op}
            // every kind's rules are in builder.validation.op.<kind>
            options={VALIDATION_RULES[rule.kind].map((op) => ({ value: op, label: t(`op.${rule.kind}.${op}` as "op.number.gt") }))}
            onChange={(op) => update({ op } as Partial<AnswerValidation>)}
          />
        )}
        {rule && needsValue && (rule.kind === "number" || rule.kind === "length") && (
          <NumberSetting
            label={range ? t("from") : t("value")}
            value={rule.value ?? null}
            min={rule.kind === "length" ? 1 : undefined}
            step={rule.kind === "length" ? 1 : "any"}
            onChange={(v) => update({ value: rule.kind === "length" ? Math.max(1, Math.round(v ?? 1)) : v } as Partial<AnswerValidation>)}
          />
        )}
        {rule && needsValue && (rule.kind === "text" || rule.kind === "regex") && (
          <TextSetting
            label={rule.kind === "regex" ? t("pattern") : t("value")}
            value={rule.value ?? ""}
            maxLength={rule.kind === "regex" ? MAX_PATTERN_LENGTH : 255}
            placeholder={rule.kind === "regex" ? "[A-Z]{3}-[0-9]{4}" : undefined}
            onChange={(v) => update({ value: v ?? "" } as Partial<AnswerValidation>)}
          />
        )}
        {rule?.kind === "number" && range && (
          <NumberSetting label={t("to")} value={rule.value2 ?? null} onChange={(v) => update({ value2: v } as Partial<AnswerValidation>)} />
        )}
      </SettingsGrid>
      {rule && (
        <TextSetting
          label={t("message")}
          value={rule.message ?? ""}
          maxLength={MAX_VALIDATION_MESSAGE}
          placeholder={t("messagePlaceholder")}
          onChange={(v) => update({ message: v })}
        />
      )}
    </div>
  );
}

// ── answer keys (T2.10.5) ─────────────────────────────────────────────────────

/** A grid's correct column for each row (columns, for checkbox grids). */
export function GridKeyInput({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const rows = field.config?.rows ?? [];
  const columns = field.config?.columns ?? [];
  const multiple = field.type === "checkbox_grid";
  const key = parseGridKey(field.right_answer);
  const save = (next: GridKey) => onChange({ right_answer: gridKeyText(next, rows, columns, multiple) });
  return (
    <div className="flex flex-col gap-1 sm:col-span-2">
      <span className="text-xs text-muted-foreground">{t("gridKey")}</span>
      <div className="flex flex-col gap-2">
        {rows.map((row) => {
          const picked = key[row];
          return (
            <div key={row} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
              <span dir="auto" className="text-sm text-foreground sm:w-40 shrink-0 break-words">{row}</span>
              {multiple ? (
                <div className="flex flex-wrap gap-1">
                  {columns.map((c) => {
                    const on = Array.isArray(picked) ? picked.includes(c) : picked === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          const had = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
                          save({ ...key, [row]: on ? had.filter((x) => x !== c) : [...had, c] });
                        }}
                        className={[
                          "px-2 py-1 rounded-full text-xs border",
                          on ? "bg-primary text-primary-foreground border-primary" : "bg-background text-foreground border-border hover:bg-muted/60",
                        ].join(" ")}
                      >
                        {c}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <select
                  value={typeof picked === "string" ? picked : ""}
                  onChange={(e) => {
                    const next = { ...key };
                    if (e.target.value) next[row] = e.target.value;
                    else delete next[row];
                    save(next);
                  }}
                  aria-label={row}
                  className={`${inputCls} sm:max-w-xs`}
                >
                  <option value="">—</option>
                  {columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
      </div>
      <span className="text-xs text-muted-foreground">{t("gridKeyHint")}</span>
    </div>
  );
}

/** Answers marked right as written, as a Google Forms quiz has them. */
export function AcceptedAnswersInput({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const [draft, setDraft] = useState("");
  const accepted = field.scoring?.accepted ?? [];
  const save = (next: string[]) => onChange({ scoring: next.length ? { ...(field.scoring ?? {}), accepted: next } : null });
  const add = () => {
    const text = draft.trim();
    if (!text || accepted.includes(text)) return setDraft("");
    save([...accepted, text]);
    setDraft("");
  };
  return (
    <div className="flex flex-col gap-1 sm:col-span-2">
      <span className="text-xs text-muted-foreground">{t("acceptedAnswers")}</span>
      {accepted.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {accepted.map((a) => (
            <li key={a} className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-foreground">
              <bdi>{a}</bdi>
              <button
                type="button"
                onClick={() => save(accepted.filter((x) => x !== a))}
                aria-label={t("removeAccepted", { answer: a })}
                className="rounded-full p-0.5 text-muted-foreground hover:text-destructive hover:bg-accent"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <input
          type="text"
          dir={draft.trim() ? "auto" : undefined}
          value={draft}
          maxLength={255}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={t("acceptedPlaceholder")}
          aria-label={t("acceptedPlaceholder")}
          className={`${inputCls} max-w-xs`}
        />
        <button
          type="button"
          onClick={add}
          disabled={!draft.trim()}
          className="inline-flex items-center gap-1 px-2 py-2 rounded-md border border-border text-xs text-foreground hover:bg-accent disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("addAccepted")}
        </button>
      </div>
      <span className="text-xs text-muted-foreground">{t("acceptedHint")}</span>
    </div>
  );
}
