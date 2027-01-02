"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { X, ChevronRight, ChevronDown, Building2, Loader2, FileSpreadsheet } from "lucide-react";
import { EmployeePicker, type PickedEmployee } from "@/components/employee-picker";
import { ImportDialog } from "@/components/import/import-dialog";
import Table from "@/components/table/table";
import { OrganisationService } from "@/services/organisation/organisation";
import { RecordHistory } from "@/components/audit/record-history";
import { UnitService } from "@/services/unit/unit";
import { HttpError } from "@/services/http";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import { SignInSettingsPanel } from "@/components/auth/sign-in-settings";
import LookupListsPanel from "@/components/organisation/lookup-lists-panel";
import CustomDomainsPanel from "@/components/organisation/custom-domains-panel";
import KiosksPanel from "@/components/organisation/kiosks-panel";
import RetentionPanel from "@/components/organisation/retention-panel";
import SlackPanel from "@/components/organisation/slack-panel";
import TeamsPanel from "@/components/organisation/teams-panel";
import ConnectorsPanel from "@/components/organisation/connectors-panel";
import PlansPanel from "@/components/organisation/plans-panel";
import CalendarPanel from "@/components/organisation/calendar-panel";
import SubscriptionPanel from "@/components/organisation/subscription-panel";
import { PlanService } from "@/services/subscription/plan";
import type { Plan } from "@/dto/subscription/subscription";
import { PermissionGate } from "@/components/protection/authorization";
import LogoUpload from "@/components/file/logo-upload";
import {
  showErrorToast,
  showSuccessToast,
  showConfirmToast,
  showLoadingToast,
  showLoadingSuccess,
  showLoadingError,
} from "@/utils/toaster/toaster";
import type {
  OrganisationBranding,
  OrganisationCreate,
  OrganisationSummary,
  OrganisationUpdate,
} from "@/dto/organisation/organisation";
import { ColorSetting } from "@/components/form/theme-editor";
import { AccountGate } from "@/components/workflow/tasks/account-gate";
import { UNIT_TYPES, type UnitCreate, type UnitSummary, type UnitUpdate } from "@/dto/unit/unit";

const orgService = new OrganisationService();
const unitService = new UnitService();
const planService = new PlanService();

// ─── Organisations columns ───────────────────────────────────────────────────

const EMPTY_ORG_CREATE: OrganisationCreate = { name: "" };

// ─── Units tree helpers ──────────────────────────────────────────────────────

type UnitNode = UnitSummary & { children: UnitNode[] };

function buildTree(units: UnitSummary[]): UnitNode[] {
  const map = new Map<number, UnitNode>();
  units.forEach((u) => map.set(u.id, { ...u, children: [] }));
  const roots: UnitNode[] = [];
  units.forEach((u) => {
    if (u.parent_unit_id !== null && map.has(u.parent_unit_id)) {
      map.get(u.parent_unit_id)!.children.push(map.get(u.id)!);
    } else {
      roots.push(map.get(u.id)!);
    }
  });
  return roots;
}

// ─── Main page ───────────────────────────────────────────────────────────────

// the gate empties the page when another person signs in from another tab
export default function OrganisationPage() {
  return (
    <AccountGate>
      <OrganisationScreen />
    </AccountGate>
  );
}

function OrganisationScreen() {
  const t = useTranslations("organisation");
  const tc = useTranslations("common");
  const { permissions, isAdmin, user } = useAuth();

  const isPlatform = !!user?.is_platform_admin;
  // the plan catalogue: platform admins choose a plan for an organisation
  const [plans, setPlans] = useState<Plan[]>([]);
  const loadPlans = useCallback(() => {
    if (!isPlatform) return;
    planService.list().then(setPlans).catch(() => {});
  }, [isPlatform]);
  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const ORG_COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "name", name: t("columns.name"), type: "text" },
    { key: "industry", name: t("columns.industry"), type: "text" },
    ...(isPlatform ? [{ key: "plan", name: t("columns.plan"), type: "text" }] : []),
    { key: "subscription_end", name: t("columns.subscriptionEnd"), type: "text" },
    { key: "subscription_state", name: t("columns.subscriptionState"), type: "text" },
  ];
  const canReadOrg = isAdmin || !!permissions["organisations:read"];
  const canReadUnit = isAdmin || !!permissions["units:read"];

  // ── Org list state ────────────────────────────────────────────────────────
  const [orgs, setOrgs] = useState<OrganisationSummary[]>([]);
  const [orgTotal, setOrgTotal] = useState(0);
  const [orgLoading, setOrgLoading] = useState(false);
  const [orgPage, setOrgPage] = useState(1);
  const [orgPerPage, setOrgPerPage] = useState(10);

  const [selectedOrg, setSelectedOrg] = useState<OrganisationSummary | null>(null);

  // ── Org create/edit state ─────────────────────────────────────────────────
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [createOrgForm, setCreateOrgForm] =
    useState<OrganisationCreate>(EMPTY_ORG_CREATE);
  const [creatingOrg, setCreatingOrg] = useState(false);

  const [editOrgOpen, setEditOrgOpen] = useState(false);
  const [editOrgId, setEditOrgId] = useState<number | null>(null);
  const [editOrgForm, setEditOrgForm] = useState<OrganisationUpdate>({});
  const [editOrgLogo, setEditOrgLogo] = useState<string | null>(null);
  const [updatingOrg, setUpdatingOrg] = useState(false);

  // ── Units state ───────────────────────────────────────────────────────────
  const [units, setUnits] = useState<UnitSummary[]>([]);
  const [unitTotal, setUnitTotal] = useState(0);
  const [unitLoading, setUnitLoading] = useState(false);
  const [unitTab, setUnitTab] = useState<"tree" | "list">("tree");
  const [unitPage, setUnitPage] = useState(1);
  const [unitPerPage, setUnitPerPage] = useState(10);

  const [createUnitOpen, setCreateUnitOpen] = useState(false);
  const [createUnitForm, setCreateUnitForm] = useState<UnitCreate>({
    name: "",
    organisation_id: 0,
  });
  const [creatingUnit, setCreatingUnit] = useState(false);

  const [editUnitOpen, setEditUnitOpen] = useState(false);
  const [editUnitId, setEditUnitId] = useState<number | null>(null);
  const [editUnitForm, setEditUnitForm] = useState<UnitUpdate>({});
  const [updatingUnit, setUpdatingUnit] = useState(false);
  // the unit head picked in the create or edit form (T2.5.2)
  const [unitHead, setUnitHead] = useState<PickedEmployee | null>(null);
  const [importUnitsOpen, setImportUnitsOpen] = useState(false);

  // ── Fetchers ──────────────────────────────────────────────────────────────
  const fetchOrgs = useCallback(async () => {
    if (!canReadOrg) return;
    setOrgLoading(true);
    try {
      const res = await orgService.list({
        limit: orgPerPage,
        offset: (orgPage - 1) * orgPerPage,
      });
      setOrgs(res.items);
      setOrgTotal(res.total);
    } catch {
      showErrorToast(t("loadOrgsFailed"));
    } finally {
      setOrgLoading(false);
    }
  }, [canReadOrg, orgPage, orgPerPage, t]);

  const fetchUnits = useCallback(async () => {
    if (!selectedOrg || !canReadUnit) return;
    setUnitLoading(true);
    try {
      const res = await unitService.list(selectedOrg.id, { limit: 500 });
      setUnits(res.items);
      setUnitTotal(res.total);
    } catch {
      showErrorToast(t("loadUnitsFailed"));
    } finally {
      setUnitLoading(false);
    }
  }, [selectedOrg, canReadUnit, t]);

  useEffect(() => {
    fetchOrgs();
  }, [fetchOrgs]);

  useEffect(() => {
    fetchUnits();
    setUnitPage(1);
  }, [fetchUnits]);

  // ── Org handlers ──────────────────────────────────────────────────────────
  async function handleCreateOrg() {
    if (!createOrgForm.name.trim()) {
      showErrorToast(t("nameRequired"));
      return;
    }
    setCreatingOrg(true);
    try {
      await orgService.create(createOrgForm);
      showSuccessToast(t("orgCreated"));
      setCreateOrgOpen(false);
      setCreateOrgForm(EMPTY_ORG_CREATE);
      fetchOrgs();
    } catch {
      showErrorToast(t("orgCreateFailed"));
    } finally {
      setCreatingOrg(false);
    }
  }

  function openEditOrg(id: number, row: OrganisationSummary) {
    // the table row shows "—" for empty values; start from the loaded data
    const org = orgs.find((o) => o.id === id) ?? row;
    setEditOrgId(id);
    setEditOrgForm({
      name: org.name,
      industry: org.industry ?? undefined,
      // null clears them (a platform admin's edit); an organisation admin's form
      // only echoes what is stored, which the API accepts
      subscription_end: org.subscription_end ?? null,
      subscription_plan_id: org.subscription_plan_id ?? null,
    });
    setEditOrgLogo(null);
    setEditOrgOpen(true);
    // the list has no logo: load it for the upload preview
    orgService
      .getById(id)
      .then((org) => {
        setEditOrgLogo(org.logo_thumb ?? org.logo);
        // what was changed meanwhile wins
        setEditOrgForm((prev) => ({ branding: org.branding ?? {}, ...prev }));
      })
      .catch(() => {});
  }

  async function handleUpdateOrg() {
    if (editOrgId === null) return;
    setUpdatingOrg(true);
    try {
      await orgService.update(editOrgId, editOrgForm);
      showSuccessToast(t("orgUpdated"));
      setEditOrgOpen(false);
      if (selectedOrg?.id === editOrgId) {
        setSelectedOrg((prev) =>
          prev ? { ...prev, ...(editOrgForm as Partial<OrganisationSummary>) } : prev
        );
      }
      fetchOrgs();
    } catch {
      showErrorToast(t("orgUpdateFailed"));
    } finally {
      setUpdatingOrg(false);
    }
  }

  function confirmDeleteOrg(id: number, row: OrganisationSummary) {
    showConfirmToast({
      title: t("deleteOrgTitle"),
      message: t("deleteOrgBody", { name: row.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await orgService.remove(id);
          showLoadingSuccess(toastId, t("orgDeleted"));
          if (selectedOrg?.id === id) setSelectedOrg(null);
          fetchOrgs();
        } catch (err) {
          // e.g. it isn't empty: the API says what it still has
          showLoadingError(toastId, err instanceof HttpError ? err.message : t("orgDeleteFailed"));
        }
      },
    });
  }

  // ── Unit handlers ─────────────────────────────────────────────────────────
  function openCreateUnit() {
    if (!selectedOrg) return;
    setCreateUnitForm({ name: "", organisation_id: selectedOrg.id });
    setUnitHead(null);
    setCreateUnitOpen(true);
  }

  async function handleCreateUnit() {
    if (!createUnitForm.name.trim()) {
      showErrorToast(t("nameRequired"));
      return;
    }
    setCreatingUnit(true);
    try {
      await unitService.create({ ...createUnitForm, head_employee_id: unitHead?.id ?? null });
      showSuccessToast(t("unitCreated"));
      setCreateUnitOpen(false);
      fetchUnits();
    } catch {
      showErrorToast(t("unitCreateFailed"));
    } finally {
      setCreatingUnit(false);
    }
  }

  function openEditUnit(id: number, row: UnitSummary) {
    setEditUnitId(id);
    setEditUnitForm({
      name: row.name,
      type: row.type ?? undefined,
      is_active: row.is_active,
      parent_unit_id: row.parent_unit_id ?? undefined,
      latitude: row.latitude,
      longitude: row.longitude,
    });
    setUnitHead(row.head_employee_id ? { id: row.head_employee_id, name: row.head_name ?? `#${row.head_employee_id}` } : null);
    setEditUnitOpen(true);
  }

  async function handleUpdateUnit() {
    if (editUnitId === null || !selectedOrg) return;
    setUpdatingUnit(true);
    try {
      await unitService.update(editUnitId, selectedOrg.id, { ...editUnitForm, head_employee_id: unitHead?.id ?? null });
      showSuccessToast(t("unitUpdated"));
      setEditUnitOpen(false);
      fetchUnits();
    } catch {
      showErrorToast(t("unitUpdateFailed"));
    } finally {
      setUpdatingUnit(false);
    }
  }

  function confirmDeleteUnit(id: number, row: UnitSummary) {
    showConfirmToast({
      title: t("deleteUnitTitle"),
      message: t("deleteUnitBody", { name: row.name }),
      confirmText: tc("delete"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        if (!selectedOrg) return;
        const toastId = showLoadingToast(tc("deleting"));
        try {
          await unitService.remove(id, selectedOrg.id);
          showLoadingSuccess(toastId, t("unitDeleted"));
          fetchUnits();
        } catch {
          showLoadingError(toastId, t("unitDeleteFailed"));
        }
      },
    });
  }

  // ── Derived ───────────────────────────────────────────────────────────────
  const orgTotalPages = Math.max(1, Math.ceil(orgTotal / orgPerPage));

  const orgTableData = orgs.map((o) => ({
    ...o,
    industry: o.industry ?? "—",
    subscription_end: o.subscription_end ?? "—",
    plan: plans.find((p) => p.id === o.subscription_plan_id)?.name ?? "—",
    subscription_state: !o.subscription?.end
      ? t("subscription.statusNoEnd")
      : o.subscription.expired
        ? t("subscription.statusExpired")
        : t("subscription.statusActive"),
  }));

  const unitTree = useMemo(() => buildTree(units), [units]);

  const UNIT_COLUMNS = [
    { key: "id", name: "#", type: "text" },
    { key: "name", name: t("columns.name"), type: "text" },
    { key: "type", name: t("columns.type"), type: "text" },
    { key: "parent_name", name: t("columns.parent"), type: "text" },
    { key: "head_display", name: t("columns.head"), type: "text" },
    { key: "is_active", name: t("columns.active"), type: "boolean" },
  ];

  const unitIdToName = useMemo(() => {
    const m = new Map<number, string>();
    units.forEach((u) => m.set(u.id, u.name));
    return m;
  }, [units]);

  const unitTotalPages = Math.max(1, Math.ceil(unitTotal / unitPerPage));
  const unitTableData = useMemo(() => {
    const start = (unitPage - 1) * unitPerPage;
    return units.slice(start, start + unitPerPage).map((u) => ({
      ...u,
      type: u.type ? ((UNIT_TYPES as readonly string[]).includes(u.type) ? t(`unitTypes.${u.type as (typeof UNIT_TYPES)[number]}`) : u.type) : "—",
      parent_name: u.parent_unit_id ? (unitIdToName.get(u.parent_unit_id) ?? "—") : "—",
      head_display: u.head_name ?? "—",
    }));
  }, [units, unitPage, unitPerPage, unitIdToName, t]);

  const unitActions = [
    { name: "edit", onClick: (id: number, row: unknown) => openEditUnit(id, row as UnitSummary), permission: "units:update" },
    { name: "delete", onClick: (id: number, row: unknown) => confirmDeleteUnit(id, row as UnitSummary), permission: "units:delete" },
  ];

  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className="flex-1 min-w-0 min-h-screen p-6 flex flex-col gap-6">
      {/* the caller's own organisation: its plan and last day */}
      <SubscriptionPanel />

      {/* the platform's plans; platform admins only */}
      <PlansPanel onChanged={loadPlans} />

      {/* the caller's own organisation: who may sign in with Google, Microsoft... */}
      {(isAdmin || user?.is_platform_admin) && <SignInSettingsPanel />}

      {/* working days, hours and holidays; admins only */}
      <CalendarPanel />

      {/* answer lists for picker questions (T2.10.10); shown to those who may read them */}
      <LookupListsPanel />

      {/* the organisation's own domains for public form links (T2.10.17); admins only */}
      <CustomDomainsPanel />

      {/* kiosk tablets at branches (T2.10.18); shown to those who may read them */}
      <KiosksPanel />

      {/* connections to other systems such as Odoo (T2.10.20); admins only */}
      <ConnectorsPanel />

      {/* the organisation's own Slack webhook; admins only */}
      <SlackPanel />

      {/* the organisation's own Teams webhook; admins only */}
      <TeamsPanel />

      {/* how long responses are kept (T2.10.24); admins only */}
      <RetentionPanel />

      {/* Organisations table */}
      <Table
        name={t("organisations")}
        columns={ORG_COLUMNS}
        data={orgTableData}
        loading={orgLoading}
        query=""
        base="organisations"
        addNew={() => {
          setCreateOrgForm(EMPTY_ORG_CREATE);
          setCreateOrgOpen(true);
        }}
        addNewPermission="organisations:create"
        buttonName={t("addOrganisation")}
        actions={[
          {
            name: "select",
            onClick: (_id, row) => {
              const org = row as OrganisationSummary;
              setSelectedOrg(org);
            },
            permission: "organisations:read",
          },
          { name: "edit", onClick: (id: number, row: unknown) => openEditOrg(id, row as OrganisationSummary), permission: "organisations:update" },
          { name: "delete", onClick: (id: number, row: unknown) => confirmDeleteOrg(id, row as OrganisationSummary), permission: "organisations:delete" },
        ]}
        pagination={{
          currentPage: orgPage,
          setCurrentPage: setOrgPage,
          totalPages: orgTotalPages,
          hasNextPage: orgPage < orgTotalPages,
          itemsPerPage: orgPerPage,
          setItemsPerPage: (n) => {
            setOrgPerPage(n);
            setOrgPage(1);
          },
        }}
      />

      {/* Units panel — shown when an org is selected */}
      {selectedOrg && (
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm">
          {/* Panel header */}
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-gray-700">
            <div className="flex items-center gap-2">
              <Building2 size={16} className="text-blue-600 dark:text-blue-400" />
              <span className="font-semibold text-gray-800 dark:text-gray-100">
                {selectedOrg.name}
              </span>
              <span className="text-sm text-gray-400 dark:text-gray-500">{t("unitsSuffix")}</span>
            </div>
            <div className="flex items-center gap-3">
              {selectedOrg.id === user?.organisation_id && (
              <PermissionGate permission="units:create">
                <button
                  type="button"
                  onClick={() => setImportUnitsOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-border text-sm text-foreground hover:bg-accent"
                >
                  <FileSpreadsheet size={14} aria-hidden="true" />
                  {t("importUnits")}
                </button>
              </PermissionGate>
              )}
              <PermissionGate permission="units:create">
                <button
                  onClick={openCreateUnit}
                  className="px-3 py-1.5 rounded bg-blue-700 text-white text-sm hover:bg-blue-800"
                >
                  {t("addUnitButton")}
                </button>
              </PermissionGate>
              <button
                onClick={() => setSelectedOrg(null)}
                aria-label={tc("close")}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Sub-tabs */}
          <div className="flex gap-0 border-b border-gray-100 dark:border-gray-700 px-5">
            <TabButton active={unitTab === "tree"} onClick={() => setUnitTab("tree")}>
              {t("tree")}
            </TabButton>
            <TabButton active={unitTab === "list"} onClick={() => setUnitTab("list")}>
              {t("list")}
            </TabButton>
          </div>

          <div className="p-4">
            {unitLoading ? (
              <p className="text-sm text-gray-400 py-6 text-center">{t("loadingUnits")}</p>
            ) : units.length === 0 ? (
              <p className="text-sm text-gray-400 py-6 text-center">
                {t("noUnits")}{" "}
                <PermissionGate permission="units:create">
                  <button
                    onClick={openCreateUnit}
                    className="text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {t("addFirst")}
                  </button>
                </PermissionGate>
              </p>
            ) : unitTab === "tree" ? (
              <div className="overflow-x-auto">
                <UnitTree
                  nodes={unitTree}
                  onEdit={openEditUnit}
                  onDelete={confirmDeleteUnit}
                />
              </div>
            ) : (
              <Table
                name=""
                columns={UNIT_COLUMNS}
                data={unitTableData}
                loading={false}
                query=""
                base="units"
                addNew={openCreateUnit}
                addNewPermission="units:create"
                buttonName={t("addUnit")}
                actions={unitActions}
                pagination={{
                  currentPage: unitPage,
                  setCurrentPage: setUnitPage,
                  totalPages: unitTotalPages,
                  hasNextPage: unitPage < unitTotalPages,
                  itemsPerPage: unitPerPage,
                  setItemsPerPage: (n) => {
                    setUnitPerPage(n);
                    setUnitPage(1);
                  },
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* ── Org modals ── */}
      {createOrgOpen && (
        <Modal title={t("addOrganisation")} onClose={() => setCreateOrgOpen(false)}>
          <OrgForm
            values={createOrgForm}
            onChange={setCreateOrgForm}
            onSubmit={handleCreateOrg}
            onCancel={() => setCreateOrgOpen(false)}
            plans={plans}
            canEditBilling={isPlatform}
            submitting={creatingOrg}
            submitLabel={tc("create")}
          />
        </Modal>
      )}

      {editOrgOpen && (
        <Modal title={t("editOrganisation")} onClose={() => setEditOrgOpen(false)}>
          <OrgForm
            values={editOrgForm}
            onChange={setEditOrgForm}
            onSubmit={handleUpdateOrg}
            onCancel={() => setEditOrgOpen(false)}
            plans={plans}
            canEditBilling={isPlatform}
            submitting={updatingOrg}
            submitLabel={tc("save")}
            logo={
              editOrgId !== null && (
                <LogoUpload
                  organisationId={editOrgId}
                  currentUrl={editOrgLogo}
                  disabled={updatingOrg}
                  onChange={(fileId) =>
                    setEditOrgForm((prev) => ({
                      ...prev,
                      logo_file_id: fileId,
                      // removing also clears an older logo given as a URL
                      ...(fileId === null ? { logo: null } : {}),
                    }))
                  }
                />
              )
            }
            branding={
              editOrgId !== null && (
                <BrandColours
                  value={(editOrgForm as OrganisationUpdate).branding ?? {}}
                  onChange={(branding) => setEditOrgForm((prev) => ({ ...prev, branding }))}
                />
              )
            }
          />
          {editOrgId !== null && (
            <div className="mt-4">
              <RecordHistory key={editOrgId} entityType="organisation" entityId={editOrgId} />
            </div>
          )}
        </Modal>
      )}

      {/* ── Unit modals ── */}
      {createUnitOpen && selectedOrg && (
        <Modal title={t("addUnit")} onClose={() => setCreateUnitOpen(false)}>
          <UnitForm
            values={createUnitForm}
            onChange={setCreateUnitForm}
            units={units}
            head={unitHead}
            onHeadChange={setUnitHead}
            onSubmit={handleCreateUnit}
            onCancel={() => setCreateUnitOpen(false)}
            submitting={creatingUnit}
            submitLabel={tc("create")}
          />
        </Modal>
      )}

      {importUnitsOpen && (
        <ImportDialog kind="units" onClose={() => setImportUnitsOpen(false)} onImported={fetchUnits} />
      )}

      {editUnitOpen && (
        <Modal title={t("editUnit")} onClose={() => setEditUnitOpen(false)}>
          <UnitForm
            values={editUnitForm}
            onChange={setEditUnitForm}
            units={units.filter((u) => u.id !== editUnitId)}
            head={unitHead}
            onHeadChange={setUnitHead}
            onSubmit={handleUpdateUnit}
            onCancel={() => setEditUnitOpen(false)}
            submitting={updatingUnit}
            submitLabel={tc("save")}
          />
          {editUnitId !== null && (
            <div className="mt-4">
              <RecordHistory key={editUnitId} entityType="unit" entityId={editUnitId} />
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

// ─── Tree component ──────────────────────────────────────────────────────────

function UnitTree({
  nodes,
  depth = 0,
  onEdit,
  onDelete,
}: {
  nodes: UnitNode[];
  depth?: number;
  onEdit: (id: number, row: UnitSummary) => void;
  onDelete: (id: number, row: UnitSummary) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {nodes.map((node) => (
        <UnitTreeNode
          key={node.id}
          node={node}
          depth={depth}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}

function UnitTreeNode({
  node,
  depth,
  onEdit,
  onDelete,
}: {
  node: UnitNode;
  depth: number;
  onEdit: (id: number, row: UnitSummary) => void;
  onDelete: (id: number, row: UnitSummary) => void;
}) {
  const t = useTranslations("organisation");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(true);
  const hasChildren = node.children.length > 0;

  return (
    <li>
      <div
        className="flex items-center gap-1 py-1.5 px-2 rounded hover:bg-gray-50 dark:hover:bg-gray-700/50 group"
        style={{ paddingInlineStart: `${depth * 20 + 8}px` }}
      >
        <button
          onClick={() => setOpen((v) => !v)}
          aria-label={t("expand")}
          className="shrink-0 w-4 h-4 flex items-center justify-center text-gray-400 transition-colors hover:text-foreground"
        >
          {hasChildren ? (
            open ? <ChevronDown size={12} /> : <ChevronRight size={12} className="rtl:-scale-x-100" />
          ) : (
            <span className="w-3 h-3 rounded-full border border-gray-300 dark:border-gray-600 inline-block" />
          )}
        </button>

        <span className="flex-1 text-sm text-gray-800 dark:text-gray-100 truncate">
          {node.name}
        </span>

        {node.type && (
          <span className="text-xs text-gray-400 dark:text-gray-500 me-2 hidden sm:block">
            {node.type}
          </span>
        )}

        <span
          className={`text-xs px-1.5 py-0.5 rounded-full me-1 ${
            node.is_active
              ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
              : "bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400"
          }`}
        >
          {node.is_active ? t("activeBadge") : t("inactiveBadge")}
        </span>

        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <PermissionGate permission="units:update">
            <button
              onClick={() => onEdit(node.id, node)}
              className="px-2 py-0.5 text-xs rounded border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
            >
              {tc("edit")}
            </button>
          </PermissionGate>
          <PermissionGate permission="units:delete">
            <button
              onClick={() => onDelete(node.id, node)}
              className="px-2 py-0.5 text-xs rounded border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
            >
              {tc("delete")}
            </button>
          </PermissionGate>
        </div>
      </div>

      {hasChildren && open && (
        <UnitTree
          nodes={node.children}
          depth={depth + 1}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      )}
    </li>
  );
}

// ─── Brand colours (T2.10.16) ───────────────────────────────────────────────

// The colours respondents see on the organisation's forms, with its logo and
// name; a form's own colours win over them.
function BrandColours({
  value,
  onChange,
}: {
  value: OrganisationBranding;
  onChange: (value: OrganisationBranding) => void;
}) {
  const t = useTranslations("organisation.fields");
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-xs font-medium text-muted-foreground mb-1">{t("brandColours")}</legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <ColorSetting
          label={t("brandPrimary")}
          value={value.primary_color}
          onChange={(c) => onChange({ ...value, primary_color: c })}
        />
        <ColorSetting
          label={t("brandBackground")}
          value={value.background_color}
          onChange={(c) => onChange({ ...value, background_color: c })}
        />
      </div>
      <p className="text-xs text-muted-foreground">{t("brandHint")}</p>
    </fieldset>
  );
}

// ─── Org form ────────────────────────────────────────────────────────────────

function OrgForm({
  values,
  onChange,
  onSubmit,
  onCancel,
  submitting,
  submitLabel,
  logo,
  branding,
  plans,
  canEditBilling,
}: {
  values: OrganisationCreate | OrganisationUpdate;
  onChange: (v: any) => void;
  onSubmit: () => void;
  onCancel: () => void;
  submitting: boolean;
  submitLabel: string;
  // the logo upload, when editing an existing organisation
  logo?: React.ReactNode;
  // the colours its forms take (T2.10.16), likewise
  branding?: React.ReactNode;
  // the plans to pick from, and whether this person may change the plan and
  // the last day (platform admins only; others see them as they are)
  plans: Plan[];
  canEditBilling: boolean;
}) {
  const t = useTranslations("organisation.fields");
  const v = values as Record<string, any>;
  function set(field: string, value: unknown) {
    onChange({ ...values, [field]: value });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {logo && (
          <Field label={t("logo")} className="sm:col-span-2">
            {logo}
          </Field>
        )}
        {branding && <div className="sm:col-span-2">{branding}</div>}
        <Field label={t("name")} className="sm:col-span-2">
          <input
            type="text"
            value={v.name ?? ""}
            onChange={(e) => set("name", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label={t("industry")}>
          <input
            type="text"
            value={v.industry ?? ""}
            onChange={(e) => set("industry", e.target.value || null)}
            className={inputCls}
          />
        </Field>
        <Field label={t("subscriptionEnd")}>
          <input
            type="date"
            value={v.subscription_end ?? ""}
            disabled={!canEditBilling}
            onChange={(e) => set("subscription_end", e.target.value || null)}
            className={`${inputCls} disabled:opacity-60`}
          />
          <span className="text-xs text-muted-foreground">
            {canEditBilling ? t("subscriptionEndHint") : t("billingPlatformOnly")}
          </span>
        </Field>
        {canEditBilling && (
          <Field label={t("subscriptionPlan")}>
            <select
              value={v.subscription_plan_id ?? ""}
              onChange={(e) => set("subscription_plan_id", e.target.value ? Number(e.target.value) : null)}
              className={inputCls}
            >
              <option value="">{t("noPlan")}</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={t("contactInfo")} className="sm:col-span-2">
          <textarea
            rows={2}
            value={v.contact_info ?? ""}
            onChange={(e) => set("contact_info", e.target.value || null)}
            className={inputCls}
          />
        </Field>
      </div>
      <ModalActions
        onCancel={onCancel}
        onSubmit={onSubmit}
        submitting={submitting}
        submitLabel={submitLabel}
      />
    </div>
  );
}

// ─── Unit form ────────────────────────────────────────────────────────────────

function UnitForm({
  values,
  onChange,
  units,
  head,
  onHeadChange,
  onSubmit,
  onCancel,
  submitting,
  submitLabel,
}: {
  values: UnitCreate | UnitUpdate;
  onChange: (v: any) => void;
  units: UnitSummary[];
  head: PickedEmployee | null;
  onHeadChange: (h: PickedEmployee | null) => void;
  onSubmit: () => void;
  onCancel: () => void;
  submitting: boolean;
  submitLabel: string;
}) {
  const t = useTranslations("organisation.fields");
  const tu = useTranslations("organisation.unitTypes");
  const v = values as Record<string, any>;
  function set(field: string, value: unknown) {
    onChange({ ...values, [field]: value });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label={t("name")} className="sm:col-span-2">
          <input
            type="text"
            value={v.name ?? ""}
            onChange={(e) => set("name", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label={t("type")}>
          <select
            value={v.type ?? ""}
            onChange={(e) => set("type", e.target.value || null)}
            className={inputCls}
          >
            <option value="">{t("noType")}</option>
            {UNIT_TYPES.map((type) => (
              <option key={type} value={type}>
                {tu(type)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("parentUnit")}>
          <select
            value={v.parent_unit_id ?? ""}
            onChange={(e) =>
              set("parent_unit_id", e.target.value ? Number(e.target.value) : null)
            }
            className={inputCls}
          >
            <option value="">{t("noParent")}</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("head")} className="sm:col-span-2">
          <EmployeePicker id="unit-head" value={head} onChange={onHeadChange} placeholder={t("noHead")} />
        </Field>
        {(["latitude", "longitude"] as const).map((key) => (
          <Field key={key} label={t(key)}>
            <input
              type="number"
              step="any"
              min={key === "latitude" ? -90 : -180}
              max={key === "latitude" ? 90 : 180}
              dir="ltr"
              value={v[key] ?? ""}
              onChange={(e) =>
                // they are sent together, or the API refuses them
                onChange({
                  ...values,
                  latitude: v.latitude ?? null,
                  longitude: v.longitude ?? null,
                  [key]: e.target.value === "" ? null : Number(e.target.value),
                })
              }
              className={inputCls}
            />
          </Field>
        ))}
        <p className="text-xs text-muted-foreground sm:col-span-2">{t("placeHint")}</p>
        <Field label={t("contactInfo")} className="sm:col-span-2">
          <textarea
            rows={2}
            value={v.contact_info ?? ""}
            onChange={(e) => set("contact_info", e.target.value || null)}
            className={inputCls}
          />
        </Field>
        <div className="sm:col-span-2 flex items-center gap-2">
          <input
            type="checkbox"
            id="unit-is-active"
            checked={v.is_active ?? true}
            onChange={(e) => set("is_active", e.target.checked)}
            className="h-4 w-4 rounded border-gray-300 accent-blue-600"
          />
          <label
            htmlFor="unit-is-active"
            className="text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            {t("active")}
          </label>
        </div>
      </div>
      <ModalActions
        onCancel={onCancel}
        onSubmit={onSubmit}
        submitting={submitting}
        submitLabel={submitLabel}
      />
    </div>
  );
}

// ─── Shared UI primitives ────────────────────────────────────────────────────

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
          ? "border-blue-700 text-blue-700 dark:text-blue-400 dark:border-blue-400"
          : "border-transparent text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100"
      }`}
    >
      {children}
    </button>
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
