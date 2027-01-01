// Excel imports (T2.5.5, T2.5.6): a preview lists every problem; a file
// without problems is saved whole when committed.
export type ImportKind = "employees" | "units" | "customers";

export interface ImportRowError {
  // as Excel numbers rows (the header is 1); null: the whole file
  row: number | null;
  column: string | null;
  code: string;
  message: string;
}

export interface ImportResult {
  // data_table: rows of one of the organisation's own tables (E4.3)
  kind: ImportKind | "data_table";
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: ImportRowError[];
  committed: boolean;
}
