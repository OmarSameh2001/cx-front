import type { Access, CellValue, Column, ColumnType, TableRead } from "@/dto/data-table/data-table";
import { plainDigits } from "@/utils/form/digits";

// as the API has them (modules/schemas/fields.py Name, data_tables/values.py)
export const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const MAX_NUMBER = 1e15;

export const columnName = (column: Column): string => column.label || column.key;

const two = (n: number) => String(n).padStart(2, "0");

/** What a datetime-local input takes: the reader's local time. */
function localInput(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** A stored value as its input holds it. */
export function inputOf(type: ColumnType, value: CellValue | undefined): string {
  if (value === undefined) return "";
  if (type === "datetime") return localInput(String(value));
  return String(value);
}

/** An input's text as the API takes it; null: empty; undefined: it can't be one. */
export function valueOf(type: ColumnType, text: string): CellValue | null | undefined {
  if (text === "") return null;
  if (type === "boolean") return text === "true";
  if (type === "datetime") {
    const at = new Date(text);
    return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
  }
  if (type === "number" || type === "link") {
    const plain = plainDigits(text).replace("٫", ".").trim();
    const n = Number(plain);
    if (!NUMBER.test(plain) || Math.abs(n) > MAX_NUMBER) return undefined;
    return n;
  }
  return text;
}

/** A value in the reader's language. Booleans and links are the caller's. */
export function shownValue(type: ColumnType, value: CellValue, locale: string): string {
  if (type === "number") return new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(Number(value));
  if (type === "date") {
    // a calendar date has no time and no zone
    const at = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(at.getTime()) ? String(value) : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(at);
  }
  if (type === "datetime") {
    const at = new Date(String(value));
    return Number.isNaN(at.getTime()) ? String(value) : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at);
  }
  return String(value);
}

// --- a table's design --------------------------------------------------------------

export interface Design {
  name: string;
  description: string;
  columns: Column[];
  access: Access;
}

export function plainColumn({ key, label, type, required, table_id }: Column): Column {
  return { key, label: label.trim(), type, required, ...(type === "link" && table_id ? { table_id } : {}) };
}

const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);

export function designOf(table: TableRead): Design {
  return {
    name: table.name,
    description: table.description ?? "",
    columns: table.definition.columns.map(plainColumn),
    access: { read: sorted(table.definition.access.read), write: sorted(table.definition.access.write) },
  };
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const sameColumns = (a: Column[], b: Column[]): boolean => same(a.map(plainColumn), b.map(plainColumn));
export const sameAccess = (a: Access, b: Access): boolean =>
  same(sorted(a.read), sorted(b.read)) && same(sorted(a.write), sorted(b.write));

export const sameDesign = (a: Design, b: Design): boolean =>
  a.name.trim() === b.name.trim() && a.description.trim() === b.description.trim()
  && sameColumns(a.columns, b.columns) && sameAccess(a.access, b.access);

/** Columns that are gone, or hold something else now: what a workflow may break on. */
export function replacedColumns(before: Column[], after: Column[]): string[] {
  const now = new Map(after.map((c) => [c.key, c]));
  return before
    .filter((c) => {
      const next = now.get(c.key);
      return !next || next.type !== c.type || next.table_id !== c.table_id;
    })
    .map((c) => c.key);
}

/** My changes since `base`, put on what someone else saved. Columns go by key. */
export function mergeDesigns(base: Design, mine: Design, theirs: Design): Design {
  const pick = <T,>(b: T, m: T, t: T): T => (same(m, b) ? t : m);
  const keyed = (list: Column[]) => new Map(list.map((c) => [c.key, plainColumn(c)]));
  const [was, my, their] = [keyed(base.columns), keyed(mine.columns), keyed(theirs.columns)];
  const columns: Column[] = [];
  for (const [key, column] of their) {
    const m = my.get(key);
    if (!m) {
      // removed by me, unless they added it
      if (!was.has(key)) columns.push(column);
    } else columns.push(same(m, was.get(key)) ? column : m);
  }
  // mine that they don't have: what I added, or changed while they removed it
  for (const [key, column] of my) {
    if (!their.has(key) && !same(column, was.get(key))) columns.push(column);
  }
  return {
    name: pick(base.name, mine.name.trim(), theirs.name),
    description: pick(base.description, mine.description.trim(), theirs.description),
    columns,
    access: {
      read: pick(base.access.read, sorted(mine.access.read), theirs.access.read),
      write: pick(base.access.write, sorted(mine.access.write), theirs.access.write),
    },
  };
}

export type DesignProblem = "nameRequired" | "columnsRequired" | "keyInvalid" | "keyReserved" | "keyRepeated" | "targetRequired";

export function designProblem(design: Design): DesignProblem | null {
  if (!design.name.trim()) return "nameRequired";
  if (design.columns.length === 0) return "columnsRequired";
  if (design.columns.some((c) => !KEY_PATTERN.test(c.key))) return "keyInvalid";
  if (design.columns.some((c) => c.key === "id")) return "keyReserved";
  if (new Set(design.columns.map((c) => c.key)).size !== design.columns.length) return "keyRepeated";
  if (design.columns.some((c) => c.type === "link" && !c.table_id)) return "targetRequired";
  return null;
}
