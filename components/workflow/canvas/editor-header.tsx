"use client";

import Link from "next/link";
import { ArrowLeft, FlaskConical, History, ListChecks, Loader2, PowerOff, Redo2, Rocket, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { StatusBadge } from "@/components/workflow/list/status-badge";
import type { WorkflowRead } from "@/dto/workflow/workflow";
import { DESCRIPTION_MAX, NAME_MAX } from "@/utils/workflow/draft";
import { button, iconButton, primaryButton } from "./styles";
import type { WorkflowDraftState } from "./use-workflow-draft";

/** The name and description, how the saving goes, and what is done with the workflow as a whole. */
export function EditorHeader({
  state, workflow, canEdit, canPublish, checking, versionsOpen, simulatorOpen, onSimulate, onCheck, onVersions, onPublish, onRetire,
}: {
  state: WorkflowDraftState;
  workflow: WorkflowRead;
  canEdit: boolean;
  canPublish: boolean;
  checking: boolean;
  versionsOpen: boolean;
  simulatorOpen: boolean;
  onSimulate: () => void;
  onCheck: () => void;
  onVersions: () => void;
  onPublish: () => void;
  onRetire: () => void;
}) {
  const t = useTranslations("workflowCanvas");
  const { draft, setDraft, history, saving, saveState, working } = state;
  const nameless = draft.name.trim() === "";
  const conflict = saveState.kind === "conflict";
  const nothingNew = workflow.status === "live" && !workflow.has_unpublished_changes && !history.dirty;

  const saveText = () => {
    if (conflict) return t("save.stopped");
    if (saving) return t("save.saving");
    if (nameless) return t("save.nameless");
    if (!history.dirty) return t("save.saved");
    return saveState.kind === "failed" ? t("save.notSaved") : t("save.unsaved");
  };

  return (
    <header className="nokey flex shrink-0 flex-col gap-2 border-b border-border bg-card px-3 py-2 text-card-foreground">
      <h1 className="sr-only">{draft.name.trim() || t("header.nameless")}</h1>
      <div className="flex items-center gap-2">
        <Link href="/workflow" className={iconButton} aria-label={t("header.back")} title={t("header.back")}>
          <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
        </Link>
        <input
          type="text"
          value={draft.name}
          maxLength={NAME_MAX}
          readOnly={!canEdit}
          onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          aria-label={t("header.name")}
          aria-invalid={nameless}
          placeholder={t("header.name")}
          className={`min-w-0 flex-1 rounded-md border bg-background px-3 py-1.5 text-base font-semibold text-foreground hover:bg-accent/40 ${
            nameless ? "border-destructive" : "border-border"
          }`}
        />
        <StatusBadge status={workflow.status} />
        {workflow.version !== null && (
          <span className="hidden whitespace-nowrap text-xs text-muted-foreground sm:inline">
            {t("header.version", { number: workflow.version })}
          </span>
        )}
      </div>
      {(canEdit || draft.description) && (
        <textarea
          rows={1}
          value={draft.description}
          maxLength={DESCRIPTION_MAX}
          readOnly={!canEdit}
          onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
          aria-label={t("header.description")}
          placeholder={t("header.description")}
          className="max-h-32 min-h-9 w-full resize-y rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground hover:bg-accent/40 pointer-coarse:text-base"
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <>
            <button
              type="button"
              className={iconButton}
              onClick={history.undo}
              disabled={!history.canUndo}
              aria-label={t("header.undo")}
              title={t("header.undo")}
            >
              <Undo2 className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={iconButton}
              onClick={history.redo}
              disabled={!history.canRedo}
              aria-label={t("header.redo")}
              title={t("header.redo")}
            >
              <Redo2 className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
            </button>
            <span
              role="status"
              className={`text-xs ${
                conflict || nameless || (saveState.kind === "failed" && history.dirty) ? "text-destructive" : "text-muted-foreground"
              }`}
            >
              {saveText()}
            </span>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">{t("header.readOnly")}</span>
        )}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${button} ${versionsOpen ? "border-primary" : ""}`}
            onClick={onVersions}
            aria-pressed={versionsOpen}
          >
            <History className="h-4 w-4" aria-hidden="true" />
            {t("header.versions")}
          </button>
          {canEdit && (
            <button
              type="button"
              className={`${button} ${simulatorOpen ? "border-primary" : ""}`}
              onClick={onSimulate}
              aria-pressed={simulatorOpen}
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
              {t("header.simulate")}
            </button>
          )}
          <button
            type="button"
            className={button}
            onClick={onCheck}
            disabled={checking || conflict || nameless || working !== null}
          >
            {checking ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ListChecks className="h-4 w-4" aria-hidden="true" />
            )}
            {t("header.check")}
          </button>
          {canPublish && workflow.status === "live" && (
            <button type="button" className={button} onClick={onRetire} disabled={working !== null || conflict}>
              {working === "retire" ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <PowerOff className="h-4 w-4" aria-hidden="true" />
              )}
              {working === "retire" ? t("header.retiring") : t("header.retire")}
            </button>
          )}
          {canPublish && (
            <button
              type="button"
              className={primaryButton}
              onClick={onPublish}
              disabled={working !== null || conflict || nameless || nothingNew}
              title={nothingNew ? t("publish.nothing") : undefined}
            >
              {working === "publish" ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Rocket className="h-4 w-4" aria-hidden="true" />
              )}
              {working === "publish" ? t("header.publishing") : t("header.publish")}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
