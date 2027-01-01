"use client";

import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import {
  Background, Controls, Panel, ReactFlow, useReactFlow,
  type AriaLabelConfig, type EdgeChangeset, type NodeChangeset,
} from "@xyflow/react";
import { useLocale, useTranslations } from "next-intl";
import "@xyflow/react/dist/style.css";
import "./canvas.css";

import { PALETTE, type NodeType, type WorkflowDocument } from "@/dto/workflow/document";
import { directionOf } from "@/i18n/locales";
import { NODE_HEIGHT, NODE_WIDTH, whyNotConnect, type Connection, type Point } from "@/utils/workflow/document-edit";
import {
  toFlowEdges, toFlowNodes, type FlowTexts, type PathView, type Size, type StepFlowEdge, type StepFlowNode,
} from "@/utils/workflow/flow-map";
import { DRAG_TYPE } from "./palette";
import { StepEdge } from "./step-edge";
import { StepNode } from "./step-node";
import { usePlainPortLabel, usePortLabel } from "./texts";

const nodeTypes = { step: StepNode };
const edgeTypes = { step: StepEdge };
const FIT = { padding: 0.2, maxZoom: 1 };

export interface Selection {
  nodes: ReadonlySet<string>;
  edges: ReadonlySet<string>;
}
export const NO_SELECTION: Selection = { nodes: new Set(), edges: new Set() };

function withChanges(ids: ReadonlySet<string>, changes: { id: string; selected: boolean }[]): ReadonlySet<string> {
  const next = new Set(ids);
  for (const { id, selected } of changes) {
    if (selected) next.add(id);
    else next.delete(id);
  }
  return next;
}

const asConnection = (c: { source: string; target: string; sourceHandle?: string | null }): Connection => ({
  source: c.source,
  port: c.sourceHandle ?? "next",
  target: c.target,
});

/**
 * The drawing of a workflow (T3.7.2). It shows the document it is given and
 * says what the person did to it; it keeps only what the screen needs: the
 * size of each step and where one is while it's dragged, so that a drag is
 * one step of undo.
 */
export function Canvas({
  document, names, selection, onSelect, nodeIssues, edgeIssues, readOnly, onMove, onConnect, onDelete, onDrop, onOpen, path, plain,
}: {
  document: WorkflowDocument;
  names: Record<string, string>;
  selection: Selection;
  onSelect: (change: (selection: Selection) => Selection) => void;
  nodeIssues: Record<string, number>;
  edgeIssues: Record<string, number>;
  readOnly: boolean;
  onMove: (positions: ReadonlyMap<string, Point>) => void;
  onConnect: (connection: Connection) => void;
  onDelete: (nodeIds: string[], edgeIds: string[]) => void;
  onDrop: (type: NodeType, position: Point) => void;
  /** Enter on a step that is already selected: to its settings */
  onOpen?: (nodeId: string) => void;
  path?: PathView;
  /** the document has no settings: a run's path, to look at */
  plain?: boolean;
}) {
  const t = useTranslations("workflowCanvas");
  const tn = useTranslations("workflows.nodeType");
  const dir = directionOf(useLocale());
  const portLabel = usePortLabel();
  const plainLabel = usePlainPortLabel();
  const tp = useTranslations("workflowCanvas.path");
  const flow = useReactFlow<StepFlowNode, StepFlowEdge>();
  const [sizes, setSizes] = useState<ReadonlyMap<string, Size>>(new Map());
  const [dragged, setDragged] = useState<ReadonlyMap<string, Point>>(new Map());

  const byId = new Map(document.nodes.map((n) => [n.id, n]));
  const texts: FlowTexts = {
    title: (step) => names[step.id],
    nodeLabel: (step, issues) =>
      [
        t("aria.step", { type: tn(step.type), name: names[step.id] }),
        issues > 0 ? t("aria.issues", { count: issues }) : "",
      ].filter(Boolean).join(" "),
    edgeLabel: (edge, issues) => {
      const source = byId.get(edge.source);
      const port = !source ? null : plain ? plainLabel(edge.port) : portLabel(source, edge.port);
      const from = names[edge.source] ?? "";
      const to = names[edge.target] ?? "";
      return [
        port === null ? t("aria.edge", { from, to }) : t("aria.edgeFromPort", { from, port, to }),
        edge.max_passes === null ? "" : t("edge.passes", { count: edge.max_passes }),
        issues > 0 ? t("aria.issues", { count: issues }) : "",
        path?.edges.has(edge.id) ? tp("onPath") : "",
      ].filter(Boolean).join(" ");
    },
    markLabel: (mark) =>
      mark === "off"
        ? tp("offPath")
        : [mark.numbers ? tp("visitLabel", { numbers: mark.numbers }) : "", mark.state ? tp(mark.state) : ""].filter(Boolean).join(" ") || tp("onPath"),
    nodeRole: t("aria.stepRole"),
    edgeRole: t("aria.edgeRole"),
  };
  const view = {
    selectedNodes: selection.nodes, selectedEdges: selection.edges, sizes, dragged, nodeIssues, edgeIssues, path,
    ports: plain
      ? new Map(document.nodes.map((n) => [n.id, [...new Set(document.edges.filter((e) => e.source === n.id).map((e) => e.port))].sort()]))
      : undefined,
  };
  const nodes = toFlowNodes(document, view, texts);
  const edges = toFlowEdges(document, view, texts);

  const onNodesChange = (changes: NodeChangeset<StepFlowNode>) => {
    const measured = changes.getByType("dimensions").filter((c) => c.dimensions);
    if (measured.length > 0) {
      setSizes((s) => new Map([...s, ...measured.map((c) => [c.id, c.dimensions!] as const)]));
    }

    const moved = changes.getByType("position").filter((c) => c.position);
    if (moved.length > 0 && !readOnly) {
      const next = new Map(moved.map((c) => [c.id, c.position!]));
      // where they are let go, or moved to by an arrow key, is the edit
      if (moved.some((c) => c.dragging)) {
        setDragged(next);
      } else {
        setDragged(new Map());
        onMove(next);
      }
    }

    const selected = changes.getByType("select");
    if (selected.length > 0) onSelect((s) => ({ ...s, nodes: withChanges(s.nodes, selected) }));
  };

  const onEdgesChange = (changes: EdgeChangeset<StepFlowEdge>) => {
    const selected = changes.getByType("select");
    if (selected.length > 0) onSelect((s) => ({ ...s, edges: withChanges(s.edges, selected) }));
  };

  const ariaLabels = useMemo<Partial<AriaLabelConfig>>(
    () => ({
      "node.a11yDescription.default": plain ? t("path.help") : readOnly ? t("aria.stepHelpReadOnly") : t("aria.stepHelp"),
      // the arrow key's name: up, down, left or right
      "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
        t("aria.moved", { direction: t(`aria.direction.${direction as "up" | "down" | "left" | "right"}`), x, y }),
      "edge.a11yDescription.default": plain ? t("path.help") : readOnly ? t("aria.edgeHelpReadOnly") : t("aria.edgeHelp"),
      "controls.ariaLabel": t("aria.controls"),
      "controls.zoomIn.ariaLabel": t("aria.zoomIn"),
      "controls.zoomOut.ariaLabel": t("aria.zoomOut"),
      "controls.fitView.ariaLabel": t("aria.fitView"),
    }),
    [t, readOnly, plain]
  );

  const drop = (event: DragEvent) => {
    const type = event.dataTransfer.getData(DRAG_TYPE) as NodeType;
    if (readOnly || !PALETTE.includes(type)) return;
    event.preventDefault();
    const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    onDrop(type, { x: Math.round(at.x - NODE_WIDTH / 2), y: Math.round(at.y - NODE_HEIGHT / 2) });
  };

  // not React Flow's own, which listens to the whole page: a key pressed with
  // the focus nowhere, or in the settings, must never delete a step
  const box = useRef<HTMLDivElement>(null);
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && onOpen) {
      // the first Enter selects (React Flow's own); the next one goes to the settings
      const id = (event.target as HTMLElement).classList.contains("react-flow__node")
        ? (event.target as HTMLElement).dataset.id
        : undefined;
      if (id && selection.nodes.has(id)) {
        event.preventDefault();
        onOpen(id);
      }
      return;
    }
    if (readOnly || (event.key !== "Delete" && event.key !== "Backspace")) return;
    if (selection.nodes.size + selection.edges.size === 0) return;
    event.preventDefault();
    onDelete([...selection.nodes], [...selection.edges]);
    // what had the focus is gone
    box.current?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={box}
      dir="ltr"
      // a click on the empty canvas puts the focus in it too
      tabIndex={-1}
      className="workflow-canvas relative min-h-0 flex-1 outline-none"
      onKeyDown={keyDown}
      onDrop={drop}
      onDragOver={(e) => {
        if (readOnly || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
    >
      <ReactFlow<StepFlowNode, StepFlowEdge>
        aria-label={t("aria.canvas")}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={(c) => onConnect(asConnection(c))}
        // with no room for one more edge it's still let through, so the page can say why
        isValidConnection={(c) => [null, "edgesFull"].includes(whyNotConnect(document, asConnection(c)))}
        deleteKeyCode={null}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        nodeDragThreshold={3}
        connectionRadius={30}
        minZoom={0.1}
        maxZoom={2}
        fitView
        fitViewOptions={FIT}
        defaultMarkerColor={null}
        ariaLabelConfig={ariaLabels}
        // by default it writes to the console, with the ids of the steps
        onError={() => {}}
      >
        <Background />
        <Controls showInteractive={false} fitViewOptions={FIT} />
        {document.nodes.length === 0 && (
          <Panel position="top-center">
            <p dir={dir} className="max-w-xs rounded-md border border-dashed border-border bg-card p-4 text-center text-sm text-muted-foreground">
              {readOnly ? t("emptyReadOnly") : t("empty")}
            </p>
          </Panel>
        )}
      </ReactFlow>
    </div>
  );
}
