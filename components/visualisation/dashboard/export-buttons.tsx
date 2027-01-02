"use client";

import { useState } from "react";
import { FileDown, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { button } from "@/components/workflow/canvas/styles";
import type { FileFormat } from "@/dto/visualisation/dashboard";
import { DashboardService } from "@/services/visualisation/dashboards";
import { saveBlob } from "@/utils/file/save-blob";
import { showLoadingError, showLoadingSuccess, showLoadingToast } from "@/utils/toaster/toaster";

const service = new DashboardService();
const EVERY_MS = 1500;
// three minutes of them
const MOST_TRIES = 120;

/** The dashboard as a PNG or PDF, with the filters of the page (T4.9.2). */
export function ExportButtons({ id }: { id: number }) {
  const t = useTranslations("visualisation.export");
  const [making, setMaking] = useState<FileFormat | null>(null);

  async function make(format: FileFormat) {
    setMaking(format);
    const toastId = showLoadingToast(t("making"));
    try {
      let file = await service.createFile(id, format, window.location.search);
      for (let left = MOST_TRIES; file.status === "pending" || file.status === "running"; left -= 1) {
        if (left === 0) throw new Error(t("failed"));
        await new Promise((done) => setTimeout(done, EVERY_MS));
        file = await service.file(file.id);
      }
      if (file.status === "failed") throw new Error(t("failed"));
      saveBlob(await service.fileContent(file.id), `dashboard-${id}.${format}`);
      showLoadingSuccess(toastId, t("saved"));
    } catch (e) {
      showLoadingError(toastId, e instanceof Error ? e.message : t("failed"));
    } finally {
      setMaking(null);
    }
  }

  return (["png", "pdf"] as const).map((format) => (
    <button
      key={format} type="button" className={button} disabled={making !== null} aria-busy={making === format}
      aria-label={t("as", { format: format.toUpperCase() })} title={t("as", { format: format.toUpperCase() })}
      onClick={() => void make(format)}
    >
      {making === format ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileDown className="h-4 w-4" aria-hidden="true" />}
      {format.toUpperCase()}
    </button>
  ));
}
