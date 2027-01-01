// Data tables (T3.4.5, E4.3): cx-api/modules/data_tables/dto.py and the
// table/1.0 document in modules/schemas/dto.py.

export const COLUMN_TYPES = ["text", "number", "boolean", "date", "datetime", "link"] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export interface Column {
  key: string;
  label: string;
  type: ColumnType;
  required: boolean;
  // a link, and only that: the table whose rows it names by their id
  table_id?: number;
}

// role ids
export interface Access {
  read: number[];
  write: number[];
}

export interface TableDefinition {
  schema: "table/1.0";
  columns: Column[];
  access: Access;
}

export interface TableSummary {
  id: number;
  name: string;
  description: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  can_write: boolean;
}

export interface TableRead extends TableSummary {
  definition: TableDefinition;
  // sent back as If-Match to change the table
  etag: string;
}

export interface TableWrite {
  name?: string;
  description?: string | null;
  definition?: TableDefinition;
}

export type CellValue = string | number | boolean;

export interface RowRead {
  id: number;
  // an empty column has no key; a link is the id of the row it names
  data: Record<string, CellValue>;
  // with expand: a key is missing where the caller may not read the linked table
  labels: Record<string, string | null> | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface VersionRead {
  number: number;
  definition: TableDefinition;
  changed_by: number | null;
  changed_by_name: string | null;
  created_at: string;
}

export interface TableUsage {
  count: number;
  // empty for a caller without workflows:read
  workflows: { id: number; name: string; columns: string[] }[];
}

export const FILTER_OPS = {
  text: ["eq", "ne", "contains", "lt", "lte", "gt", "gte", "empty"],
  number: ["eq", "ne", "lt", "lte", "gt", "gte", "empty"],
  boolean: ["eq", "ne", "empty"],
  date: ["eq", "ne", "lt", "lte", "gt", "gte", "empty"],
  datetime: ["eq", "ne", "lt", "lte", "gt", "gte", "empty"],
  link: ["eq", "ne", "empty"],
} as const satisfies Record<ColumnType, readonly string[]>;

export type FilterOp = (typeof FILTER_OPS)[ColumnType][number];
