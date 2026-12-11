"use client";

// Connections to outside systems such as Odoo (T2.10.20). The admin gives the
// system's address and a credential; every customer response is then sent
// there (a note on the customer's contact, a lead below a score). The
// credential is stored encrypted and is never shown again: only "••••1234".

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Pencil, Plug, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import type {
  Connection,
  ConnectionInput,
  ConnectionUpdate,
  ConnectorLink,
  ConnectorProvider,
  ProviderField,
} from "@/dto/connector/connector";
import { ConnectorService } from "@/services/connector/connectors";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const service = new ConnectorService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";
const smallBtn =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-xs text-foreground hover:bg-accent disabled:opacity-50";

type Values = Record<string, string | boolean>;

function initialValues(provider: ConnectorProvider | undefined, config?: Connection["config"]): Values {
  const values: Values = {};
  for (const field of provider?.fields ?? []) {
    const current = config?.[field.name] ?? field.default;
    values[field.name] = field.kind === "boolean" ? current !== false : current == null ? "" : String(current);
  }
  return values;
}

// The settings to send: blanks left out, numbers as numbers.
function configFrom(provider: ConnectorProvider, values: Values): Record<string, string | number | boolean> {
  const config: Record<string, string | number | boolean> = {};
  for (const field of provider.fields) {
    const value = values[field.name];
    if (field.kind === "boolean") config[field.name] = value === true;
    else if (typeof value === "string" && value.trim() !== "") {
      config[field.name] = field.kind === "number" ? Number(value) : value.trim();
    }
  }
  return config;
}

export default function ConnectorsPanel() {
  const t = useTranslations("organisation.connectors");
  const tc = useTranslations("common");
  const { isAdmin, user } = useAuth();
  const allowed = isAdmin || !!user?.is_platform_admin;
  const [providers, setProviders] = useState<ConnectorProvider[]>([]);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  // null = the form is closed, "new" = adding, a number = editing that connection
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [providerKey, setProviderKey] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [values, setValues] = useState<Values>({});
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [links, setLinks] = useState<ConnectorLink[] | null>(null);

  const load = useCallback(() => {
    service
      .list()
      .then(setConnections)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [t]);

  useEffect(() => {
    if (!allowed) return;
    load();
    service
      .providers()
      .then(setProviders)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [allowed, load, t]);

  if (!allowed) return null;

  const provider = providers.find((p) => p.key === providerKey);
  // names the API sends (settings, errors, statuses): translated when known, else shown as they are
  const dynamic = t as unknown as ((key: string) => string) & { has: (key: string) => boolean };
  const word = (scope: string, key: string, fallback: string) =>
    dynamic.has(`${scope}.${key}`) ? dynamic(`${scope}.${key}`) : fallback;

  function openNew() {
    const first = providers[0];
    setEditing("new");
    setProviderKey(first?.key ?? "");
    setName("");
    setUrl("");
    setSecret("");
    setValues(initialValues(first));
  }

  function openEdit(c: Connection) {
    const p = providers.find((x) => x.key === c.provider);
    setEditing(c.id);
    setProviderKey(c.provider);
    setName(c.name);
    setUrl(c.url);
    setSecret("");
    setValues(initialValues(p, c.config));
  }

  const missing =
    !name.trim() ||
    !url.trim() ||
    (editing === "new" && !secret.trim()) ||
    !!provider?.fields.some((f) => f.required && f.kind !== "boolean" && !String(values[f.name] ?? "").trim());

  async function save() {
    if (!provider || editing === null || missing) return;
    setSaving(true);
    try {
      if (editing === "new") {
        const input: ConnectionInput = {
          provider: provider.key,
          name: name.trim(),
          url: url.trim(),
          config: configFrom(provider, values),
          secret: secret.trim(),
        };
        await service.create(input);
        showSuccessToast(t("added"));
      } else {
        const changes: ConnectionUpdate = { name: name.trim(), url: url.trim(), config: configFrom(provider, values) };
        if (secret.trim()) changes.secret = secret.trim();
        await service.update(editing, changes);
        showSuccessToast(t("saved"));
      }
      setEditing(null);
      setSecret("");
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function test(c: Connection) {
    setBusyId(c.id);
    try {
      const result = await service.test(c.id);
      if (result.ok) showSuccessToast(t("testOk"));
      else showErrorToast(t("testFailed", { reason: word("error", result.error ?? "", result.error ?? "") }));
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("testError"));
    } finally {
      setBusyId(null);
    }
  }

  async function toggle(c: Connection) {
    setBusyId(c.id);
    try {
      await service.update(c.id, { enabled: !c.enabled });
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setBusyId(null);
    }
  }

  function remove(c: Connection) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: c.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.remove(c.id);
          showLoadingSuccess(toastId, t("deleted"));
          if (openId === c.id) setOpenId(null);
          load();
        } catch (e) {
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        }
      },
    });
  }

  async function toggleLinks(c: Connection) {
    if (openId === c.id) {
      setOpenId(null);
      return;
    }
    setOpenId(c.id);
    setLinks(null);
    try {
      setLinks(await service.links(c.id));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("loadFailed"));
    }
  }

  async function retry(c: Connection, link: ConnectorLink) {
    setBusyId(c.id);
    try {
      await service.retry(c.id, link.id);
      showSuccessToast(t("retried"));
      setLinks(await service.links(c.id));
      load();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("retryFailed"));
    } finally {
      setBusyId(null);
    }
  }

  function fieldInput(field: ProviderField) {
    const label = word("field", field.name, field.name);
    if (field.kind === "boolean") {
      return (
        <label key={field.name} className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={values[field.name] === true}
            onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.checked }))}
            disabled={saving}
          />
          {label}
        </label>
      );
    }
    const hint = word("fieldHint", field.name, "");
    return (
      <label key={field.name} className="flex flex-col gap-1 text-xs text-muted-foreground">
        {label}
        <input
          dir="ltr"
          type={field.kind === "number" ? "number" : field.kind === "email" ? "email" : "text"}
          min={field.kind === "number" ? 0 : undefined}
          max={field.kind === "number" ? 100 : undefined}
          value={String(values[field.name] ?? "")}
          onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
          disabled={saving}
          className={inputCls}
        />
        {hint !== "" && <span>{hint}</span>}
      </label>
    );
  }

  return (
    <section
      aria-labelledby="connectors-title"
      className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-start gap-2">
        <div className="grow basis-40 min-w-0">
          <h2 id="connectors-title" className="text-base font-semibold text-foreground">
            {t("title")}
          </h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        {editing === null && (
          <button
            type="button"
            onClick={openNew}
            disabled={providers.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            <Plug className="h-4 w-4" aria-hidden="true" />
            {t("new")}
          </button>
        )}
      </div>

      {editing !== null && (
        <form
          className="flex flex-col gap-3 rounded-md border border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t("provider")}
              <select
                value={providerKey}
                onChange={(e) => {
                  setProviderKey(e.target.value);
                  setValues(initialValues(providers.find((p) => p.key === e.target.value)));
                }}
                disabled={saving || editing !== "new"}
                className={inputCls}
              >
                {providers.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t("name")}
              <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={saving} className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:col-span-2">
              {t("url")}
              <input
                dir="ltr"
                value={url}
                maxLength={512}
                placeholder="https://yourcompany.odoo.com"
                onChange={(e) => setUrl(e.target.value)}
                disabled={saving}
                className={inputCls}
              />
              <span>{t("urlHint")}</span>
            </label>
            {provider?.fields.map(fieldInput)}
            <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:col-span-2">
              {editing === "new" ? t("secret") : t("secretReplace")}
              <input
                dir="ltr"
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                disabled={saving}
                className={inputCls}
              />
              <span>{editing === "new" ? t("secretHint") : t("secretKeepHint")}</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={saving || missing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {saving ? tc("saving") : tc("save")}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setSecret("");
              }}
              disabled={saving}
              className="px-4 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {tc("cancel")}
            </button>
          </div>
        </form>
      )}

      {connections === null && (
        <p className="text-sm text-muted-foreground">
          <LoadingLabel label={tc("loading")} />
        </p>
      )}
      {connections && connections.length === 0 && editing === null && (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      )}
      {connections && connections.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {connections.map((c) => {
            const label = providers.find((p) => p.key === c.provider)?.label ?? c.provider;
            const busy = busyId === c.id;
            return (
              <li key={c.id} className="flex flex-col gap-2 py-3" data-testid="connection">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex-1 min-w-40 text-sm font-medium text-foreground break-all">
                    {c.name} <span className="text-xs font-normal text-muted-foreground">({label})</span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${
                      c.last_check_ok === true
                        ? "border-primary text-primary"
                        : c.last_check_ok === false
                          ? "border-destructive text-destructive"
                          : "border-border text-muted-foreground"
                    }`}
                  >
                    {c.last_check_ok === true
                      ? t("connected")
                      : c.last_check_ok === false
                        ? t("checkFailed", { reason: word("error", c.last_check_error ?? "", c.last_check_error ?? "") })
                        : t("notTested")}
                  </span>
                  {!c.enabled && (
                    <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                      {t("off")}
                    </span>
                  )}
                </div>
                <p dir="ltr" className="text-xs text-muted-foreground break-all">
                  {c.url} · {t("key")} {c.secret_masked}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("counts", { sent: c.counts.sent, pending: c.counts.pending, failed: c.counts.failed })}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => void test(c)} disabled={busy} className={smallBtn}>
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                    {busy ? t("testing") : t("test")}
                  </button>
                  <button type="button" onClick={() => void toggle(c)} disabled={busy} className={smallBtn}>
                    {c.enabled ? t("turnOff") : t("turnOn")}
                  </button>
                  <button type="button" onClick={() => openEdit(c)} disabled={editing !== null} className={smallBtn}>
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    {tc("edit")}
                  </button>
                  <button type="button" onClick={() => void toggleLinks(c)} className={smallBtn}>
                    {openId === c.id ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
                    {t("responses")}
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(c)}
                    aria-label={t("delete", { name: c.name })}
                    className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {openId === c.id && (
                  <div className="overflow-x-auto">
                    {links === null ? (
                      <p className="text-xs text-muted-foreground">
                        <LoadingLabel label={tc("loading")} />
                      </p>
                    ) : links.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t("noResponses")}</p>
                    ) : (
                      <table className="min-w-full text-xs text-foreground">
                        <thead>
                          <tr className="text-muted-foreground">
                            <th className="text-start font-medium pe-4 py-1">{t("response")}</th>
                            <th className="text-start font-medium pe-4 py-1">{tc("status")}</th>
                            <th className="text-start font-medium pe-4 py-1">{t("reason")}</th>
                            <th className="py-1" />
                          </tr>
                        </thead>
                        <tbody>
                          {links.map((l) => (
                            <tr key={l.id}>
                              <td className="pe-4 py-1 whitespace-nowrap">#{l.submission_id}</td>
                              <td className="pe-4 py-1 whitespace-nowrap">{word("status", l.status, l.status)}</td>
                              <td className="pe-4 py-1">{l.last_error ? word("error", l.last_error, l.last_error) : ""}</td>
                              <td className="py-1 text-end">
                                {l.status === "failed" && (
                                  <button type="button" onClick={() => void retry(c, l)} disabled={busy} className={smallBtn}>
                                    {tc("retry")}
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
