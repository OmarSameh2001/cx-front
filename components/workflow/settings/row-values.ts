import type { Target } from "@/components/data-tables/use-targets";
import type { Column, ColumnType, TableRead } from "@/dto/data-table/data-table";
import { tableRunOf, type WorkflowDocument, type WorkflowNode } from "@/dto/workflow/document";
import type { ValueKind } from "@/utils/form/conditions";
import { columnName } from "@/utils/data-tables/data-tables";
import { stepsBefore } from "./graph";
import type { SourceInfo } from "./sources";

// The rows of the table steps, as later rules read them:
// rows.<node>.id, rows.<node>.<column> and rows.<node>.<link>.<column>.

/** The tables read so far, by id; "hidden": not theirs to read. */
export type Tables = Record<number, Target>;

export interface RowValue {
  path: string;
  /** the table step's id */
  step: string;
  type: ColumnType;
  /** none: the row itself */
  column?: string;
  /** the link column it is read through */
  via?: string;
  /** of a link or a row's id: whose rows it names */
  table?: number;
}

const readable = (tables: Tables, id: number | null | undefined): TableRead | null => {
  const found = id === null || id === undefined ? undefined : tables[id];
  return typeof found === "object" ? found : null;
};

/** The tables of the table steps, then those their links name (one link only). */
export function tableIdsOf(document: WorkflowDocument, tables: Tables): number[] {
  const own = document.nodes.flatMap((n) => tableRunOf(n)?.table_id ?? []);
  const linked = own.flatMap((id) => readable(tables, id)?.definition.columns.flatMap((c) => c.table_id ?? []) ?? []);
  return [...new Set([...own, ...linked])].sort((a, b) => a - b);
}

/** The columns shown in a step's mapping: the table's, then those it names that are gone. */
export function columnKeys(table: TableRead, values: Record<string, unknown>): string[] {
  const keys = table.definition.columns.map((c) => c.key);
  return [...keys, ...Object.keys(values).filter((key) => !keys.includes(key))];
}

/** What the rows of the table steps before `node` hold. */
export function rowValues(document: WorkflowDocument, node: WorkflowNode, tables: Tables): RowValue[] {
  if (node.type === "trigger") return [];
  const before = stepsBefore(document, node.id);
  return document.nodes.flatMap((step): RowValue[] => {
    const id = before.has(step.id) ? tableRunOf(step)?.table_id : null;
    const table = readable(tables, id);
    if (!table) return [];
    const at = `rows.${step.id}`;
    const value = (path: string, column: Column, via?: string): RowValue => ({
      path, step: step.id, type: column.type, column: columnName(column), via, table: column.table_id,
    });
    return [
      { path: `${at}.id`, step: step.id, type: "link", table: table.id },
      ...table.definition.columns.flatMap((column) => [
        value(`${at}.${column.key}`, column),
        ...(readable(tables, column.table_id)?.definition.columns ?? []).map((linked) =>
          value(`${at}.${column.key}.${linked.key}`, linked, columnName(column)),
        ),
      ]),
    ];
  });
}

// an id or a moment can only be asked whether it is there
const KINDS: Record<ColumnType, ValueKind> = {
  text: "text", number: "number", boolean: "boolean", date: "date", datetime: "file", link: "file",
};

/** As sources of rules and messages. Not `links`: only what reads as words or numbers. */
export function rowSources(
  document: WorkflowDocument, node: WorkflowNode, tables: Tables, { links = true } = {},
): SourceInfo[] {
  return rowValues(document, node, tables)
    .filter((v) => links || v.type !== "link")
    .map((v) => ({ path: v.path, of: "row", name: v.step, question: v.column, row: v.via, kind: KINDS[v.type] }));
}
