"use client";

import { useId } from "react";
import { Repeat } from "lucide-react";
import { useTranslations } from "next-intl";

import { outputPorts, type WorkflowDocument, type WorkflowNode } from "@/dto/workflow/document";
import type { Connection } from "@/utils/workflow/document-edit";
import { button, field } from "./styles";
import { usePortLabel } from "./texts";

/** Where each way out of the step goes: the same as drawing a line, without dragging (WCAG 2.2, 2.5.7). */
export function Connections({
  node, document, names, readOnly, onConnect, onDisconnect, onSelectEdge,
}: {
  node: WorkflowNode;
  document: WorkflowDocument;
  names: Record<string, string>;
  readOnly: boolean;
  onConnect: (connection: Connection) => void;
  onDisconnect: (source: string, port: string) => void;
  onSelectEdge: (id: string) => void;
}) {
  const t = useTranslations("workflowCanvas");
  const portLabel = usePortLabel();
  const base = useId();
  const ports = outputPorts(node);
  if (ports.length === 0) return null;
  const targets = document.nodes.filter((n) => n.type !== "trigger");

  return (
    <section aria-labelledby={`${base}-title`} className="flex flex-col gap-3 border-t border-border pt-4">
      <h3 id={`${base}-title`} className="text-sm font-semibold text-foreground">{t("connections.title")}</h3>
      {ports.map((port) => {
        const edge = document.edges.find((e) => e.source === node.id && e.port === port);
        const inputId = `${base}-${port}`;
        return (
          <div key={port} className="flex flex-col gap-1">
            <label htmlFor={inputId} className="text-xs font-medium text-muted-foreground">
              <bdi>{portLabel(node, port) ?? t("connections.next")}</bdi>
            </label>
            <select
              id={inputId}
              className={field}
              disabled={readOnly}
              value={edge?.target ?? ""}
              onChange={(e) =>
                e.target.value === ""
                  ? onDisconnect(node.id, port)
                  : onConnect({ source: node.id, port, target: e.target.value })
              }
            >
              <option value="">{t("connections.none")}</option>
              {targets.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.id === node.id ? t("connections.itself", { name: names[n.id] }) : names[n.id]}
                </option>
              ))}
            </select>
            {edge && edge.max_passes !== null && (
              <button type="button" className={`${button} self-start text-xs`} onClick={() => onSelectEdge(edge.id)}>
                <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
                {t("connections.goesBack", { count: edge.max_passes })}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
