import { HttpService } from "../http";
import type { DatabaseConnection, Dataset, UrlConnection } from "@/dto/visualisation/dataset";

interface Shared {
  name: string;
  role_ids: number[];
}

export class DatasetService extends HttpService {
  async list() {
    return (await this.get<{ items: Dataset[] }>("/datasets")).items;
  }

  async fromFile({ name, role_ids }: Shared, file: File, recordsPath: string) {
    const body = new FormData();
    body.append("name", name);
    for (const id of role_ids) body.append("role_ids", String(id));
    if (recordsPath) body.append("records_path", recordsPath);
    body.append("file", file);
    return this.post<Dataset>("/datasets/file", body);
  }

  async fromUrl(shared: Shared, connection: UrlConnection) {
    return this.post<Dataset>("/datasets/url", { ...shared, connection });
  }

  async fromDatabase(shared: Shared, kind: "postgres" | "mysql", connection: DatabaseConnection) {
    return this.post<Dataset>("/datasets/database", { ...shared, kind, connection });
  }

  async update(id: number, change: Partial<Shared>) {
    return this.patch<Dataset>(`/datasets/${id}`, change);
  }

  async replaceFile(id: number, file: File) {
    const body = new FormData();
    body.append("file", file);
    return this.put<Dataset>(`/datasets/${id}/file`, body);
  }

  async changeUrl(id: number, connection: UrlConnection) {
    return this.put<Dataset>(`/datasets/${id}/url`, connection);
  }

  async changeDatabase(id: number, connection: DatabaseConnection) {
    return this.put<Dataset>(`/datasets/${id}/database`, connection);
  }

  // reads the URL, or the database's columns, again
  async refresh(id: number) {
    return this.post<Dataset>(`/datasets/${id}/refresh`, {});
  }

  async remove(id: number) {
    return this.delete<void>(`/datasets/${id}`);
  }
}
