"use client";

import { useCallback } from "react";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { Column, TableRead } from "@/dto/data-table/data-table";
import type { ActionConfig, ActionName, RowValues, TableAction } from "@/dto/workflow/document";
import { DataTableService } from "@/services/data-table/data-tables";
import { columnName } from "@/utils/data-tables/data-tables";
import type { Rule } from "@/utils/rules/engine";
import { REMOVE_BUTTON, SelectSetting, Setting, SettingGroup } from "./controls";
import { LookupPicker } from "./id-picker";
import { columnKeys } from "./row-values";
import { useSettings } from "./settings-context";
import { useValueOptions, ValueSetting } from "./value-setting";

const service = new DataTableService();
// the most the API lists at once
const LIMIT = 100;

// a message key can't hold a dot
export const ACTION_KEYS = {
  "submission.set_review_status": "review_status",
  "table.insert_row": "insert_row",
  "table.update_row": "update_row",
  "table.upsert_row": "upsert_row",
  "table.find_row": "find_row",
} as const satisfies Record<ActionName, string>;

const NO_MATCH = { column: null, value: null };

/** The settings of another action, keeping what both have. */
export function runFor(action: ActionName, run: ActionConfig["run"]): ActionConfig["run"] {
  if (action === "submission.set_review_status") return { action, status: null };
  const table = run && run.action !== "submission.set_review_status" ? run : null;
  const table_id = table?.table_id ?? null;
  const values = table && "values" in table ? table.values : {};
  let match = table && "match" in table ? table.match : NO_MATCH;
  // a row that is added has no id to look for
  if (action === "table.upsert_row" && match.column === "id") match = NO_MATCH;
  if (action === "table.insert_row") return { action, table_id, values };
  if (action === "table.find_row") return { action, table_id, match };
  return { action, table_id, match, values };
}

/** The table a step reads or writes, which row of it, and what goes into its columns. */
export function TableSettings({ run, onChange }: { run: TableAction; onChange: (run: TableAction) => void }) {
  const t = useTranslations("workflowSettings.table");
  const { tables, nameOf, onReferences, readOnly } = useSettings();
  const writes = run.action !== "table.find_row";
  // those they may change for a step that writes, those they may read for one that looks up
  const find = useCallback(
    async (q?: string) => {
      const page = await service.list({ q, limit: LIMIT });
      return page.items.filter((x) => !writes || x.can_write).map((x) => ({ id: x.id, name: x.name }));
    },
    [writes],
  );
  const table = run.table_id === null ? null : tables[run.table_id];

  return (
    <>
      <Setting anchor="config.run.table_id" label={t("table")} hint={t(writes ? "writeHint" : "readHint")}>
        {(control) => (
          <LookupPicker
            {...control}
            kind="tables"
            find={find}
            value={run.table_id}
            name={run.table_id === null ? null : nameOf("tables", run.table_id)}
            placeholder={t("choose")}
            disabled={readOnly}
            onPick={(table_id, name) => {
              onReferences("tables", table_id, name);
              if (table_id === run.table_id) return;
              // the columns are the other table's
              onChange({
                ...run, table_id,
                ...("match" in run ? { match: NO_MATCH } : {}),
                ...("values" in run ? { values: {} } : {}),
              });
            }}
          />
        )}
      </Setting>
      {run.table_id !== null && table === undefined && <LoadingLabel label={t("loading")} />}
      {table === "hidden" && <p role="status" className="text-xs text-muted-foreground">{t("hidden")}</p>}
      {table === "failed" && <p role="status" className="text-xs text-destructive">{t("failed")}</p>}
      {typeof table === "object" && table !== null && <Mapping run={run} table={table} onChange={onChange} />}
    </>
  );
}

function Mapping({ run, table, onChange }: { run: TableAction; table: TableRead; onChange: (run: TableAction) => void }) {
  const t = useTranslations("workflowSettings.table");
  const { readOnly } = useSettings();
  const options = useValueOptions();
  const { columns } = table.definition;
  const match = "match" in run ? (run.match ?? NO_MATCH) : null;
  const values: RowValues = "values" in run ? (run.values ?? {}) : {};
  const adds = run.action === "table.insert_row" || run.action === "table.upsert_row";
  // "id" is the row's own, which a link holds
  const own: Column = { key: "id", label: t("rowId"), type: "link", required: false, table_id: table.id };
  const matchable = run.action === "table.upsert_row" ? columns : [own, ...columns];
  const matched = matchable.find((c) => c.key === match?.column);

  const setValue = (key: string, rule: Rule | undefined) => {
    const next = { ...values };
    if (rule === undefined) delete next[key];
    else next[key] = rule;
    onChange({ ...run, values: next } as TableAction);
  };

  return (
    <>
      {match && (
        <>
          <SelectSetting
            anchor="config.run.match.column"
            label={t("matchColumn")}
            hint={t(`matchHints.${ACTION_KEYS[run.action] as "update_row" | "upsert_row" | "find_row"}`)}
            value={match.column ?? ""}
            options={[
              { value: "", label: t("chooseColumn") },
              ...matchable.map((c) => ({ value: c.key, label: columnName(c) })),
              ...(match.column && !matched ? [{ value: match.column, label: t("gone", { name: match.column }) }] : []),
            ]}
            onChange={(column) => onChange({ ...run, match: { column: column || null, value: null } } as TableAction)}
          />
          <ValueSetting
            key={match.column ?? ""}
            anchor="config.run.match.value"
            label={t("matchValue")}
            rule={match.value}
            options={options}
            column={matched}
            onChange={(value) => onChange({ ...run, match: { ...match, value: value ?? null } } as TableAction)}
          />
        </>
      )}
      {run.action !== "table.find_row" && (
        <SettingGroup anchor="config.run.values" label={t("values")} hint={t(adds ? "addHint" : "changeHint")}>
          {columnKeys(table, values).map((key) => {
            const column = columns.find((c) => c.key === key);
            const anchor = `config.run.values.${key}`;
            if (!column) {
              return (
                <Setting key={key} anchor={anchor} label={t("gone", { name: key })}>
                  {(control) =>
                    readOnly ? <span {...control} /> : (
                      <button {...control} type="button" onClick={() => setValue(key, undefined)} aria-label={t("remove", { name: key })} title={t("remove", { name: key })} className={`${REMOVE_BUTTON} self-start`}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )
                  }
                </Setting>
              );
            }
            // the column a row is found by is filled with what was looked for
            const required = adds && column.required && key !== match?.column;
            return (
              <ValueSetting
                key={`${table.id}.${key}`}
                anchor={anchor}
                label={required ? t("required", { name: columnName(column) }) : columnName(column)}
                rule={Object.hasOwn(values, key) ? values[key] : undefined}
                options={options}
                column={column}
                optional={t(adds ? "notSet" : "unchanged")}
                canEmpty
                onChange={(rule) => setValue(key, rule)}
              />
            );
          })}
        </SettingGroup>
      )}
    </>
  );
}
