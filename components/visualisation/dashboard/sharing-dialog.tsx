"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/app/_providers/auth-provider";
import { EmployeePicker } from "@/components/employee-picker";
import { LoadingLabel } from "@/components/loading/loading-label";
import { button, field, iconButton, primaryButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { Share, ShareKind, Sharing, Visibility } from "@/dto/visualisation/dashboard";
import { RoleService } from "@/services/role/role";
import { UnitService } from "@/services/unit/unit";
import { DashboardService } from "@/services/visualisation/dashboards";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const service = new DashboardService();
const roleService = new RoleService();
const unitService = new UnitService();
const MOST = 100;
const VISIBILITIES: Visibility[] = ["private", "data"];

type Names = { id: number; name: string }[];

/** All pages of a list. */
async function everyPage(read: (offset: number) => Promise<{ items: Names; total: number }>): Promise<Names> {
  const all: Names = [];
  for (;;) {
    const { items, total } = await read(all.length);
    all.push(...items.map(({ id, name }) => ({ id, name })));
    if (items.length === 0 || all.length >= total) return all;
  }
}

/** Who may open a dashboard, and who may edit it (T4.7.5). */
export function SharingDialog({ id, onDone, onClose }: { id: number; onDone: (visibility: Visibility) => void; onClose: () => void }) {
  const t = useTranslations("visualisation.sharing");
  const tc = useTranslations("common");
  const { user } = useAuth();
  const titleId = useId();
  const [times, setTimes] = useState(0);
  const [stored, setStored] = useState<Sharing | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<Visibility>("private");
  const [shares, setShares] = useState<Share[]>([]);
  const [kind, setKind] = useState<ShareKind | null>(null);
  const [choices, setChoices] = useState<Partial<Record<ShareKind, Names>>>({});
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);

  useEffect(() => {
    let cancelled = false;
    service
      .sharing(id)
      .then((read) => {
        if (cancelled) return;
        setStored(read);
        setVisibility(read.visibility);
        setShares(read.shares);
        setKind(read.kinds[0] ?? null);
      })
      .catch((e) => !cancelled && setFailed(e instanceof Error ? e.message : ""));
    return () => {
      cancelled = true;
    };
  }, [id, times]);

  const organisationId = user?.organisation_id;
  const wanted = kind !== null && kind !== "employee" && !choices[kind] ? kind : null;
  useEffect(() => {
    if (!wanted || !organisationId) return;
    let cancelled = false;
    everyPage((offset) =>
      wanted === "role" ? roleService.list({ limit: 200, offset }) : unitService.list(organisationId, { limit: 500, offset }),
    )
      .then((items) => !cancelled && setChoices((c) => ({ ...c, [wanted]: items })))
      .catch(() => !cancelled && showErrorToast(t("choicesFailed")));
    return () => {
      cancelled = true;
    };
  }, [wanted, organisationId, t]);

  const has = (k: ShareKind, i: number) => shares.some((s) => s.kind === k && s.id === i);
  const add = (k: ShareKind, i: number, name: string) => {
    if (!has(k, i) && shares.length < MOST) setShares([...shares, { kind: k, id: i, name, can_edit: false }]);
  };
  const nameOf = (s: Share) => s.name ?? t("unnamed");

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !stored) return;
    setBusy(true);
    try {
      const saved = await service.share(id, visibility, shares.map(({ kind: k, id: i, can_edit }) => ({ kind: k, id: i, can_edit })), stored.etag);
      showSuccessToast(t("saved"));
      onDone(saved.visibility);
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : tc("unknownError"));
      setBusy(false);
    }
  }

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
        <h2 id={titleId} className="text-lg font-semibold text-foreground">{t("title")}</h2>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
        {failed !== null ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-4">
            <p className="text-sm text-destructive">{failed || t("loadFailed")}</p>
            <button
              type="button"
              className={button}
              onClick={() => {
                setFailed(null);
                setTimes((n) => n + 1);
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        ) : !stored ? (
          <p className="py-4 text-center text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>
        ) : (
          <>
            <fieldset disabled={busy} className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium text-foreground">{t("who")}</legend>
              {VISIBILITIES.map((v) => (
                <label key={v} className="flex cursor-pointer items-start gap-2 rounded-md p-1 text-sm text-foreground hover:bg-accent">
                  <input type="radio" name="visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} className="mt-1 cursor-pointer" />
                  <span>
                    {t(`visibility.${v}.name`)}
                    <span className="block text-xs text-muted-foreground">{t(`visibility.${v}.hint`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <section aria-label={t("with")} className="flex flex-col gap-2">
              <h3 className="text-sm font-medium text-foreground">{t("with")}</h3>
              {shares.length === 0 && <p className="text-sm text-muted-foreground">{t("nobody")}</p>}
              <ul className="flex flex-col gap-2">
                {shares.map((s) => (
                  <li key={`${s.kind}:${s.id}`} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-sm text-foreground">
                      <bdi className="block truncate" title={nameOf(s)}>{nameOf(s)}</bdi>
                      <span className="text-xs text-muted-foreground">{t(`kinds.${s.kind}`)}</span>
                    </span>
                    <select
                      value={s.can_edit ? "edit" : "view"}
                      onChange={(e) => setShares(shares.map((o) => (o === s ? { ...s, can_edit: e.target.value === "edit" } : o)))}
                      disabled={busy}
                      aria-label={t("right", { name: nameOf(s) })}
                      className={`${field} w-auto! cursor-pointer`}
                    >
                      <option value="view">{t("view")}</option>
                      <option value="edit">{t("edit")}</option>
                    </select>
                    <button
                      type="button"
                      className={iconButton}
                      disabled={busy}
                      onClick={() => setShares(shares.filter((o) => o !== s))}
                      aria-label={t("remove", { name: nameOf(s) })}
                      title={t("remove", { name: nameOf(s) })}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              {kind === null ? (
                <p className="text-xs text-muted-foreground">{t("noKinds")}</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-[auto_1fr]">
                  <select value={kind} onChange={(e) => setKind(e.target.value as ShareKind)} disabled={busy} aria-label={t("addKind")} className={`${field} cursor-pointer`}>
                    {stored.kinds.map((k) => (
                      <option key={k} value={k}>{t(`kinds.${k}`)}</option>
                    ))}
                  </select>
                  {kind === "employee" ? (
                    <EmployeePicker id="share-with" value={null} onChange={(p) => p && add("employee", p.id, p.name)} placeholder={t("addEmployee")} scope="units" />
                  ) : (
                    <select
                      value=""
                      onChange={(e) => {
                        const chosen = choices[kind]?.find((c) => c.id === Number(e.target.value));
                        if (chosen) add(kind, chosen.id, chosen.name);
                      }}
                      disabled={busy || !choices[kind]}
                      aria-label={t(kind === "role" ? "addRole" : "addUnit")}
                      className={`${field} cursor-pointer`}
                    >
                      <option value="">{choices[kind] ? t(kind === "role" ? "addRole" : "addUnit") : tc("loading")}</option>
                      {choices[kind]?.filter((c) => !has(kind, c.id)).map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </section>
          </>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={button}>{tc("cancel")}</button>
          <button type="submit" disabled={busy || !stored} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? tc("saving") : tc("save")}
          </button>
        </div>
      </form>
    </div>
  );
}
