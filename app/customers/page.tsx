"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { FileSpreadsheet, Search } from "lucide-react";
import Table from "@/components/table/table";
import { PermissionGate } from "@/components/protection/authorization";
import { ImportDialog } from "@/components/import/import-dialog";
import { CustomerFormDialog } from "@/components/customer/customer-form";
import type { CustomerRead, CustomerSummary } from "@/dto/customer/customer";
import { CustomerService } from "@/services/customer/customer";
import { HttpError } from "@/services/http";
import {
  showConfirmToast,
  showLoadingError,
  showLoadingSuccess,
  showLoadingToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";

const customerService = new CustomerService();

// Customers (T2.5.4): list, search, add, edit, import and open one.
export default function CustomersPage() {
  const t = useTranslations("customers");
  const tc = useTranslations("common");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  // bumped after a change, to load the page again
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [editing, setEditing] = useState<CustomerRead | null | undefined>(undefined);
  const [importOpen, setImportOpen] = useState(false);

  // search as the user types, without a request per key
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // what was loaded and for which request; loading until it matches the current one
  const requestKey = `${query}|${page}|${perPage}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; items: CustomerSummary[]; total: number } | null>(null);
  const loading = loaded?.key !== requestKey;
  const rows = useMemo(() => loaded?.items ?? [], [loaded]);
  const total = loaded?.total ?? 0;
  const fetchRows = () => setReload((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    const key = requestKey;
    customerService
      .list({ search: query || undefined, limit: perPage, offset: (page - 1) * perPage })
      .then((res) => {
        if (cancelled) return;
        setError(null);
        setLoaded({ key, items: res.items, total: res.total });
      })
      .catch(() => {
        if (cancelled) return;
        setError(t("loadFailed"));
        setLoaded({ key, items: [], total: 0 });
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, query, page, perPage, t]);

  function remove(id: number) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody"),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await customerService.remove(id);
          showLoadingSuccess(toastId, t("deleted"));
          fetchRows();
        } catch (err) {
          showLoadingError(toastId, err instanceof HttpError ? err.message : t("deleteFailed"));
        }
      },
    });
  }

  async function openEdit(id: number) {
    try {
      setEditing(await customerService.getById(id));
    } catch {
      setError(t("loadFailed"));
    }
  }

  const columns = [
    { key: "id", name: "#", type: "text" },
    { key: "name", name: t("columns.name"), type: "text" },
    { key: "email", name: t("columns.email"), type: "text" },
    { key: "phone_display", name: t("columns.phone"), type: "text" },
    { key: "responses", name: t("columns.responses"), type: "text" },
    { key: "last_display", name: t("columns.lastResponse"), type: "text" },
  ];
  const data = useMemo(
    () =>
      rows.map((c) => ({
        ...c,
        name: `${c.first_name} ${c.last_name}`,
        phone_display: c.phone ?? "—",
        last_display: c.last_response_at ? new Date(c.last_response_at).toLocaleDateString() : "—",
      })),
    [rows]
  );
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 space-y-4">
      <div className="relative max-w-md">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className="w-full ps-9 pe-3 py-2 rounded-md border border-border bg-background text-sm text-foreground"
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}

      <Table
        name={t("title")}
        columns={columns}
        data={data}
        loading={loading}
        query=""
        base="customers"
        addNew={() => setEditing(null)}
        addNewPermission="customers:create"
        buttonName={t("add")}
        headerActions={
          <PermissionGate permission="customers:create">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded border border-border text-foreground hover:bg-accent"
            >
              <FileSpreadsheet size={16} aria-hidden="true" />
              {t("import")}
            </button>
          </PermissionGate>
        }
        actions={[
          { name: "view", onClick: (id) => router.push(`/customers/${id}`), permission: "customers:read" },
          { name: "edit", onClick: (id) => openEdit(id), permission: "customers:update" },
          { name: "delete", onClick: (id) => remove(id), permission: "customers:delete" },
        ]}
        pagination={{
          currentPage: page,
          setCurrentPage: setPage,
          totalPages,
          hasNextPage: page < totalPages,
          itemsPerPage: perPage,
          setItemsPerPage: (n) => {
            setPerPage(n);
            setPage(1);
          },
        }}
      />

      {editing !== undefined && (
        <CustomerFormDialog
          customer={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            showSuccessToast(editing ? t("updated") : t("created"));
            setEditing(undefined);
            fetchRows();
          }}
        />
      )}
      {importOpen && <ImportDialog kind="customers" onClose={() => setImportOpen(false)} onImported={fetchRows} />}
    </div>
  );
}
