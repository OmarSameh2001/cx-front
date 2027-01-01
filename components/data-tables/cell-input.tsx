"use client";

import { useTranslations } from "next-intl";

import { LinkPicker } from "@/components/data-tables/link-picker";
import { inputCls } from "@/components/data-tables/styles";
import type { Target } from "@/components/data-tables/use-targets";
import type { Column } from "@/dto/data-table/data-table";

interface Props {
  column: Column;
  id: string;
  // what a screen reader calls it; a link's picker needs it in words
  label: string;
  value: string;
  onChange: (value: string) => void;
  target: Target | undefined;
  linkText: string | null;
  onLinkText: (text: string | null) => void;
  disabled?: boolean;
  invalid?: boolean;
  // one line, where Enter sends the form
  single?: boolean;
}

/** The input a column's type takes, holding its value as text. */
export function CellInput({ column, id, label, value, onChange, target, linkText, onLinkText, disabled, invalid, single }: Props) {
  const t = useTranslations("dataTables.cell");
  const common = { id, disabled, "aria-invalid": invalid || undefined };
  if (column.type === "link") {
    return (
      <LinkPicker
        id={id}
        target={target}
        value={value === "" ? null : Number(value)}
        text={linkText}
        label={label}
        disabled={disabled}
        onPick={(row, text) => { onChange(String(row)); onLinkText(text); }}
        onClear={() => { onChange(""); onLinkText(null); }}
      />
    );
  }
  if (column.type === "boolean") {
    return (
      <select {...common} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        <option value="">{t("unset")}</option>
        <option value="true">{t("yes")}</option>
        <option value="false">{t("no")}</option>
      </select>
    );
  }
  if (column.type === "text" && !single) {
    return <textarea {...common} dir="auto" rows={2} maxLength={20000} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} resize-y`} />;
  }
  return (
    <input
      {...common}
      dir={column.type === "text" ? "auto" : "ltr"}
      maxLength={column.type === "text" ? 20000 : undefined}
      type={column.type === "date" ? "date" : column.type === "datetime" ? "datetime-local" : "text"}
      inputMode={column.type === "number" ? "decimal" : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={inputCls}
    />
  );
}
