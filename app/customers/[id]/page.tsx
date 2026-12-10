"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, Copy, Pencil } from "lucide-react";
import { LoadingLabel } from "@/components/loading/loading-label";
import { PermissionGate } from "@/components/protection/authorization";
import { CustomerFormDialog } from "@/components/customer/customer-form";
import type { CustomerAssignment, CustomerRead } from "@/dto/customer/customer";
import type { SubmissionRead } from "@/dto/submission/submission";
import { CustomerService, inviteLink } from "@/services/customer/customer";
import { usePublicOrigin } from "@/utils/form/use-public-origin";
import { HttpError } from "@/services/http";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const customerService = new CustomerService();
const PAGE = 25;

function when(at: string | null | undefined) {
  return at ? new Date(at).toLocaleString() : "—";
}

// One customer (T2.5.4): their details, their responses and the forms
// they've been asked to answer (T2.5.7).
export default function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const customerId = Number(id);
  const t = useTranslations("customers");
  const tc = useTranslations("common");
  const publicOrigin = usePublicOrigin();
  const [customer, setCustomer] = useState<CustomerRead | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // the page of responses shown, with the page it is for (loading until they match)
  const [responsesPage, setResponsesPage] = useState(0);
  const [responsesFor, setResponsesFor] = useState<{ page: number; items: SubmissionRead[]; total: number } | null>(null);
  const responses = responsesFor?.page === responsesPage ? responsesFor.items : null;
  const responsesTotal = responsesFor?.total ?? 0;
  const [assignments, setAssignments] = useState<CustomerAssignment[] | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    customerService
      .getById(customerId)
      .then((c) => !cancelled && setCustomer(c))
      .catch((err) => {
        if (!cancelled) setFailed(err instanceof HttpError && err.status === 404 ? t("notFound") : t("loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, t]);

  useEffect(() => {
    let cancelled = false;
    const page = responsesPage;
    customerService
      .responses(customerId, { limit: PAGE, offset: page * PAGE })
      .then((res) => {
        if (!cancelled) setResponsesFor({ page, items: res.items, total: res.total });
      })
      .catch(() => {
        if (!cancelled) setResponsesFor({ page, items: [], total: 0 });
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, responsesPage]);

  useEffect(() => {
    let cancelled = false;
    customerService
      .assignments(customerId, { limit: 200 })
      .then((res) => !cancelled && setAssignments(res.items))
      .catch(() => !cancelled && setAssignments([]));
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  async function copy(a: CustomerAssignment) {
    const link = inviteLink(a, publicOrigin);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showSuccessToast(tc("copied"));
    } catch {
      showErrorToast(t("copyFailed"));
    }
  }

  if (failed) {
    return (
      <div className="flex-1 min-w-0 min-h-screen p-6">
        <p className="text-destructive">{failed}</p>
        <Link href="/customers" className="inline-flex items-center gap-1 mt-4 text-sm hover:underline">
          <ArrowLeft className="h-4 w-4" /> {t("backToList")}
        </Link>
      </div>
    );
  }
  if (!customer) {
    return (
      <div className="flex-1 min-w-0 min-h-screen p-6">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }

  const pages = Math.max(1, Math.ceil(responsesTotal / PAGE));
  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 space-y-6">
      <Link href="/customers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground hover:underline">
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" /> {t("backToList")}
      </Link>

      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-card-foreground">
              {customer.first_name} {customer.last_name}
            </h1>
            <p className="text-sm text-muted-foreground">{customer.email}</p>
          </div>
          <PermissionGate permission="customers:update">
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-border text-sm hover:bg-accent"
            >
              <Pencil className="h-4 w-4" /> {tc("edit")}
            </button>
          </PermissionGate>
        </div>
        <dl className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <div>
            <dt className="text-muted-foreground">{t("fields.phone")}</dt>
            <dd>{customer.phone ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("fields.externalId")}</dt>
            <dd>{customer.external_id ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("columns.responses")}</dt>
            <dd>{customer.responses}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-xl border border-border bg-card">
        <h2 className="px-5 py-4 border-b border-border font-semibold text-card-foreground">{t("responses.title")}</h2>
        <div className="p-3 overflow-x-auto">
          {responses === null ? (
            <div className="p-4 text-center"><LoadingLabel label={tc("loading")} /></div>
          ) : responses.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">{t("responses.none")}</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-muted text-muted-foreground text-xs uppercase">
                <tr>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.form")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.status")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.score")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.about")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.submitted")}</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {responses.map((r) => (
                  <tr key={r.id} className="border-t border-border hover:bg-accent">
                    <td className="p-2 whitespace-nowrap">{r.form_name ?? `#${r.form_id}`}</td>
                    <td className="p-2 whitespace-nowrap">{t(`responses.statuses.${r.status}`)}</td>
                    <td className="p-2 whitespace-nowrap">{r.score ?? "—"}</td>
                    <td className="p-2 whitespace-nowrap">
                      {[r.subject_employee_name, r.subject_unit_name].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="p-2 whitespace-nowrap">{when(r.submitted_at)}</td>
                    <td className="p-2 whitespace-nowrap text-end">
                      <Link href={`/submissions/${r.id}`} className="text-sm hover:underline">{tc("view")}</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border text-sm">
            <button
              type="button"
              disabled={responsesPage === 0}
              onClick={() => setResponsesPage((p) => p - 1)}
              className="px-3 py-1 rounded-md border border-border hover:bg-accent disabled:opacity-50"
            >
              {tc("previous")}
            </button>
            <span className="text-muted-foreground">{responsesPage + 1} / {pages}</span>
            <button
              type="button"
              disabled={responsesPage + 1 >= pages}
              onClick={() => setResponsesPage((p) => p + 1)}
              className="px-3 py-1 rounded-md border border-border hover:bg-accent disabled:opacity-50"
            >
              {tc("next")}
            </button>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-card">
        <h2 className="px-5 py-4 border-b border-border font-semibold text-card-foreground">{t("assigned.title")}</h2>
        <div className="p-3 overflow-x-auto">
          {assignments === null ? (
            <div className="p-4 text-center"><LoadingLabel label={tc("loading")} /></div>
          ) : assignments.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">{t("assigned.none")}</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-muted text-muted-foreground text-xs uppercase">
                <tr>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.form")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("responses.status")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("assigned.due")}</th>
                  <th className="p-2 text-start whitespace-nowrap">{t("assigned.answered")}</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {assignments.map((a) => (
                  <tr key={a.id} className="border-t border-border hover:bg-accent">
                    <td className="p-2 whitespace-nowrap">{a.form_name ?? `#${a.form_id}`}</td>
                    <td className="p-2 whitespace-nowrap">{t(`assigned.statuses.${a.status}`)}</td>
                    <td className="p-2 whitespace-nowrap">{when(a.due_at)}</td>
                    <td className="p-2 whitespace-nowrap">{when(a.answered_at)}</td>
                    <td className="p-2 whitespace-nowrap text-end">
                      {a.invite_token && a.status !== "answered" && (
                        <button
                          type="button"
                          onClick={() => copy(a)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border hover:bg-accent"
                        >
                          <Copy className="h-3.5 w-3.5" /> {t("assigned.copyLink")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {editing && (
        <CustomerFormDialog
          customer={customer}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setCustomer(saved);
            setEditing(false);
            showSuccessToast(t("updated"));
          }}
        />
      )}
    </div>
  );
}
