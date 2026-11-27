"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, X } from "lucide-react";
import Table from "@/components/table/table";
import { RecordHistory } from "@/components/audit/record-history";
import { RoleService } from "@/services/role/role";
import {
  showErrorToast,
  showSuccessToast,
  showConfirmToast,
  showLoadingToast,
  showLoadingSuccess,
  showLoadingError,
} from "@/utils/toaster/toaster";
import { useTranslations } from "next-intl";
import type {
  PermissionCreate,
  PermissionRead,
  RoleCreate,
  RoleRead,
  RoleSummary,
} from "@/dto/role/role";
import { LoadingLabel } from "@/components/loading/loading-label";

const roleService = new RoleService();

type Tab = "roles" | "permissions";

const EMPTY_ROLE: RoleCreate = {
  name: "",
  is_system: false,
  permission_ids: [],
};

const EMPTY_PERMISSION: PermissionCreate = {
  resource: "",
  action: "",
};

export default function RolesPage() {
  const t = useTranslations("roles");
  const tc = useTranslations("common");
  const [tab, setTab] = useState<Tab>("roles");

  const ROLE_COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "name", name: t("columns.name"), type: "text" },
    { key: "is_system", name: t("columns.isSystem"), type: "boolean" },
  ];

  const PERMISSION_COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "resource", name: t("columns.resource"), type: "text" },
    { key: "action", name: t("columns.action"), type: "text" },
  ];

  // -------- Roles state --------
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [roleTotal, setRoleTotal] = useState(0);
  const [roleLoading, setRoleLoading] = useState(false);
  const [rolePage, setRolePage] = useState(1);
  const [rolePerPage, setRolePerPage] = useState(10);

  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [createRoleForm, setCreateRoleForm] = useState<RoleCreate>(EMPTY_ROLE);
  const [creatingRole, setCreatingRole] = useState(false);

  const [editRoleOpen, setEditRoleOpen] = useState(false);
  const [editRoleId, setEditRoleId] = useState<number | null>(null);
  const [editRoleName, setEditRoleName] = useState("");
  const [editRolePerms, setEditRolePerms] = useState<number[]>([]);
  const [editRoleLoading, setEditRoleLoading] = useState(false);
  const [savingRole, setSavingRole] = useState(false);

  // -------- Permissions state --------
  const [permissions, setPermissions] = useState<PermissionRead[]>([]);
  const [permLoading, setPermLoading] = useState(false);
  const [permPage, setPermPage] = useState(1);
  const [permPerPage, setPermPerPage] = useState(10);

  const [createPermOpen, setCreatePermOpen] = useState(false);
  const [createPermForm, setCreatePermForm] =
    useState<PermissionCreate>(EMPTY_PERMISSION);
  const [creatingPerm, setCreatingPerm] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // -------- Fetchers --------
  const fetchRoles = useCallback(async () => {
    setRoleLoading(true);
    try {
      const res = await roleService.list({
        limit: rolePerPage,
        offset: (rolePage - 1) * rolePerPage,
      });
      setRoles(res.items);
      setRoleTotal(res.total);
    } catch {
      showErrorToast(t("loadRolesFailed"));
    } finally {
      setRoleLoading(false);
    }
  }, [rolePage, rolePerPage, t]);

  const fetchPermissions = useCallback(async () => {
    setPermLoading(true);
    try {
      const res = await roleService.listPermissions();
      setPermissions(res);
    } catch {
      showErrorToast(t("loadPermissionsFailed"));
    } finally {
      setPermLoading(false);
    }
  }, [t]);

  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  useEffect(() => {
    fetchPermissions();
  }, [fetchPermissions]);

  // -------- Role handlers --------
  async function handleCreateRole() {
    if (!createRoleForm.name.trim()) {
      showErrorToast(t("nameRequired"));
      return;
    }
    setCreatingRole(true);
    try {
      await roleService.create(createRoleForm);
      showSuccessToast(t("roleCreated"));
      setCreateRoleOpen(false);
      setCreateRoleForm(EMPTY_ROLE);
      fetchRoles();
    } catch {
      showErrorToast(t("roleCreateFailed"));
    } finally {
      setCreatingRole(false);
    }
  }

  async function openEditRole(id: number) {
    setEditRoleId(id);
    setEditRoleOpen(true);
    setEditRoleLoading(true);
    try {
      const role = await roleService.getById(id);
      setEditRoleName(role.name);
      setEditRolePerms(role.permissions.map((p) => p.id));
    } catch {
      showErrorToast(t("roleLoadFailed"));
      setEditRoleOpen(false);
      setEditRoleId(null);
    } finally {
      setEditRoleLoading(false);
    }
  }

  async function handleSaveRole() {
    if (editRoleId === null) return;
    if (!editRoleName.trim()) {
      showErrorToast(t("nameRequired"));
      return;
    }
    setSavingRole(true);
    try {
      const current = await roleService.getById(editRoleId);
      if (current.name !== editRoleName) {
        await roleService.update(editRoleId, { name: editRoleName });
      }
      const currentIds = current.permissions.map((p) => p.id).sort();
      const nextIds = [...editRolePerms].sort();
      const changed =
        currentIds.length !== nextIds.length ||
        currentIds.some((v, i) => v !== nextIds[i]);
      if (changed) {
        await roleService.replacePermissions(editRoleId, {
          permission_ids: editRolePerms,
        });
      }
      showSuccessToast(t("roleUpdated"));
      setEditRoleOpen(false);
      setEditRoleId(null);
      fetchRoles();
    } catch {
      showErrorToast(t("roleUpdateFailed"));
    } finally {
      setSavingRole(false);
    }
  }

  function confirmDeleteRole(id: number, row: RoleSummary) {
    if (row.is_system) {
      showErrorToast(t("systemNotDeletable"));
      return;
    }
    showConfirmToast({
      title: t("deleteRoleTitle"),
      message: t("deleteRoleBody", { name: row.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await roleService.remove(id);
          showLoadingSuccess(toastId, t("roleDeleted"));
          fetchRoles();
        } catch {
          showLoadingError(toastId, t("roleDeleteFailed"));
        }
      },
    });
  }

  // -------- Permission handlers --------
  async function handleCreatePermission() {
    if (!createPermForm.resource.trim() || !createPermForm.action.trim()) {
      showErrorToast(t("permissionFieldsRequired"));
      return;
    }
    setCreatingPerm(true);
    try {
      await roleService.createPermission(createPermForm);
      showSuccessToast(t("permissionCreated"));
      setCreatePermOpen(false);
      setCreatePermForm(EMPTY_PERMISSION);
      fetchPermissions();
    } catch {
      showErrorToast(t("permissionCreateFailed"));
    } finally {
      setCreatingPerm(false);
    }
  }

  function confirmDeletePermission(id: number, row: PermissionRead) {
    showConfirmToast({
      title: t("deletePermissionTitle"),
      message: t("deletePermissionBody", { permission: `${row.resource}:${row.action}` }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await roleService.removePermissionById(id);
          showLoadingSuccess(toastId, t("permissionDeleted"));
          fetchPermissions();
        } catch {
          showLoadingError(toastId, t("permissionDeleteFailed"));
        }
      },
    });
  }

  async function handleSeedPermissions() {
    setSeeding(true);
    try {
      const res = await roleService.seedPermissions();
      showSuccessToast(t("seedDone", { created: res.created.length, existing: res.existing }));
      fetchPermissions();
    } catch {
      showErrorToast(t("seedFailed"));
    } finally {
      setSeeding(false);
    }
  }

  // -------- Derived --------
  const roleTotalPages = Math.max(1, Math.ceil(roleTotal / rolePerPage));
  const roleTableData = roles.map((r) => ({
    ...r,
    // is_system: r.is_system ? "Yes" : "No",
  }));

  const permTotal = permissions.length;
  const permTotalPages = Math.max(1, Math.ceil(permTotal / permPerPage));
  const permTableData = useMemo(() => {
    const start = (permPage - 1) * permPerPage;
    return permissions.slice(start, start + permPerPage);
  }, [permissions, permPage, permPerPage]);

  const groupedPermissions = useMemo(() => {
    const map = new Map<string, PermissionRead[]>();
    for (const p of permissions) {
      const list = map.get(p.resource) ?? [];
      list.push(p);
      map.set(p.resource, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [permissions]);

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6">
      <div className="mb-4 flex gap-2 border-b border-border">
        <TabButton active={tab === "roles"} onClick={() => setTab("roles")}>
          {t("roles")}
        </TabButton>
        <TabButton
          active={tab === "permissions"}
          onClick={() => setTab("permissions")}
        >
          {t("permissions")}
        </TabButton>
      </div>

      {tab === "roles" && (
        <Table
          name={t("roles")}
          columns={ROLE_COLUMNS}
          data={roleTableData}
          loading={roleLoading}
          query=""
          base="roles"
          addNew={() => {
            setCreateRoleForm(EMPTY_ROLE);
            setCreateRoleOpen(true);
          }}
          addNewPermission="roles:create"
          buttonName={t("addRole")}
          actions={[
            { name: "edit", onClick: (id) => openEditRole(id), permission: "roles:update" },
            { name: "delete", onClick: (id, row) => confirmDeleteRole(id, row as RoleSummary), permission: "roles:delete" },
          ]}
          pagination={{
            currentPage: rolePage,
            setCurrentPage: setRolePage,
            totalPages: roleTotalPages,
            hasNextPage: rolePage < roleTotalPages,
            itemsPerPage: rolePerPage,
            setItemsPerPage: (n) => {
              setRolePerPage(n);
              setRolePage(1);
            },
          }}
        />
      )}

      {tab === "permissions" && (
        <div>
          {/* <div className="mb-3 flex justify-end">
            <button
              onClick={handleSeedPermissions}
              disabled={seeding}
              className="px-4 py-2 rounded border border-border text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {seeding ? "Seeding..." : "Seed defaults"}
            </button>
          </div> */}
          <Table
            name={t("permissions")}
            columns={PERMISSION_COLUMNS}
            data={permTableData}
            loading={permLoading}
            query=""
            base="permissions"
            // The catalogue is read-only: every endpoint checks a permission
            // name written in the code (cx-api modules/roles/permissions.py),
            // so a permission added here would do nothing, and deleting one
            // takes it off every role. New permissions come with the code
            // that checks them. Add and delete are off, not removed.
            // addNew={() => {
            //   setCreatePermForm(EMPTY_PERMISSION);
            //   setCreatePermOpen(true);
            // }}
            // addNewPermission="roles:create"
            // buttonName={t("addPermission")}
            // actions={[
            //   {
            //     name: "delete",
            //     onClick: (id, row) => confirmDeletePermission(id, row as PermissionRead),
            //     permission: "roles:delete",
            //   },
            // ]}
            pagination={{
              currentPage: permPage,
              setCurrentPage: setPermPage,
              totalPages: permTotalPages,
              hasNextPage: permPage < permTotalPages,
              itemsPerPage: permPerPage,
              setItemsPerPage: (n) => {
                setPermPerPage(n);
                setPermPage(1);
              },
            }}
          />
        </div>
      )}

      {/* Create role modal */}
      {createRoleOpen && (
        <Modal
          title={t("addRole")}
          onClose={() => setCreateRoleOpen(false)}
          wide
        >
          <div className="flex flex-col gap-4">
            <Field label={t("fields.name")}>
              <input
                type="text"
                value={createRoleForm.name}
                onChange={(e) =>
                  setCreateRoleForm({ ...createRoleForm, name: e.target.value })
                }
                className={inputCls}
              />
            </Field>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="role-is-system"
                checked={createRoleForm.is_system ?? false}
                onChange={(e) =>
                  setCreateRoleForm({
                    ...createRoleForm,
                    is_system: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-border accent-primary"
              />
              <label
                htmlFor="role-is-system"
                className="text-sm font-medium text-foreground"
              >
                {t("fields.systemRole")}
              </label>
            </div>
            <Field label={t("fields.permissions")}>
              <PermissionPicker
                groups={groupedPermissions}
                selected={createRoleForm.permission_ids ?? []}
                onChange={(ids) =>
                  setCreateRoleForm({ ...createRoleForm, permission_ids: ids })
                }
              />
            </Field>
            <ModalActions
              onCancel={() => setCreateRoleOpen(false)}
              onSubmit={handleCreateRole}
              submitting={creatingRole}
              submitLabel={tc("create")}
            />
          </div>
        </Modal>
      )}

      {/* Edit role modal */}
      {editRoleOpen && (
        <Modal
          title={t("editRole")}
          onClose={() => {
            setEditRoleOpen(false);
            setEditRoleId(null);
          }}
          wide
        >
          {editRoleLoading ? (
            <p className="text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>
          ) : (
            <div className="flex flex-col gap-4">
              <Field label={t("fields.name")}>
                <input
                  type="text"
                  value={editRoleName}
                  onChange={(e) => setEditRoleName(e.target.value)}
                  className={inputCls}
                />
              </Field>
              <Field label={t("fields.permissions")}>
                <PermissionPicker
                  groups={groupedPermissions}
                  selected={editRolePerms}
                  onChange={setEditRolePerms}
                />
              </Field>
              <ModalActions
                onCancel={() => {
                  setEditRoleOpen(false);
                  setEditRoleId(null);
                }}
                onSubmit={handleSaveRole}
                submitting={savingRole}
                submitLabel={tc("save")}
              />
              {editRoleId !== null && <RecordHistory key={editRoleId} entityType="role" entityId={editRoleId} />}
            </div>
          )}
        </Modal>
      )}

      {/* Create permission modal */}
      {createPermOpen && (
        <Modal title={t("addPermission")} onClose={() => setCreatePermOpen(false)}>
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label={t("fields.resource")}>
                <input
                  type="text"
                  value={createPermForm.resource}
                  onChange={(e) =>
                    setCreatePermForm({
                      ...createPermForm,
                      resource: e.target.value,
                    })
                  }
                  placeholder={t("fields.resourcePlaceholder")}
                  className={inputCls}
                />
              </Field>
              <Field label={t("fields.action")}>
                <input
                  type="text"
                  value={createPermForm.action}
                  onChange={(e) =>
                    setCreatePermForm({
                      ...createPermForm,
                      action: e.target.value,
                    })
                  }
                  placeholder={t("fields.actionPlaceholder")}
                  className={inputCls}
                />
              </Field>
            </div>
            <ModalActions
              onCancel={() => setCreatePermOpen(false)}
              onSubmit={handleCreatePermission}
              submitting={creatingPerm}
              submitLabel={tc("create")}
            />
          </div>
        </Modal>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
        active
          ? "border-primary text-primary"
          : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function PermissionPicker({
  groups,
  selected,
  onChange,
}: {
  groups: [string, PermissionRead[]][];
  selected: number[];
  onChange: (ids: number[]) => void;
}) {
  const t = useTranslations("roles");
  const selectedSet = new Set(selected);

  function toggle(id: number) {
    if (selectedSet.has(id)) {
      onChange(selected.filter((x) => x !== id));
    } else {
      onChange([...selected, id]);
    }
  }

  function toggleGroup(group: PermissionRead[]) {
    const ids = group.map((p) => p.id);
    const allSelected = ids.every((id) => selectedSet.has(id));
    if (allSelected) {
      onChange(selected.filter((x) => !ids.includes(x)));
    } else {
      const next = new Set(selected);
      ids.forEach((id) => next.add(id));
      onChange(Array.from(next));
    }
  }

  if (groups.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("noPermissions")}
      </p>
    );
  }

  return (
    <div className="max-h-64 overflow-y-auto rounded border border-border divide-y divide-border">
      {groups.map(([resource, perms]) => {
        const ids = perms.map((p) => p.id);
        const allSelected = ids.every((id) => selectedSet.has(id));
        const someSelected = ids.some((id) => selectedSet.has(id));
        return (
          <div key={resource} className="p-2">
            <label className="flex items-center gap-2 mb-1 cursor-pointer">
              <input
                type="checkbox"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = !allSelected && someSelected;
                }}
                onChange={() => toggleGroup(perms)}
                className="h-4 w-4 rounded border-border accent-primary"
              />
              <span className="font-semibold text-sm text-foreground">
                {resource}
              </span>
            </label>
            <div className="ps-6 flex flex-wrap gap-3">
              {perms.map((p) => (
                <label
                  key={p.id}
                  className="flex items-center gap-1.5 text-sm cursor-pointer text-foreground"
                >
                  <input
                    type="checkbox"
                    checked={selectedSet.has(p.id)}
                    onChange={() => toggle(p.id)}
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  {p.action}
                </label>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  const tc = useTranslations("common");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div
        className={`bg-card rounded-xl shadow-xl w-full ${
          wide ? "max-w-2xl" : "max-w-lg"
        } mx-4`}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">
            {title}
          </h2>
          <button
            onClick={onClose}
            aria-label={tc("close")}
            className="text-muted-foreground hover:text-foreground"
          >
            <X size={20} />
          </button>
        </div>
        <div className="px-6 py-5">{children}</div>
      </div>
    </div>
  );
}

function ModalActions({
  onCancel,
  onSubmit,
  submitting,
  submitLabel,
}: {
  onCancel: () => void;
  onSubmit: () => void;
  submitting: boolean;
  submitLabel: string;
}) {
  const tc = useTranslations("common");
  return (
    <div className="flex justify-end gap-2 pt-1">
      <button
        onClick={onCancel}
        disabled={submitting}
        className="px-4 py-2 rounded border border-border text-sm text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
      >
        {tc("cancel")}
      </button>
      <button
        onClick={onSubmit}
        disabled={submitting}
        className="inline-flex items-center gap-2 px-4 py-2 rounded bg-primary text-primary-foreground text-sm hover:bg-primary/90 disabled:opacity-50"
      >
        {submitting && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
        {submitting ? tc("saving") : submitLabel}
      </button>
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
      <label className="block text-sm font-medium text-foreground mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}

const inputCls =
  "w-full px-3 py-2 rounded border border-border bg-card text-foreground text-sm focus:outline-none focus:ring-1 focus:ring-ring";
