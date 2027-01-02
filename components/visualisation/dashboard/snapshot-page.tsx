"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";

import { formatLocale } from "@/i18n/dynamic";
import { DashboardService } from "@/services/visualisation/dashboards";
import { DashboardBody } from "./dashboard-body";
import { OpenedPage } from "./opened-page";
import { useOpened } from "./use-opened";

const service = new DashboardService();

/** A dashboard as this person saw it when it was sent (T4.9.4). */
export default function SnapshotPage({ id }: { id: number }) {
  const t = useTranslations("visualisation.snapshot");
  const td = useTranslations("visualisation.dashboard");
  const locale = formatLocale(useLocale());
  const { opened, retry } = useOpened(useCallback(() => service.snapshot(id), [id]));
  const moment = (at: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
  // calendar days of the organisation: no browser's zone moves them
  const day = (on: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${on}T00:00:00Z`));
  return (
    <OpenedPage
      opened={opened} retry={retry} gone={{ title: t("goneTitle"), body: t("goneBody") }}
      note={(read) =>
        read.period_from && read.period_to
          ? t("notePeriod", { at: moment(read.taken_at), from: day(read.period_from), to: day(read.period_to) })
          : t("note", { at: moment(read.taken_at) })
      }
    >
      {(read) => <DashboardBody definition={read.definition} given={read.results} period={!!read.period_from} empty={<p>{td("empty")}</p>} />}
    </OpenedPage>
  );
}
