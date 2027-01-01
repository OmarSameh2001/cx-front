"use client";

import toast from "react-hot-toast";
import { useTranslations } from "next-intl";

import { DataTableService } from "@/services/data-table/data-tables";
import { showConfirmToast, showErrorToast } from "@/utils/toaster/toaster";

const service = new DataTableService();
// An id of its own each time: this question often follows a confirm toast that
// is still leaving, and one with its id would be removed along with it.
let asked = 0;

/** The 409 data_tables.used_by_workflows question: which workflows, or how
 * many when the person may not see them, then go on only when they say so.
 * `columns`: those being removed or replaced; null: the whole table. */
export function useUsageConfirm() {
  const t = useTranslations("dataTables.usage");
  const tc = useTranslations("common");
  return async (tableId: number, columns: string[] | null, onConfirm: () => void) => {
    let message: string;
    try {
      const usage = await service.usage(tableId);
      const named = usage.workflows
        .map((w) => ({ name: w.name, columns: columns ? w.columns.filter((c) => columns.includes(c)) : w.columns }))
        .filter((w) => !columns || w.columns.length > 0);
      message = named.length
        ? t("named", {
            list: named.map((w) => (w.columns.length ? t("line", { name: w.name, columns: w.columns.join(", ") }) : w.name)).join("; "),
          })
        : t("counted", { count: usage.count });
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("failed"));
      return;
    }
    toast.dismiss(`confirm-usage-${asked}`);
    showConfirmToast({
      id: `confirm-usage-${++asked}`, title: t("title"), message, confirmText: t("confirm"), cancelText: tc("cancel"), onConfirm,
    });
  };
}
