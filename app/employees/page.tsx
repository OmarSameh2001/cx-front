"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, Loader2, X } from "lucide-react";
import Table from "@/components/table/table";
import { RecordHistory } from "@/components/audit/record-history";
import { UnitsMultiSelect } from "@/components/units-multi-select";
import { EmployeePicker, type PickedEmployee } from "@/components/employee-picker";
import { ImportDialog } from "@/components/import/import-dialog";
import { SendResetLink } from "@/components/employees/send-reset-link";
import { OpenTasksNotice, useOpenTasksText, type OpenTasks } from "@/components/employees/open-tasks-notice";
import { PermissionGate } from "@/components/protection/authorization";
import { LoadingLabel } from "@/components/loading/loading-label";
import { EmployeeService } from "@/services/employee/employee";
import { LookupService } from "@/services/lookup/lookup";
import type {
  EmployeeBrief,
  EmployeeCreate,
  EmployeeSummary,
  EmployeeUpdate,
} from "@/dto/employee/employee";
import type { LookupResult } from "@/dto/lookup/lookup";
import {
  showConfirmToast,
  showSuccessToast,
  showErrorToast,
  showLoadingToast,
  showLoadingSuccess,
  showLoadingError,
} from "@/utils/toaster/toaster";
import { useTranslations } from "next-intl";
import { HttpError } from "@/services/http";

const employeeService = new EmployeeService();
const lookupService = new LookupService();

const EMPTY_CREATE: EmployeeCreate = {
  first_name: "",
  last_name: "",
  username: "",
  email: "",
  password: "",
  is_active: true,
  role_id: null,
  unit_id: null,
  manager_id: null,
};

export default function EmployeesPage() {
  const t = useTranslations("employees");
  const tc = useTranslations("common");
  const COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "first_name", name: t("columns.firstName"), type: "text" },
    { key: "last_name", name: t("columns.lastName"), type: "text" },
    { key: "username", name: t("columns.username"), type: "text" },
    { key: "email", name: t("columns.email"), type: "text" },
    { key: "role_display", name: t("columns.role"), type: "text" },
    { key: "unit_display", name: t("columns.unit"), type: "text" },
    { key: "manager_display", name: t("columns.manager"), type: "text" },
    { key: "is_active", name: t("columns.status"), type: "boolean" },
  ];
  const [employees, setEmployees] = useState<EmployeeSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  const [roles, setRoles] = useState<LookupResult[]>([]);
  const [units, setUnits] = useState<LookupResult[]>([]);
  const [lookupsLoaded, setLookupsLoaded] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<EmployeeCreate>(EMPTY_CREATE);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EmployeeUpdate>({});
  const [updating, setUpdating] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // workflow tasks this change would leave behind (E5)
  const [openTasks, setOpenTasks] = useState<OpenTasks | null>(null);
  const openTasksText = useOpenTasksText();

  const [assignUnitsOpen, setAssignUnitsOpen] = useState(false);
  const [assignUnitsEmployee, setAssignUnitsEmployee] = useState<EmployeeSummary | null>(null);
  const [assignUnitsSelected, setAssignUnitsSelected] = useState<LookupResult[]>([]);
  const [assignUnitsSaving, setAssignUnitsSaving] = useState(false);

  // the manager picked in the create or edit form (T2.5.3)
  const [manager, setManager] = useState<PickedEmployee | null>(null);
  const [importOpen, setImportOpen] = useState(false);


  const fetchEmployees = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await employeeService.list({
        limit: itemsPerPage,
        offset: (currentPage - 1) * itemsPerPage,
      });
      setEmployees(res.items);
      setTotal(res.total);
    } catch {
      setError(t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [currentPage, itemsPerPage, t]);

  const ensureLookups = useCallback(async () => {
    if (lookupsLoaded) return;
    try {
      const [rolesRes, unitsRes] = await Promise.all([
        lookupService.roles(),
        // only the units an employee can be put in: the API refuses the others
        lookupService.units(undefined, 100, undefined, "assignable"),
      ]);
      setRoles(rolesRes);
      setUnits(unitsRes);
      setLookupsLoaded(true);
    } catch {
      // non-critical; form selects will just be empty
    }
  }, [lookupsLoaded]);

  useEffect(() => {
    fetchEmployees();
  }, [fetchEmployees]);

  async function handleCreate() {
    setCreating(true);
    setCreateError(null);
    try {
      await employeeService.create({ ...createForm, manager_id: manager?.id ?? null });
      setCreateOpen(false);
      setCreateForm(EMPTY_CREATE);
      fetchEmployees();
    } catch (err) {
      setCreateError(err instanceof HttpError ? err.message : t("createFailed"));
    } finally {
      setCreating(false);
    }
  }

  function openEdit(id: number, row: EmployeeSummary) {
    setEditId(id);
    setEditForm({
      first_name: row.first_name,
      last_name: row.last_name,
      username: row.username,
      email: row.email,
      is_active: row.is_active,
      role_id: row.role_id ?? null,
      unit_id: row.unit_id ?? null,
    });
    setManager(row.manager_id ? { id: row.manager_id, name: row.manager_name ?? `#${row.manager_id}` } : null);
    setEditOpen(true);
    setEditError(null);
    setOpenTasks(null);
    ensureLookups();
  }

  async function handleUpdate() {
    if (editId === null) return;
    const before = employees.find((e) => e.id === editId);
    const deactivated = !!before?.is_active && editForm.is_active === false;
    const moved = !!before && (editForm.role_id !== (before.role_id ?? null) || editForm.unit_id !== (before.unit_id ?? null));
    setOpenTasks(null);
    if (deactivated || moved) {
      setUpdating(true);
      // not knowing how many there are doesn't stop the change
      const count = await employeeService.openTasks(editId).catch(() => 0);
      setUpdating(false);
      if (count > 0) {
        const waiting: OpenTasks = { count, deactivated, name: `${before.first_name} ${before.last_name}` };
        setOpenTasks(waiting);
        showConfirmToast({
          title: t("openTasks.title"),
          message: openTasksText(waiting),
          confirmText: t("openTasks.confirm"),
          cancelText: tc("cancel"),
          onConfirm: () => void saveUpdate(),
        });
        return;
      }
    }
    await saveUpdate();
  }

  async function saveUpdate() {
    if (editId === null) return;
    setUpdating(true);
    setEditError(null);
    try {
      await employeeService.update(editId, { ...editForm, manager_id: manager?.id ?? null });
      setEditOpen(false);
      fetchEmployees();
    } catch (err) {
      setEditError(err instanceof HttpError ? err.message : t("updateFailed"));
    } finally {
      setUpdating(false);
    }
  }

  async function openAssignUnits(employee: EmployeeSummary) {
    setAssignUnitsEmployee(employee);
    setAssignUnitsOpen(true);
    try {
      const allUnits = await lookupService.units();
      const assignedSet = new Set(employee.assigned_units);
      const excluded = employee.unit_id ?? -1;
      setAssignUnitsSelected(
        allUnits.filter((u) => assignedSet.has(u.id) && u.id !== excluded)
      );
    } catch {
      setAssignUnitsSelected([]);
    }
  }

  async function handleSaveAssignedUnits() {
    if (!assignUnitsEmployee) return;
    setAssignUnitsSaving(true);
    try {
      await employeeService.update(assignUnitsEmployee.id, {
        assigned_units: assignUnitsSelected.map((u) => u.id),
      });
      setEmployees((prev) =>
        prev.map((e) =>
          e.id === assignUnitsEmployee.id
            ? { ...e, assigned_units: assignUnitsSelected.map((u) => u.id) }
            : e
        )
      );
      setAssignUnitsOpen(false);
      showSuccessToast(t("unitsUpdated"));
    } catch {
      showErrorToast(t("unitsUpdateFailed"));
    } finally {
      setAssignUnitsSaving(false);
    }
  }

  function handleDelete(id: number) {
    showConfirmToast({
      title: t("deleteTitle"),
      message: t("deleteBody"),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        // the toast turns into the result, so a slow delete never looks ignored
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await employeeService.remove(id);
          showLoadingSuccess(toastId, t("deleted"));
          fetchEmployees();
        } catch {
          showLoadingError(toastId, t("deleteFailed"));
        }
      },
    });
  }

  const totalPages = Math.max(1, Math.ceil(total / itemsPerPage));
  const hasNextPage = currentPage < totalPages;

  const tableRows = useMemo(
    () =>
      employees.map((e) => ({
        ...e,
        role_display: e.role_id ? `${e.role_name ?? "—"}` : "—",
        unit_display: e.unit_id ? `${e.unit_name ?? "—"}` : "—",
        manager_display: e.manager_name ?? "—",
      })),
    [employees]
  );

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6">
      {error && <p className="mb-4 text-red-600 text-sm">{error}</p>}

      <Table
        name={t("title")}
        columns={COLUMNS}
        data={tableRows}
        loading={loading}
        query=""
        base="employees"
        addNew={() => {
          setCreateForm(EMPTY_CREATE);
          setManager(null);
          setCreateError(null);
          setCreateOpen(true);
          ensureLookups();
        }}
        addNewPermission="employees:create"
        buttonName={t("add")}
        headerActions={
          <PermissionGate permission="employees:create">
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
          { name: "edit", onClick: (id, row) => openEdit(id, row as EmployeeSummary), permission: "employees:update" },
          { name: "select", onClick: (_id, row) => openAssignUnits(row as EmployeeSummary), permission: "employees:update" },
          { name: "delete", onClick: (id) => handleDelete(id), permission: "employees:delete" },
        ]}
        pagination={{
          currentPage,
          setCurrentPage,
          totalPages,
          hasNextPage,
          itemsPerPage,
          setItemsPerPage: (n) => {
            setItemsPerPage(n);
            setCurrentPage(1);
          },
        }}
      />

      {/* Create modal */}
      {createOpen && (
        <Modal title={t("add")} onClose={() => setCreateOpen(false)}>
          <EmployeeForm
            values={createForm}
            onChange={setCreateForm}
            roles={roles}
            units={units}
            manager={manager}
            onManagerChange={setManager}
            showPassword
            error={createError}
            submitting={creating}
            onSubmit={handleCreate}
            onCancel={() => setCreateOpen(false)}
            submitLabel={tc("create")}
          />
        </Modal>
      )}

      {/* Edit modal */}
      {editOpen && (
        <Modal title={t("edit")} onClose={() => setEditOpen(false)}>
          <EmployeeForm
            values={editForm}
            onChange={setEditForm}
            roles={roles}
            units={units}
            manager={manager}
            onManagerChange={setManager}
            editingId={editId}
            showPassword={false}
            notice={openTasks && <OpenTasksNotice tasks={openTasks} />}
            error={editError}
            submitting={updating}
            onSubmit={handleUpdate}
            onCancel={() => setEditOpen(false)}
            submitLabel={tc("save")}
          />
          {editId !== null && (
            <div className="mt-4 space-y-4">
              <SendResetLink key={`reset-${editId}`} employeeId={editId} email={editForm.email ?? ""} />
              <ReportingLine key={`line-${editId}`} employeeId={editId} />
              <RecordHistory key={editId} entityType="employee" entityId={editId} />
            </div>
          )}
        </Modal>
      )}

      {importOpen && (
        <ImportDialog kind="employees" onClose={() => setImportOpen(false)} onImported={fetchEmployees} />
      )}

      {/* Assign units modal */}
      {assignUnitsOpen && assignUnitsEmployee && (
        <Modal
          title={t("assignUnitsTitle", { name: `${assignUnitsEmployee.first_name} ${assignUnitsEmployee.last_name}` })}
          onClose={() => setAssignUnitsOpen(false)}
        >
          <div className="space-y-4 px-6 pb-6 pt-2">
            <p className="text-sm text-muted-foreground">
              {t("assignUnitsHint")}
            </p>
            <UnitsMultiSelect
              value={assignUnitsSelected}
              onChange={setAssignUnitsSelected}
              excludeIds={assignUnitsEmployee.unit_id ? [assignUnitsEmployee.unit_id] : []}
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setAssignUnitsOpen(false)}
                disabled={assignUnitsSaving}
                className="px-4 py-2 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {tc("cancel")}
              </button>
              <button
                onClick={handleSaveAssignedUnits}
                disabled={assignUnitsSaving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded bg-blue-700 text-white text-sm hover:bg-blue-800 disabled:opacity-50"
              >
                {assignUnitsSaving && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
                {assignUnitsSaving ? tc("saving") : tc("save")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// Who the employee reports to, up the line, and who reports to them (T2.5.3).
function ReportingLine({ employeeId }: { employeeId: number }) {
  const t = useTranslations("employees.reporting");
  const [chain, setChain] = useState<EmployeeBrief[] | null>(null);
  const [reports, setReports] = useState<EmployeeBrief[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([employeeService.chain(employeeId), employeeService.reports(employeeId)])
      .then(([c, r]) => {
        if (!cancelled) {
          setChain(c);
          setReports(r);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  const name = (e: EmployeeBrief) => `${e.first_name} ${e.last_name}`;
  return (
    <div className="rounded-md border border-border p-3 text-sm space-y-2">
      <h3 className="font-semibold text-foreground">{t("title")}</h3>
      {failed ? (
        <p className="text-destructive">{t("failed")}</p>
      ) : chain === null || reports === null ? (
        <LoadingLabel label={t("loading")} />
      ) : (
        <>
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">{t("chain")}: </span>
            {chain.length ? chain.map(name).join(" → ") : t("none")}
          </p>
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">{t("reports", { count: reports.length })}: </span>
            {reports.length ? reports.map(name).join(", ") : t("none")}
          </p>
        </>
      )}
    </div>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const tc = useTranslations("common");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg mx-4">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100">
            {title}
          </h2>
          <button
            onClick={onClose}
            aria-label={tc("close")}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
          >
            <X size={20} />
          </button>
        </div>
        <div className="px-6 py-5">{children}</div>
      </div>
    </div>
  );
}

type FormValues = EmployeeCreate | EmployeeUpdate;

function EmployeeForm({
  values,
  onChange,
  roles,
  units,
  manager,
  onManagerChange,
  editingId,
  showPassword,
  notice,
  error,
  submitting,
  onSubmit,
  onCancel,
  submitLabel,
}: {
  values: FormValues;
  onChange: (v: any) => void;
  roles: LookupResult[];
  units: LookupResult[];
  manager: PickedEmployee | null;
  onManagerChange: (m: PickedEmployee | null) => void;
  editingId?: number | null;
  showPassword: boolean;
  notice?: React.ReactNode;
  error: string | null;
  submitting: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  submitLabel: string;
}) {
  const t = useTranslations("employees.fields");
  const tc = useTranslations("common");
  function set(field: string, value: unknown) {
    onChange({ ...values, [field]: value });
  }

  const v = values as Record<string, any>;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label={t("firstName")}>
          <input
            type="text"
            value={v.first_name ?? ""}
            onChange={(e) => set("first_name", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label={t("lastName")}>
          <input
            type="text"
            value={v.last_name ?? ""}
            onChange={(e) => set("last_name", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label={t("username")}>
          <input
            type="text"
            value={v.username ?? ""}
            onChange={(e) => set("username", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label={t("email")}>
          <input
            type="email"
            value={v.email ?? ""}
            onChange={(e) => set("email", e.target.value)}
            className={inputCls}
          />
        </Field>
        {showPassword && (
          <Field label={t("password")} className="sm:col-span-2">
            <input
              type="password"
              value={v.password ?? ""}
              onChange={(e) => set("password", e.target.value)}
              className={inputCls}
            />
          </Field>
        )}
        <Field label={t("role")}>
          <select
            value={v.role_id ?? ""}
            onChange={(e) =>
              set("role_id", e.target.value ? Number(e.target.value) : null)
            }
            className={inputCls}
          >
            <option value="">{t("noRole")}</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("unit")}>
          <select
            value={v.unit_id ?? ""}
            onChange={(e) =>
              set("unit_id", e.target.value ? Number(e.target.value) : null)
            }
            className={inputCls}
          >
            <option value="">{t("noUnit")}</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-muted-foreground">{t("unitHint")}</p>
        </Field>
        <Field label={t("manager")} className="sm:col-span-2">
          <EmployeePicker
            id="emp-manager"
            value={manager}
            onChange={onManagerChange}
            excludeId={editingId}
            placeholder={t("noManager")}
          />
        </Field>
        <div className="sm:col-span-2 flex items-center gap-2">
          <input
            type="checkbox"
            id="emp-is-active"
            checked={v.is_active ?? true}
            onChange={(e) => set("is_active", e.target.checked)}
            className="h-4 w-4 rounded border-gray-300 accent-blue-600"
          />
          <label
            htmlFor="emp-is-active"
            className="text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            {t("active")}
          </label>
        </div>
      </div>

      {notice}
      {error && <p className="text-sm text-red-500">{error}</p>}

      <div className="flex justify-end gap-2 pt-1">
        <button
          onClick={onCancel}
          disabled={submitting}
          className="px-4 py-2 rounded border border-gray-300 dark:border-gray-600 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {tc("cancel")}
        </button>
        <button
          onClick={onSubmit}
          disabled={submitting}
          className="inline-flex items-center gap-2 px-4 py-2 rounded bg-blue-700 text-white text-sm hover:bg-blue-800 disabled:opacity-50"
        >
          {submitting && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
          {submitting ? tc("saving") : submitLabel}
        </button>
      </div>
    </div>
  );
}

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}

const inputCls =
  "w-full px-3 py-2 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500";
