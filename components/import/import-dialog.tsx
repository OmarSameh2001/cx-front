"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, Download, FileSpreadsheet, Loader2, X } from "lucide-react";
import type { ImportKind, ImportResult } from "@/dto/import/import";
import { ImportService } from "@/services/import/import";
import { HttpError } from "@/services/http";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const importService = new ImportService();

/** An import of something else with the same steps: a data table's rows (E4.3). */
export interface ImportSource {
  // the template file's name, without its ending
  name: string;
  title: string;
  intro: string;
  template: () => Promise<Blob>;
  upload: (file: File, opts: { commit: boolean; keyColumn?: string }) => Promise<ImportResult>;
  // what a line may find its record by; none chosen: every line is a new one
  keyColumns: { value: string; label: string }[];
}

// Excel import (T2.5.5, T2.5.6): download the template, check a file (every
// problem listed with its row), then import it. Nothing is saved until the
// file has no problems, and then all of it is.
export function ImportDialog({
  kind,
  source,
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: () => void;
} & ({ kind: ImportKind; source?: never } | { kind?: never; source: ImportSource })) {
  const t = useTranslations("imports");
  const tc = useTranslations("common");
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [keyColumn, setKeyColumn] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"template" | "check" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function downloadTemplate() {
    setBusy("template");
    try {
      const blob = await (source ? source.template() : importService.template(kind));
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${source?.name ?? kind}-template.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showErrorToast(t("templateFailed"));
    } finally {
      setBusy(null);
    }
  }

  async function send(commit: boolean) {
    if (!file) return;
    setBusy(commit ? "import" : "check");
    setError(null);
    try {
      const res = await (source
        ? source.upload(file, { commit, keyColumn: keyColumn || undefined })
        : importService.upload(kind, file, { commit, password: password || undefined }));
      setResult(res);
      if (res.committed) {
        showSuccessToast(t("done", { created: res.created, updated: res.updated }));
        onImported();
        onClose();
      }
    } catch (err) {
      setResult(null);
      setError(err instanceof HttpError ? err.message : t("failed"));
    } finally {
      setBusy(null);
    }
  }

  const clean = result !== null && result.errors.length === 0;
  const changes = result ? result.created + result.updated : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-xl border border-border bg-card text-foreground shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="text-lg font-semibold">{source ? source.title : t(`title.${kind}`)}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tc("close")}
            className="p-1 rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4 overflow-y-auto">
          <p className="text-sm text-muted-foreground">{source ? source.intro : t(`intro.${kind}`)}</p>

          <button
            type="button"
            onClick={downloadTemplate}
            disabled={busy !== null}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-md border border-border text-sm hover:bg-accent disabled:opacity-50"
          >
            {busy === "template" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {t("template")}
          </button>

          <label className="block">
            <span className="block text-sm font-medium mb-1">{t("file")}</span>
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setResult(null);
                setError(null);
              }}
              className="block w-full text-sm text-foreground file:me-3 file:px-3 file:py-2 file:rounded-md file:border file:border-border file:bg-muted file:text-foreground hover:file:bg-accent"
            />
          </label>

          {source && (
            <label className="block">
              <span className="block text-sm font-medium mb-1">{t("keyColumn")}</span>
              <select
                value={keyColumn}
                disabled={busy !== null}
                onChange={(e) => {
                  setKeyColumn(e.target.value);
                  // a check made with another one says nothing now
                  setResult(null);
                  setError(null);
                }}
                className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground"
              >
                <option value="">{t("keyNone")}</option>
                {source.keyColumns.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
            </label>
          )}

          {kind === "employees" && (
            <label className="block">
              <span className="block text-sm font-medium mb-1">{t("password")}</span>
              <input
                type="password"
                value={password}
                autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground"
              />
              <span className="block text-xs text-muted-foreground mt-1">{t("passwordHint")}</span>
            </label>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

          {result && (
            <div className="space-y-3">
              <p className="text-sm">
                {t("summary", {
                  rows: result.rows,
                  created: result.created,
                  updated: result.updated,
                  unchanged: result.unchanged,
                })}
              </p>
              {clean ? (
                <p className="flex items-center gap-2 text-sm">
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                  {t("ready")}
                </p>
              ) : (
                <div>
                  <p className="text-sm text-destructive mb-2">{t("problems", { count: result.errors.length })}</p>
                  <div className="overflow-x-auto rounded-md border border-border max-h-72">
                    <table className="w-full text-sm">
                      <thead className="bg-muted text-muted-foreground text-xs uppercase">
                        <tr>
                          <th className="p-2 text-start whitespace-nowrap">{t("row")}</th>
                          <th className="p-2 text-start whitespace-nowrap">{t("column")}</th>
                          <th className="p-2 text-start">{t("problem")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.errors.map((e, i) => (
                          <tr key={i} className="border-t border-border">
                            <td className="p-2 whitespace-nowrap">{e.row ?? "—"}</td>
                            <td className="p-2 whitespace-nowrap font-mono text-xs">{e.column ?? "—"}</td>
                            <td className="p-2">{e.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 px-5 py-4 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={busy === "import"}
            className="px-4 py-2 rounded-md border border-border text-sm hover:bg-accent disabled:opacity-50"
          >
            {tc("cancel")}
          </button>
          <button
            type="button"
            onClick={() => send(false)}
            disabled={!file || busy !== null}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-border text-sm hover:bg-accent disabled:opacity-50"
          >
            {busy === "check" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
            {busy === "check" ? t("checking") : t("check")}
          </button>
          <button
            type="button"
            onClick={() => send(true)}
            disabled={!file || !clean || changes === 0 || busy !== null}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm hover:bg-primary/90 disabled:opacity-50"
          >
            {busy === "import" && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy === "import" ? t("importing") : t("import", { count: changes })}
          </button>
        </div>
      </div>
    </div>
  );
}
