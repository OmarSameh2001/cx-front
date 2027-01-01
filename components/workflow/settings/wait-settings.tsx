"use client";

import { useTranslations } from "next-intl";
import type { TimeUnit, WaitConfig } from "@/dto/workflow/document";
import { NumberSetting, RadioSetting, SELECT, SelectSetting, Setting, SettingGroup } from "./controls";
import { CustomRule } from "./mapped-fields";
import { FormNote } from "./rule-editor";
import { useSettings } from "./settings-context";
import { datesFor } from "./sources";
import { useQuestionLabel, useSourceLabels } from "./texts";

const UNITS: TimeUnit[] = ["minutes", "hours", "days"];
// message keys can't hold a dot
const EVENT_OF = { time: null, graded: "submission.graded", reviewed: "submission.reviewed" } as const;
type For = keyof typeof EVENT_OF;
const FORS: For[] = ["time", "graded", "reviewed"];
type Time = "none" | "duration" | "until";

/** What a wait step waits for: a time, something that happens to the
 * response, or whichever of the two comes first. */
export function WaitSettings({ config, set }: { config: WaitConfig; set: (patch: Partial<WaitConfig>) => void }) {
  const t = useTranslations("workflowSettings.wait");
  const tUnit = useTranslations("workflowSettings.deadline.units");
  const { document, node, questions, stepForms, tables } = useSettings();
  const questionLabel = useQuestionLabel();
  const labelled = useSourceLabels();
  const dates = datesFor(document, node, questions, stepForms, tables).map(({ path, question, source }) => ({
    path, label: question ? questionLabel(question) : labelled([source!], document.nodes)[0].label,
  }));

  const event = config.event ?? null;
  const time: Time = config.duration ? "duration" : config.until !== null ? "until" : "none";
  // without an event, no time at all is only what a new step starts with
  const times: Time[] = [
    ...(event ? (["none"] as const) : []), "duration", ...(dates.length > 0 || time === "until" ? (["until"] as const) : []),
  ];
  const chooseTime = (next: Time) => {
    if (next === time) return;
    if (next === "duration") set({ duration: { amount: 1, unit: "days" }, until: null });
    else if (next === "until") set({ duration: null, until: { var: dates[0].path } });
    else set({ duration: null, until: null });
  };

  return (
    <>
      <RadioSetting
        anchor="config.event"
        label={t("event")}
        value={FORS.find((f) => EVENT_OF[f] === event) ?? "time"}
        options={FORS.map((f) => ({ value: f, label: t(`events.${f}`), hint: t(`eventHints.${f}`) }))}
        onChange={(f) => set({ event: EVENT_OF[f] })}
      />
      <RadioSetting
        anchor="config.time"
        label={t(event ? "timeLimit" : "time")}
        hint={times.includes("until") ? undefined : t("noDates")}
        value={time === "none" && !event ? null : time}
        options={times.map((v) => ({ value: v, label: t(`times.${v}`) }))}
        onChange={chooseTime}
      />
      {config.duration && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-3">
            <NumberSetting
              anchor="config.duration.amount"
              label={t("amount")}
              value={config.duration.amount}
              min={1}
              max={10000}
              onChange={(amount) => set({ duration: { ...config.duration!, amount } })}
            />
            <SelectSetting
              anchor="config.duration.unit"
              label={t("unit")}
              value={config.duration.unit}
              options={UNITS.map((unit) => ({ value: unit, label: tUnit(unit) }))}
              onChange={(unit) => set({ duration: { ...config.duration!, unit } })}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("everyHour")}</p>
        </div>
      )}
      {config.until !== null && <UntilDate rule={config.until} dates={dates} onChange={(path) => set({ until: { var: path } })} />}
      {event && time !== "none" && (
        <p role="note" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">{t("twoWays")}</p>
      )}
    </>
  );
}

function UntilDate({
  rule, dates, onChange,
}: {
  rule: NonNullable<WaitConfig["until"]>;
  dates: { path: string; label: string }[];
  onChange: (path: string) => void;
}) {
  const t = useTranslations("workflowSettings.wait");
  const path = typeof rule === "object" && !Array.isArray(rule) && typeof rule.var === "string" ? rule.var : null;
  // written outside this panel: shown as it is, until another time is chosen
  if (path === null) {
    return (
      <SettingGroup anchor="config.until" label={t("date")}>
        <CustomRule rule={rule} />
      </SettingGroup>
    );
  }
  return (
    <>
      <Setting anchor="config.until" label={t("date")} hint={t("dateHint")}>
        {(control) => (
          <select {...control} value={path} onChange={(e) => onChange(e.target.value)} className={SELECT}>
            {!dates.some((d) => d.path === path) && <option value={path} disabled>{t("dateNotThere", { name: path })}</option>}
            {dates.map((d) => (
              <option key={d.path} value={d.path}>{d.label}</option>
            ))}
          </select>
        )}
      </Setting>
      <FormNote />
    </>
  );
}
