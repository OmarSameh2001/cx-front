"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Copy, Link2, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import type { FormRead } from "@/dto/form/form";
import type { UnitLookupResult } from "@/dto/lookup/lookup";
import { FormService } from "@/services/form/form";
import { LookupService } from "@/services/lookup/lookup";
import QrCode from "@/components/qr-code";
import { EmployeePicker, type PickedEmployee } from "@/components/employee-picker";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";
import { usePublicOrigin } from "@/utils/form/use-public-origin";

const formService = new FormService();
const lookupService = new LookupService();

const inputClass =
  "px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary";

// Makes a signed prefilled link (T2.2.7) from the form's saved hidden
// fields, and who and which branch the responses are about (T2.5.1), e.g.
// a QR code at a branch desk: the values travel with the link and are
// stored with each response, and respondents can't change them.
export default function PrefillLinkPanel({ form }: { form: FormRead }) {
  const t = useTranslations("builder.prefill");
  const fields = form.settings?.hidden_fields ?? [];
  const publicOrigin = usePublicOrigin();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [employee, setEmployee] = useState<PickedEmployee | null>(null);
  const [unitId, setUnitId] = useState<number | null>(null);
  const [units, setUnits] = useState<UnitLookupResult[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    lookupService
      .units(undefined, 100)
      .then((rows) => {
        // branches first: they're what links are usually for
        if (!cancelled) setUnits([...rows].sort((a, b) => Number(b.type === "branch") - Number(a.type === "branch")));
      })
      .catch(() => !cancelled && setUnits([]));
    return () => {
      cancelled = true;
    };
  }, [open]);

  const published = !!form.current_version;

  async function create() {
    setBusy(true);
    try {
      const hidden = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ""));
      const expires = Number(days);
      const res = await formService.createPrefillLink(form.id, {
        hidden,
        expires_in_days: Number.isInteger(expires) && expires > 0 ? expires : null,
        subject_employee_id: employee?.id ?? null,
        subject_unit_id: unitId,
      });
      const base = form.public_token
        ? `${publicOrigin ?? window.location.origin}/public/form/${encodeURIComponent(form.public_token)}`
        : `${window.location.origin}/exam/${form.id}`;
      setLink(`${base}?prefill=${encodeURIComponent(res.token)}`);
      showSuccessToast(t("created"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("failed"));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showSuccessToast(t("copied"));
    } catch {
      showErrorToast(t("copyFailed"));
    }
  }

  return (
    <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-6 py-4 text-start rounded-lg hover:bg-muted/40"
      >
        <Link2 className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium text-foreground">{t("title")}</span>
        <ChevronDown className={["h-4 w-4 text-muted-foreground transition-transform", open ? "rotate-180" : ""].join(" ")} />
      </button>
      {open && (
        <div className="px-6 pb-6 flex flex-col gap-4">
          <p className="text-xs text-muted-foreground">{published ? t("hint") : t("unpublished")}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">{t("aboutEmployee")}</span>
              <EmployeePicker value={employee} onChange={setEmployee} scope="units" placeholder={t("nobody")} />
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">{t("aboutUnit")}</span>
              <select
                value={unitId ?? ""}
                onChange={(e) => setUnitId(e.target.value ? Number(e.target.value) : null)}
                className={inputClass}
              >
                <option value="">{employee ? t("employeesUnit") : t("noUnit")}</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
            {fields.map((f) => (
              <label key={f.key} className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">
                  {f.label || f.key} <span className="font-mono" dir="ltr">({f.key})</span>
                </span>
                <input
                  value={values[f.key] ?? ""}
                  maxLength={500}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  className={inputClass}
                />
              </label>
            ))}
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">{t("expiresInDays")}</span>
              <input
                type="number"
                min={1}
                max={365}
                value={days}
                onChange={(e) => setDays(e.target.value)}
                placeholder={t("noExpiry")}
                className={inputClass}
              />
            </label>
          </div>
          <button
            type="button"
            onClick={() => void create()}
            disabled={busy || !published}
            aria-busy={busy}
            className="self-start inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t("creating") : t("create")}
          </button>
          {link && (
            <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={link}
                dir="ltr"
                aria-label={t("link")}
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 px-3 py-2 rounded-md border border-border bg-background text-xs text-foreground font-mono"
              />
              <button
                type="button"
                onClick={() => void copy()}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-border bg-background text-xs font-medium text-foreground hover:bg-muted/60"
              >
                <Copy className="h-3.5 w-3.5" />
                {t("copy")}
              </button>
            </div>
            <QrCode value={link} fileName={`form-${form.id}-link-qr`} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
