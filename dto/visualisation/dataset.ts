// Data from outside for dashboards (E4.6): cx-api/modules/datasets/dto.py

export type DatasetKind = "file" | "url" | "postgres" | "mysql";

export interface DatasetColumn {
  key: string;
  name: string;
  type: "text" | "number" | "boolean" | "date" | "datetime";
}

export interface Dataset {
  id: number;
  name: string;
  kind: DatasetKind;
  columns: DatasetColumn[];
  // null: a database's rows aren't counted
  row_count: number | null;
  // the columns that went, or are of another type since
  drift: (DatasetColumn & { problem: "missing" | "type" })[];
  refreshed_at: string;
  // both null for who may only chart it
  role_ids: number[] | null;
  config: Record<string, string | number | boolean> | null;
  can_edit: boolean;
  can_delete: boolean;
}

export interface UrlConnection {
  url: string;
  records_path: string;
}

export interface DatabaseConnection {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  table: string;
  verify_tls: boolean;
}
