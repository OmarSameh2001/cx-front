"use client";

import { useTranslations } from "next-intl";
import { CHANNELS, type Channel } from "@/dto/workflow/document";
import { SettingGroup } from "./controls";
import { useSettings } from "./settings-context";

export function ChannelsEditor({
  value, hint, onChange,
}: {
  value: Channel[];
  hint?: string;
  onChange: (next: Channel[]) => void;
}) {
  const t = useTranslations("workflowSettings.channels");
  const { readOnly } = useSettings();
  return (
    <SettingGroup anchor="config.channels" label={t("title")} hint={hint}>
      <div className="grid grid-cols-2 gap-1">
        {CHANNELS.map((channel) => (
          <label
            key={channel}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-60"
          >
            <input
              type="checkbox"
              checked={value.includes(channel)}
              disabled={readOnly}
              onChange={(e) =>
                onChange(CHANNELS.filter((c) => (c === channel ? e.target.checked : value.includes(c))))
              }
              className="accent-primary"
            />
            {t(channel)}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{value.length === 0 ? t("none") : t("shared")}</p>
    </SettingGroup>
  );
}
