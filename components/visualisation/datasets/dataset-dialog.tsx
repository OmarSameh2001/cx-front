"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field, primaryButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { Dataset, DatasetKind } from "@/dto/visualisation/dataset";
import type { RoleSummary } from "@/dto/role/role";
import { RoleService } from "@/services/role/role";
import { DatasetService } from "@/services/visualisation/datasets";
import { showErrorToast } from "@/utils/toaster/toaster";

const service = new DatasetService();
const roleService = new RoleService();

const KINDS: DatasetKind[] = ["file", "url", "postgres", "mysql"];
const PORTS = { postgres: "5432", mysql: "3306" } as const;
const isDatabase = (kind: DatasetKind): kind is "postgres" | "mysql" => kind === "postgres" || kind === "mysql";

/**
 * Adds a dataset, renames one and says who may chart it ("details"), or has
 * it read from another place ("source"). A password or an address already
 * stored is never shown, so a new place is typed in whole.
 */
export function DatasetDialog({
  dataset, part, onDone, onClose,
}: {
  // null: a new one, which has both parts
  dataset: Dataset | null;
  part: "details" | "source";
  onDone: (saved: Dataset) => void;
  onClose: () => void;
}) {
  const t = useTranslations("visualisation.datasets");
  const tc = useTranslations("common");
  const titleId = useId();
  const config = dataset?.config ?? {};
  const [name, setName] = useState(dataset?.name ?? "");
  const [roleIds, setRoleIds] = useState<number[]>(dataset?.role_ids ?? []);
  const [kind, setKind] = useState<DatasetKind>(dataset?.kind ?? "file");
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState({
    url: "", records_path: String(config.records_path ?? ""), host: String(config.host ?? ""),
    port: String(config.port ?? ""), database: String(config.database ?? ""), username: String(config.username ?? ""),
    password: "", table: String(config.table ?? ""),
  });
  const [verify, setVerify] = useState(config.verify_tls !== false);
  const [roles, setRoles] = useState<RoleSummary[] | null>(null);
  const [rolesFailed, setRolesFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);

  const details = !dataset || part === "details";
  const place = !dataset || part === "source";
  useEffect(() => {
    if (!details) return;
    let cancelled = false;
    roleService
      .list({ limit: 100 })
      .then((page) => !cancelled && setRoles(Array.isArray(page) ? page : page.items))
      .catch(() => !cancelled && setRolesFailed(true));
    return () => {
      cancelled = true;
    };
  }, [details]);

  const save = () => {
    const shared = { name: name.trim(), role_ids: roleIds };
    if (dataset && part === "details") return service.update(dataset.id, shared);
    if (kind === "file") {
      const chosen = file as File;
      return dataset ? service.replaceFile(dataset.id, chosen) : service.fromFile(shared, chosen, form.records_path.trim());
    }
    if (kind === "url") {
      const connection = { url: form.url.trim(), records_path: form.records_path.trim() };
      return dataset ? service.changeUrl(dataset.id, connection) : service.fromUrl(shared, connection);
    }
    const connection = {
      host: form.host.trim(), port: Number(form.port || PORTS[kind]), database: form.database.trim(),
      username: form.username.trim(), password: form.password, table: form.table.trim(), verify_tls: verify,
    };
    return dataset ? service.changeDatabase(dataset.id, connection) : service.fromDatabase(shared, kind, connection);
  };

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (details && !name.trim()) return showErrorToast(t("nameRequired"));
    if (place && kind === "file" && !file) return showErrorToast(t("fileRequired"));
    setBusy(true);
    try {
      onDone(await save());
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : tc("unknownError"));
      setBusy(false);
    }
  }

  const input = (key: keyof typeof form, label: string, more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="flex flex-col gap-1 text-sm text-foreground">
      {label}
      <input
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        disabled={busy}
        required
        dir="ltr"
        autoComplete="off"
        className={field}
        {...more}
      />
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <form
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(e) => void send(e)}
        className="flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <h2 id={titleId} className="text-lg font-semibold text-foreground">
          {!dataset ? t("new") : part === "details" ? t("editTitle") : t("sourceTitle", { name: dataset.name })}
        </h2>
        {details && (
          <label className="flex flex-col gap-1 text-sm text-foreground">
            {t("name")}
            <input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={busy} className={field} />
          </label>
        )}
        {!dataset && (
          <label className="flex flex-col gap-1 text-sm text-foreground">
            {t("kind")}
            <select value={kind} onChange={(e) => setKind(e.target.value as DatasetKind)} disabled={busy} className={`${field} cursor-pointer`}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        {place && kind === "file" && (
          <>
            <label className="flex flex-col gap-1 text-sm text-foreground">
              {t("file")}
              <input
                type="file"
                accept=".xlsx,.csv,.json"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                disabled={busy}
                className={`${field} cursor-pointer`}
              />
              <span className="text-xs text-muted-foreground">{t("fileHint")}</span>
            </label>
            {!dataset && file?.name.toLowerCase().endsWith(".json") &&
              input("records_path", t("recordsPath"), { required: false, placeholder: "data.items", maxLength: 200 })}
          </>
        )}
        {place && kind === "url" && (
          <>
            {input("url", t("url"), { type: "url", placeholder: "https://", maxLength: 2000 })}
            {input("records_path", t("recordsPath"), { required: false, placeholder: "data.items", maxLength: 200 })}
            <p className="text-xs text-muted-foreground">{t("urlHint")}</p>
          </>
        )}
        {place && isDatabase(kind) && (
          <>
            <p className="text-xs text-muted-foreground">{t("databaseHint")}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              {input("host", t("host"), { maxLength: 253, placeholder: "db.example.com" })}
              {input("port", t("port"), { type: "number", min: 1, max: 65535, required: false, placeholder: PORTS[kind] })}
              {input("database", t("database"), { maxLength: 128 })}
              {input("table", t("table"), { maxLength: 128, placeholder: kind === "postgres" ? "public.orders" : "orders" })}
              {input("username", t("username"), { maxLength: 128 })}
              {input("password", t("password"), { type: "password", maxLength: 500, autoComplete: "new-password" })}
            </div>
            <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
              <input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} disabled={busy} className="mt-1 cursor-pointer" />
              <span>
                {t("verify")}
                <span className="block text-xs text-muted-foreground">{t("verifyHint")}</span>
              </span>
            </label>
          </>
        )}
        {details && (
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm text-foreground">{t("roles")}</legend>
            <p className="text-xs text-muted-foreground">{t("rolesHint")}</p>
            {rolesFailed && <p role="alert" className="text-sm text-destructive">{t("rolesFailed")}</p>}
            {roles?.map((role) => (
              <label key={role.id} className="flex w-fit cursor-pointer items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={roleIds.includes(role.id)}
                  onChange={(e) => setRoleIds(e.target.checked ? [...roleIds, role.id] : roleIds.filter((id) => id !== role.id))}
                  disabled={busy}
                  className="cursor-pointer"
                />
                {role.name}
              </label>
            ))}
          </fieldset>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={button}>
            {tc("cancel")}
          </button>
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t(place ? "reading" : "saving") : tc("save")}
          </button>
        </div>
      </form>
    </div>
  );
}
