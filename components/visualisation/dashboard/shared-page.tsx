"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";

import { DashboardService } from "@/services/visualisation/dashboards";
import { DashboardBody } from "./dashboard-body";
import { OpenedPage } from "./opened-page";
import { useOpened } from "./use-opened";

const service = new DashboardService();

/** A dashboard opened by a link (T4.9.3): only to look at, with this person's own numbers. */
export default function SharedPage({ token }: { token: string }) {
  const t = useTranslations("visualisation.shared");
  const td = useTranslations("visualisation.dashboard");
  const { opened, retry } = useOpened(useCallback(() => service.byLink(token), [token]));
  return (
    <OpenedPage opened={opened} retry={retry} gone={{ title: t("goneTitle"), body: t("goneBody") }} note={() => t("note")}>
      {(read) => <DashboardBody definition={read.definition} empty={<p>{td("empty")}</p>} />}
    </OpenedPage>
  );
}
