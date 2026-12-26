"use client";

import { useTranslations } from "next-intl";
import type { ApprovalMode, Channel, Deadline, TimeUnit } from "@/dto/workflow/document";
import { CheckboxSetting, NumberSetting, RadioSetting, SelectSetting } from "./controls";
import { PeopleEditor, UnitSettings } from "./people-editor";
import { useSettings } from "./settings-context";

const UNITS: TimeUnit[] = ["minutes", "hours", "days"];
const AT = "config.deadline";
// what the API gives one that says nothing more
const NEW: Deadline = { amount: 24, unit: "hours", clock: "business", remind_at_percent: 75, escalation: null };

type Escalation = "asked" | "notify" | "reassign";

/** How long people have for a step, and what happens when it passes. */
export function DeadlineEditor({
  value, mode, channels, onChange,
}: {
  value: Deadline | null;
  /** of an approval: with several votes, a late one can't be given to one person */
  mode?: ApprovalMode;
  channels: Channel[];
  onChange: (next: Deadline | null) => void;
}) {
  const t = useTranslations("workflowSettings.deadline");
  const { readOnly } = useSettings();
  const toggle = (
    <CheckboxSetting
      anchor={AT}
      label={t("on")}
      hint={value ? undefined : t("off")}
      checked={value !== null}
      onChange={(on) => onChange(on ? NEW : null)}
    />
  );
  if (!value) return toggle;

  const set = (patch: Partial<Deadline>) => onChange({ ...value, ...patch });
  const { escalation } = value;
  const chosen: Escalation = escalation?.kind ?? "asked";
  const severalVotes = mode === "all" || mode === "majority";
  const escalations: Escalation[] = severalVotes && chosen !== "reassign" ? ["asked", "notify"] : ["asked", "notify", "reassign"];
  const escalate = (next: Escalation) => {
    if (next === "asked") set({ escalation: null });
    else if (next === "notify") set({ escalation: { kind: "notify", recipients: [] } });
    else set({ escalation: { kind: "reassign", to: { kind: "unit_head", of: "requester", unit_id: null } } });
  };

  return (
    <div className="flex flex-col gap-4">
      {toggle}
      <div className="grid grid-cols-2 gap-3">
        <NumberSetting anchor={`${AT}.amount`} label={t("amount")} value={value.amount} min={1} max={10000} onChange={(amount) => set({ amount })} />
        <SelectSetting
          anchor={`${AT}.unit`}
          label={t("unit")}
          value={value.unit}
          options={UNITS.map((unit) => ({ value: unit, label: t(`units.${unit}`) }))}
          onChange={(unit) => set({ unit })}
        />
      </div>
      <RadioSetting
        anchor={`${AT}.clock`}
        label={t("clock")}
        value={value.clock}
        options={(["business", "calendar"] as const).map((c) => ({ value: c, label: t(`clocks.${c}`), hint: t(`clockHints.${c}`) }))}
        onChange={(clock) => set({ clock })}
      />
      <CheckboxSetting
        anchor={`${AT}.remind`}
        label={t("remind")}
        checked={value.remind_at_percent !== null}
        onChange={(on) => set({ remind_at_percent: on ? NEW.remind_at_percent : null })}
      />
      {value.remind_at_percent !== null && (
        <NumberSetting
          anchor={`${AT}.remind_at_percent`}
          label={t("remindAt")}
          hint={t("remindAtHint")}
          value={value.remind_at_percent}
          min={1}
          max={99}
          onChange={(remind_at_percent) => set({ remind_at_percent })}
        />
      )}
      <SelectSetting
        anchor={`${AT}.escalation`}
        label={t("escalation")}
        hint={severalVotes && chosen === "reassign" ? t("reassignVotes") : undefined}
        value={chosen}
        options={escalations.map((e) => ({ value: e, label: t(`escalations.${e}`) }))}
        onChange={escalate}
      />
      {escalation?.kind === "notify" && (
        <>
          <PeopleEditor
            anchor={`${AT}.escalation.recipients`}
            label={t("recipients")}
            value={escalation.recipients}
            onChange={(recipients) => set({ escalation: { ...escalation, recipients } })}
          />
          {channels.length === 0 && !readOnly && <p className="text-xs text-destructive">{t("noChannels")}</p>}
        </>
      )}
      {escalation?.kind === "reassign" && (
        <UnitSettings anchor={`${AT}.escalation.to`} rule={escalation.to} onChange={(to) => set({ escalation: { ...escalation, to } })} />
      )}
    </div>
  );
}
