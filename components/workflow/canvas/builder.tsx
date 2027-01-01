"use client";

import { useEffect, useRef, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { Plus, RefreshCw, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";

import NodeSettings from "@/components/workflow/settings/node-settings";
import { SimulatorPanel, type Simulated } from "@/components/workflow/canvas/simulator-panel";
import VersionsPanel from "@/components/workflow/versions/versions-panel";
import { MAX_EDGES, MAX_NODES, newPartId, type NodeType } from "@/dto/workflow/document";
import type { WorkflowIssue, WorkflowRead } from "@/dto/workflow/workflow";
import {
  showConfirmToast, showErrorToast, showInfoToast, showLoadingError, showLoadingSuccess, showLoadingToast, showSuccessToast,
} from "@/utils/toaster/toaster";
import {
  addNode, connect, disconnect, freePosition, moveNodes, NODE_HEIGHT, NODE_WIDTH, removeParts, setMaxPasses, stepNames,
  updateNode, whyNotAdd, whyNotConnect, type Connection, type Point,
} from "@/utils/workflow/document-edit";
import { countIssues, pathOf, type Size, type StepFlowEdge, type StepFlowNode } from "@/utils/workflow/flow-map";
import { Canvas, NO_SELECTION, type Selection } from "./canvas";
import { Connections } from "./connections";
import { EdgeSettings } from "./edge-settings";
import { EditorHeader } from "./editor-header";
import { IssuesList } from "./issues-list";
import { Palette } from "./palette";
import { ReferencesContext } from "./step-node";
import { button, deleteButton, iconButton } from "./styles";
import { useIssues } from "./use-issues";
import type { Gone, WorkflowDraftState } from "./use-workflow-draft";

/** The page once the workflow is there: the header, the palette, the canvas and the settings. */
export function Builder({
  state, workflow, canEdit, canPublish, onGone,
}: {
  state: WorkflowDraftState;
  workflow: WorkflowRead;
  canEdit: boolean;
  canPublish: boolean;
  onGone: (why: Gone) => void;
}) {
  const t = useTranslations("workflowCanvas");
  const tn = useTranslations("workflows.nodeType");
  const tc = useTranslations("common");
  const { draft, edit, history, saveState, references } = state;
  const { document } = draft;
  const flow = useReactFlow<StepFlowNode, StepFlowEdge>();
  const list = useIssues({ id: workflow.id, etag: workflow.draft_etag, onGone: () => onGone("notFound") });

  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  // the setting an issue was picked for
  const [focus, setFocus] = useState<{ node: string; field: string | null; at: number } | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  // on a small screen the palette and the settings are sheets over the canvas
  const [sheet, setSheet] = useState<"palette" | "panel" | null>(null);
  // the notice of a conflict was put aside by "keep looking"
  const [lookingOn, setLookingOn] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  const settings = useRef<HTMLElement>(null);
  // the simulator stays as it was while closed: its inputs and last result
  const [simulator, setSimulator] = useState<"unused" | "open" | "closed">("unused");
  const [simulated, setSimulated] = useState<Simulated | null>(null);
  const picks = useRef(0);

  const names = stepNames(document, tn);
  const counts = countIssues(list.issues);
  // an undo, or a delete, may have taken away what was selected
  const nodes = document.nodes.filter((n) => selection.nodes.has(n.id));
  const edges = document.edges.filter((e) => selection.edges.has(e.id));
  const selected = nodes.length + edges.length;
  const node = selected === 1 ? nodes[0] : undefined;
  const edge = selected === 1 ? edges[0] : undefined;
  const simulating = simulator === "open";
  const closeSimulator = () => setSimulator((s) => (s === "unused" ? s : "closed"));
  // not over a draft that changed since: the result is of another one
  const path = simulating && simulated && simulated.document === document
    ? pathOf(
        document, simulated.result.steps,
        simulated.result.stopped
          ? { node: simulated.result.steps.at(-1)?.node_id ?? "", state: "stopped" }
          : null,
      )
    : undefined;

  useEffect(() => {
    if (sheet === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSheet(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheet]);

  const select = (next: Selection | ((now: Selection) => Selection)) => {
    setSelection(next);
    setFocus(null);
    setShowVersions(false);
    closeSimulator();
  };
  const selectNode = (id: string) => select({ nodes: new Set([id]), edges: new Set() });
  const selectEdge = (id: string) => select({ nodes: new Set(), edges: new Set([id]) });

  const showAt = (at: Point) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    void flow.setCenter(at.x, at.y, { zoom: Math.max(flow.getZoom(), 0.75), duration: still ? 0 : 300 });
  };
  const middleOf = (nodeId: string): Point | null => {
    const found = document.nodes.find((n) => n.id === nodeId);
    if (!found) return null;
    const size = flow.getInternalNode(nodeId)?.measured;
    return {
      x: found.position.x + (size?.width ?? NODE_WIDTH) / 2,
      y: found.position.y + (size?.height ?? NODE_HEIGHT) / 2,
    };
  };

  // ── steps and connections ─────────────────────────────────────────────────

  /** A free place in view, or one the view is moved to. */
  function placeInView(): Point {
    const box = canvas.current!.getBoundingClientRect();
    const sizes = new Map<string, Size>();
    for (const { id, measured } of flow.getNodes()) {
      if (measured?.width && measured.height) sizes.set(id, { width: measured.width, height: measured.height });
    }
    const middle = flow.screenToFlowPosition({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const at = freePosition(document, middle, sizes);
    const start = flow.flowToScreenPosition(at);
    const end = flow.flowToScreenPosition({ x: at.x + NODE_WIDTH, y: at.y + NODE_HEIGHT });
    if (start.x < box.left || start.y < box.top || end.x > box.right || end.y > box.bottom) {
      showAt({ x: at.x + NODE_WIDTH / 2, y: at.y + NODE_HEIGHT / 2 });
    }
    return at;
  }

  function add(type: NodeType, dropped?: Point) {
    const refusal = whyNotAdd(document, type);
    if (refusal === "nodesFull") return showErrorToast(t("palette.full", { max: MAX_NODES }));
    if (refusal === "secondTrigger") return showErrorToast(t("palette.secondTrigger"));
    const at = dropped ?? placeInView();
    const id = newPartId("node");
    edit((d) => addNode(d, type, at, id));
    selectNode(id);
    setSheet(null);
  }

  function join(connection: Connection) {
    if (whyNotConnect(document, connection) === "edgesFull") {
      return showErrorToast(t("connections.full", { max: MAX_EDGES }));
    }
    const id = newPartId("edge");
    edit((d) => connect(d, connection, id));
  }

  function remove(nodeIds: string[], edgeIds: string[]) {
    edit((d) => removeParts(d, nodeIds, edgeIds));
    select(NO_SELECTION);
    setSheet(null);
  }

  // ── checking, publishing, retiring ────────────────────────────────────────

  async function check() {
    // the check reads the saved draft
    if (canEdit && history.dirty && !(await state.save())) {
      if (state.onPage()) showErrorToast(t("publish.unsaved"));
      return;
    }
    list.ask();
  }

  async function publishNow() {
    const result = await state.publish();
    if (result === "published") {
      list.close();
      showSuccessToast(t("publish.done"));
    } else if (result === "refused") {
      list.ask();
      showErrorToast(t("publish.refused"));
    } else if (result === "nothing") {
      showInfoToast(t("publish.nothing"));
    } else if (result === "unsaved") {
      showErrorToast(t("publish.unsaved"));
    }
  }

  function publish() {
    if (workflow.status !== "live") return void publishNow();
    showConfirmToast({
      title: t("publish.confirmTitle"),
      message: t("publish.confirmBody", { number: workflow.version ?? 1 }),
      confirmText: t("header.publish"),
      cancelText: tc("cancel"),
      onConfirm: () => void publishNow(),
    });
  }

  function retire() {
    showConfirmToast({
      title: t("retire.title"),
      message: t("retire.body"),
      confirmText: t("header.retire"),
      cancelText: tc("cancel"),
      onConfirm: async () => {
        const toastId = showLoadingToast(t("header.retiring"));
        const failed = await state.retire();
        if (failed === null) showLoadingSuccess(toastId, t("retire.done"));
        else showLoadingError(toastId, failed);
      },
    });
  }

  function loadNewest() {
    if (!history.dirty) return state.reload();
    showConfirmToast({
      title: t("conflict.loseTitle"),
      message: t("conflict.loseBody"),
      confirmText: t("conflict.load"),
      cancelText: t("conflict.keep"),
      onConfirm: () => state.onPage() && state.reload(),
    });
  }

  /** To the step or connection an issue is about, and the setting. */
  function pick(issue: WorkflowIssue) {
    const wrong = document.edges.find((e) => e.id === issue.edge_id);
    const middle = issue.node_id === null ? null : middleOf(issue.node_id);
    if (wrong) {
      selectEdge(wrong.id);
      const from = middleOf(wrong.source);
      const to = middleOf(wrong.target);
      if (from && to) showAt({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
    } else if (issue.node_id !== null && middle) {
      selectNode(issue.node_id);
      picks.current += 1;
      setFocus({ node: issue.node_id, field: issue.field, at: picks.current });
      showAt(middle);
    } else {
      // deleted since the check
      return showInfoToast(t("issues.notThere"));
    }
    setSheet("panel");
  }

  /** From the canvas by keyboard: the focus to the step's settings. */
  function openSettings() {
    setSheet("panel");
    requestAnimationFrame(() => settings.current?.focus());
  }

  // ── the page ──────────────────────────────────────────────────────────────

  const sheetHeader = (
    <div className="flex justify-end px-3 pt-3 lg:hidden">
      <button
        type="button"
        className={iconButton}
        onClick={() => setSheet(null)}
        aria-label={t("panel.close")}
        title={t("panel.close")}
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
  // beside the canvas on a wide screen; else over it, from the bottom, when open
  const sheetClass = (open: boolean) =>
    `nokey shrink-0 flex-col overflow-y-auto bg-card text-card-foreground lg:static lg:flex lg:max-h-none lg:rounded-none lg:border-t-0 lg:shadow-none ${
      open ? "fixed inset-x-0 bottom-0 z-50 flex max-h-[75dvh] rounded-t-xl border-t border-border shadow-lg" : "hidden"
    }`;

  return (
    <div className="flex h-[calc(100dvh-var(--subscription-banner-h,0px))] min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <EditorHeader
        state={state}
        workflow={workflow}
        canEdit={canEdit}
        canPublish={canPublish}
        checking={list.checking}
        versionsOpen={showVersions}
        simulatorOpen={simulating}
        onSimulate={() => {
          select(NO_SELECTION);
          setSimulator(simulating ? "closed" : "open");
          setSheet(simulating ? null : "panel");
        }}
        onCheck={() => void check()}
        onVersions={() => {
          // so that a click on any step, also the last one, brings its settings back
          select(NO_SELECTION);
          setShowVersions(!showVersions);
          setSheet(showVersions ? null : "panel");
        }}
        onPublish={publish}
        onRetire={retire}
      />

      {saveState.kind === "failed" && (
        <div
          role="alert"
          className="nokey flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-destructive/10 px-3 py-2 text-sm text-foreground"
        >
          <span className="min-w-0 flex-1 break-words">{t("save.failedWhy", { reason: saveState.message })}</span>
          <button type="button" className={button} onClick={() => void state.save()} disabled={state.saving}>
            <RefreshCw className={`h-4 w-4 ${state.saving ? "animate-spin" : ""}`} aria-hidden="true" />
            {tc("retry")}
          </button>
        </div>
      )}
      {saveState.kind === "conflict" && (
        <div
          role="alert"
          className="nokey flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-warning px-3 py-2 text-sm text-warning-foreground"
        >
          <span className="min-w-0 flex-1">
            <strong>{t("conflict.title")}</strong>{" "}
            {!lookingOn && (history.dirty ? t("conflict.bodyUnsaved") : t("conflict.body"))}
          </span>
          <button type="button" className={button} onClick={loadNewest}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t("conflict.load")}
          </button>
          {!lookingOn && (
            <button type="button" className={button} onClick={() => setLookingOn(true)}>
              {t("conflict.keep")}
            </button>
          )}
        </div>
      )}

      <div className="nokey flex shrink-0 gap-2 border-b border-border bg-card px-3 py-2 lg:hidden">
        {canEdit && (
          <button type="button" className={button} onClick={() => setSheet("palette")}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t("palette.title")}
          </button>
        )}
        <button
          type="button"
          className={`${button} min-w-0`}
          onClick={() => setSheet("panel")}
          disabled={!showVersions && !simulating && selected === 0}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{node ? t("panel.settingsOf", { name: names[node.id] }) : t("panel.settings")}</span>
        </button>
      </div>

      {sheet !== null && (
        // the close button does the same for a keyboard or a screen reader
        <div aria-hidden="true" onClick={() => setSheet(null)} className="fixed inset-0 z-40 bg-foreground/40 lg:hidden" />
      )}
      <div className="flex min-h-0 flex-1">
        {canEdit && (
          <aside
            aria-label={t("palette.title")}
            className={`${sheetClass(sheet === "palette")} lg:w-52 lg:border-e lg:border-border`}
          >
            {sheetHeader}
            <Palette document={document} onAdd={add} />
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={canvas} className="flex min-h-0 flex-1 flex-col">
            <ReferencesContext value={references}>
              <Canvas
                document={document}
                names={names}
                selection={selection}
                onSelect={select}
                nodeIssues={counts.nodes}
                edgeIssues={counts.edges}
                readOnly={!canEdit}
                onMove={(positions) => edit((d) => moveNodes(d, positions))}
                onConnect={join}
                onDelete={remove}
                onDrop={add}
                onOpen={openSettings}
                path={path}
              />
            </ReferencesContext>
          </div>
          {list.open && <IssuesList list={list} names={names} unsaved={canEdit && history.dirty} onPick={pick} />}
        </div>

        <aside
          ref={settings}
          tabIndex={-1}
          aria-label={showVersions ? t("header.versions") : simulating ? t("sim.title") : t("panel.settings")}
          className={`${sheetClass(sheet === "panel")} lg:w-96 lg:border-s lg:border-border`}
        >
          {sheetHeader}
          {simulator !== "unused" && (
            <div hidden={!simulating} className="p-4">
              <SimulatorPanel
                workflowId={workflow.id}
                document={document}
                form={state.formFields}
                names={names}
                simulated={simulated}
                onSimulated={setSimulated}
                onClose={() => {
                  closeSimulator();
                  setSheet(null);
                }}
              />
            </div>
          )}
          <div hidden={simulating} className={simulating ? "" : "flex flex-col gap-4 p-4"}>
            {showVersions ? (
              <VersionsPanel
                workflow={workflow}
                onClose={() => {
                  setShowVersions(false);
                  setSheet(null);
                }}
              />
            ) : node ? (
              <>
                <NodeSettings
                  key={node.id}
                  node={node}
                  document={document}
                  onChange={(next) => edit((d) => updateNode(d, next))}
                  issues={list.issues.filter((i) => i.node_id === node.id && i.edge_id === null)}
                  focus={focus?.node === node.id ? focus : null}
                  references={references}
                  onReferences={state.addReference}
                  formFields={state.formFields}
                  stepForms={state.stepForms}
                  tables={state.tables}
                  workflowId={workflow.id}
                  readOnly={!canEdit}
                />
                <Connections
                  node={node}
                  document={document}
                  names={names}
                  readOnly={!canEdit}
                  onConnect={join}
                  onDisconnect={(source, port) => edit((d) => disconnect(d, source, port))}
                  onSelectEdge={selectEdge}
                />
                {canEdit && (
                  <button type="button" className={deleteButton} onClick={() => remove([node.id], [])}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    {t("panel.deleteStep")}
                  </button>
                )}
              </>
            ) : edge ? (
              <EdgeSettings
                key={edge.id}
                edge={edge}
                document={document}
                names={names}
                issues={list.issues.filter((i) => i.edge_id === edge.id)}
                readOnly={!canEdit}
                onMaxPasses={(count) => edit((d) => setMaxPasses(d, edge.id, count))}
                onDelete={() => remove([], [edge.id])}
              />
            ) : selected > 1 ? (
              <>
                <p className="text-sm text-foreground">{t("panel.selected", { count: selected })}</p>
                {canEdit && (
                  <button
                    type="button"
                    className={deleteButton}
                    onClick={() => remove(nodes.map((n) => n.id), edges.map((e) => e.id))}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    {t("panel.deleteSelected")}
                  </button>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t("panel.hint")}</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
