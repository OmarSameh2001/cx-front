"use client";

import { Trash2, Pencil, Layers, Eye, ClipboardList } from "lucide-react";
import type { TableActionButton } from "@/dto/table/table";
import { PermissionGate } from "@/components/protection/authorization";
import { useTranslations } from "next-intl";

export function TableActionIcon({
  action,
  row,
  query,
  tabelName,
}: {
  action: TableActionButton;
  row: any;
  query?: string;
  tabelName?: string;
}) {
  const t = useTranslations("table");
  const icon = (() => {
    switch (action?.name?.toLowerCase()) {
      case "delete":
        return (
          <button
            title={t("delete")}
            aria-label={t("delete")}
            onClick={() => action?.onClick?.(row?.id, row)}
            className="cursor-pointer transition-opacity hover:opacity-70"
          >
            <Trash2 className="text-red-500 size-5" />
          </button>
        );
      case "edit":
        return (
          <button
            title={t("edit")}
            aria-label={t("edit")}
            onClick={() => action?.onClick?.(row?.id, row)}
            className="cursor-pointer transition-opacity hover:opacity-70"
          >
            <Pencil className="text-yellow-500 size-5" />
          </button>
        );
      case "select":
        return (
          <button
            title={t("manageUnits")}
            aria-label={t("manageUnits")}
            onClick={() => action?.onClick?.(row?.id, row)}
            className="cursor-pointer transition-opacity hover:opacity-70"
          >
            <Layers className="text-blue-500 size-5" />
          </button>
        );
      case "view":
        return (
          <button
            title={t("view")}
            aria-label={t("view")}
            onClick={() => action?.onClick?.(row?.id, row)}
            className="cursor-pointer transition-opacity hover:opacity-70"
          >
            <Eye className="text-primary size-5" />
          </button>
        );
      case "submissions":
        return (
          <button
            title={t("viewSubmissions")}
            aria-label={t("viewSubmissions")}
            onClick={() => action?.onClick?.(row?.id, row)}
            className="cursor-pointer transition-opacity hover:opacity-70"
          >
            <ClipboardList className="text-muted-foreground size-5" />
          </button>
        );
      default:
        return null;
    }
  })();

  if (!icon) return null;
  if (action.visible && !action.visible(row)) return null;

  return action.permission ? (
    <PermissionGate permission={action.permission}>{icon}</PermissionGate>
  ) : (
    icon
  );
}
