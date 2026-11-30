"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, X } from "lucide-react";
import type { CustomerCreate, CustomerRead } from "@/dto/customer/customer";
import { CustomerService } from "@/services/customer/customer";
import { HttpError } from "@/services/http";

const customerService = new CustomerService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring";

// Add or edit a customer (T2.5.4). Email is unique within the organisation.
export function CustomerFormDialog({
  customer,
  onClose,
  onSaved,
}: {
  // none: a new customer
  customer?: CustomerRead | null;
  onClose: () => void;
  onSaved: (saved: CustomerRead) => void;
}) {
  const t = useTranslations("customers");
  const tc = useTranslations("common");
  const [values, setValues] = useState<CustomerCreate>({
    first_name: customer?.first_name ?? "",
    last_name: customer?.last_name ?? "",
    email: customer?.email ?? "",
    phone: customer?.phone ?? "",
    external_id: customer?.external_id ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function set<K extends keyof CustomerCreate>(key: K, value: CustomerCreate[K]) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function save() {
    if (!values.first_name.trim() || !values.last_name.trim() || !values.email.trim()) {
      setError(t("form.required"));
      return;
    }
    setSaving(true);
    setError(null);
    const payload = { ...values, phone: values.phone || null, external_id: values.external_id || null };
    try {
      const saved = customer
        ? await customerService.update(customer.id, payload)
        : await customerService.create(payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof HttpError ? err.message : t("form.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  const field = (key: keyof CustomerCreate, label: string, type = "text") => (
    <label className="block">
      <span className="block text-sm font-medium mb-1">{label}</span>
      <input
        type={type}
        value={(values[key] as string) ?? ""}
        onChange={(e) => set(key, e.target.value)}
        className={inputCls}
      />
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div className="w-full max-w-lg rounded-xl border border-border bg-card text-foreground shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="text-lg font-semibold">{customer ? t("edit") : t("add")}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tc("close")}
            className="p-1 rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {field("first_name", t("fields.firstName"))}
          {field("last_name", t("fields.lastName"))}
          <div className="sm:col-span-2">{field("email", t("fields.email"), "email")}</div>
          {field("phone", t("fields.phone"), "tel")}
          {field("external_id", t("fields.externalId"))}
          {error && <p className="sm:col-span-2 text-sm text-destructive">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-4 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-md border border-border text-sm hover:bg-accent disabled:opacity-50"
          >
            {tc("cancel")}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm hover:bg-primary/90 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? tc("saving") : customer ? tc("save") : tc("create")}
          </button>
        </div>
      </div>
    </div>
  );
}
