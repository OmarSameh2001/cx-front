import { HttpService } from "../http";
import type { Page } from "@/dto/common/page";
import type { ImportResult } from "@/dto/import/import";
import type {
  CellValue, RowRead, TableDefinition, TableRead, TableSummary, TableUsage, TableWrite, VersionRead,
} from "@/dto/data-table/data-table";

function query(params: Record<string, string | number | boolean | string[] | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    for (const one of Array.isArray(value) ? value : [value]) search.append(key, String(one));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export interface RowQuery {
  // column:op:value
  filter?: string[];
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
  expand?: boolean;
}

// The caller's own organisation's tables, from the token.
export class DataTableService extends HttpService {
  async list(params: { q?: string; limit?: number; offset?: number } = {}) {
    return this.get<Page<TableSummary>>(`/data-tables${query(params)}`);
  }

  async getById(id: number) {
    return this.get<TableRead>(`/data-tables/${id}`);
  }

  async create(payload: { name: string; description: string | null; definition: TableDefinition }) {
    return this.post<TableRead>("/data-tables", payload);
  }

  // `etag`: as last read. `confirm`: although workflows use what is removed
  async update(id: number, payload: TableWrite, etag: string, confirm = false) {
    return this.patch<TableRead>(`/data-tables/${id}${query({ confirm: confirm || undefined })}`, payload, {
      headers: { "If-Match": etag },
    });
  }

  async remove(id: number, confirm = false) {
    return this.delete<void>(`/data-tables/${id}${query({ confirm: confirm || undefined })}`);
  }

  async versions(id: number, params: { limit: number; offset: number }) {
    return this.get<Page<VersionRead>>(`/data-tables/${id}/versions${query(params)}`);
  }

  async usage(id: number) {
    return this.get<TableUsage>(`/data-tables/${id}/usage`);
  }

  async rows(id: number, params: RowQuery = {}) {
    return this.get<Page<RowRead>>(`/data-tables/${id}/rows${query({ ...params })}`);
  }

  async row(id: number, rowId: number) {
    return this.get<RowRead>(`/data-tables/${id}/rows/${rowId}`);
  }

  async addRow(id: number, data: Record<string, CellValue>) {
    return this.post<RowRead>(`/data-tables/${id}/rows`, { data });
  }

  // only the columns sent change; null empties one
  async changeRow(id: number, rowId: number, data: Record<string, CellValue | null>) {
    return this.patch<RowRead>(`/data-tables/${id}/rows/${rowId}`, { data });
  }

  async removeRow(id: number, rowId: number) {
    return this.delete<void>(`/data-tables/${id}/rows/${rowId}`);
  }

  async template(id: number) {
    return this.get<Blob>(`/data-tables/${id}/import/template`, { responseType: "blob" });
  }

  // commit false: check only. keyColumn: the column, or "id", a line finds its row by
  async importRows(id: number, file: File, opts: { commit: boolean; keyColumn?: string }) {
    const body = new FormData();
    body.append("file", file);
    body.append("commit", opts.commit ? "true" : "false");
    if (opts.keyColumn) body.append("key_column", opts.keyColumn);
    return this.post<ImportResult>(`/data-tables/${id}/import`, body);
  }

  async exportRows(id: number) {
    return this.get<Blob>(`/data-tables/${id}/export`, { responseType: "blob" });
  }
}
