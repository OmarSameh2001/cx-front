"use client";

// The platform's subscription plans (platform admins only): a name and what
// the plan includes. An organisation is put on one in its own form.

import { useCallback, useEffect, useState } from "react";
import { ListPlus, Loader2, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { Plan } from "@/dto/subscription/subscription";
import { PlanService } from "@/services/subscription/plan";
import {
  showConfirmToast,
  showErrorToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const service = new PlanService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

type Editing = { id: number | null; name: string; benefits: string };

export default function PlansPanel({ onChanged }: { onChanged?: () => void }) {
  const t = useTranslations("organisation.plans");
  const tc = useTranslations("common");
  const { user } = useAuth();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const isPlatform = !!user?.is_platform_admin;

  const load = useCallback(() => {
    service
      .list()
      .then(setPlans)
      .catch((e) => showErrorToast(e instanceof Error ? e.message : t("loadFailed")));
  }, [t]);
  useEffect(() => {
    if (isPlatform) load();
  }, [isPlatform, load]);

  if (!isPlatform) return null;

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) return showErrorToast(t("nameRequired"));
    setSaving(true);
    try {
      const payload = { name: editing.name.trim(), benefits: editing.benefits.trim() || null };
      if (editing.id == null) await service.create(payload);
      else await service.update(editing.id, payload);
      showSuccessToast(t("saved"));
      setEditing(null);
      load();
      onChanged?.();
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function remove(plan: Plan) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody", { name: plan.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await service.remove(plan.id);
          showLoadingSuccess(toastId, t("deleted"));
          load();
          onChanged?.();
        } catch (e) {
          // e.g. organisations are still on it: the API says so
          showLoadingError(toastId, e instanceof Error ? e.message : t("deleteFailed"));
        }
      },
    });
  }

  return (
    <section data-testid="plans-panel" className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-foreground">{t("title")}</h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        {!editing && (
          <button
            type="button"
            onClick={() => setEditing({ id: null, name: "", benefits: "" })}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90"
          >
            <ListPlus className="h-4 w-4" />
            {t("new")}
          </button>
        )}
      </div>

      {editing && (
        <div className="flex flex-col gap-3 rounded-md border border-border p-4">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("name")}
            <input value={editing.name} maxLength={120} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("benefits")}
            <textarea
              dir="auto"
              rows={4}
              value={editing.benefits}
              onChange={(e) => setEditing({ ...editing, benefits: e.target.value })}
              className={`${inputCls} resize-y`}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {saving ? tc("saving") : tc("save")}
            </button>
            <button
              type="button"
              onClick={() => setEditing(null)}
              disabled={saving}
              className="px-4 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {tc("cancel")}
            </button>
          </div>
        </div>
      )}

      {plans === null && <LoadingLabel label={t("loading")} />}
      {plans && plans.length === 0 && !editing && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      {plans && plans.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {plans.map((plan) => (
            <li key={plan.id} className="flex items-center gap-2 py-2">
              <span className="flex-1 min-w-0 text-sm text-foreground break-words">
                <bdi>{plan.name}</bdi> <span className="text-muted-foreground">· {t("usedBy", { count: plan.organisations })}</span>
              </span>
              <button
                type="button"
                onClick={() => setEditing({ id: plan.id, name: plan.name, benefits: plan.benefits ?? "" })}
                aria-label={t("edit", { name: plan.name })}
                className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent"
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => remove(plan)}
                aria-label={t("delete", { name: plan.name })}
                className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
