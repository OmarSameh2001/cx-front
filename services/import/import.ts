import { HttpService } from "../http";
import type { ImportKind, ImportResult } from "@/dto/import/import";

export class ImportService extends HttpService {
  // the empty workbook with its help sheet
  async template(kind: ImportKind) {
    return this.get<Blob>(`/${kind}/import/template`, { responseType: "blob" });
  }

  // commit false: check only (the preview); true: save a file without problems
  async upload(kind: ImportKind, file: File, opts: { commit: boolean; password?: string }) {
    const body = new FormData();
    body.append("file", file);
    body.append("commit", opts.commit ? "true" : "false");
    if (opts.password) body.append("password", opts.password);
    const result = await this.post<ImportResult>(`/${kind}/import`, body);
    if (kind === "units" && opts.commit) await this.renewSession();
    return result;
  }
}
