"use client";

import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { defaultConfig, newPartId, type WorkflowDocument } from "@/dto/workflow/document";
import { WorkflowService } from "@/services/workflow/workflows";
import { useDialog } from "./use-dialog";
import { showErrorToast } from "@/utils/toaster/toaster";

const service = new WorkflowService();

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

// a trigger and an end, not connected yet: the canvas opens on them
function startingDocument(): WorkflowDocument {
  return {
    schema: "workflow/1.0",
    nodes: [
      { id: newPartId("node"), type: "trigger", name: "", position: { x: 0, y: 0 }, config: defaultConfig("trigger") },
      { id: newPartId("node"), type: "end", name: "", position: { x: 0, y: 240 }, config: defaultConfig("end") },
    ],
    edges: [],
  };
}

/** Asks for a name and a description, creates the workflow and opens it. */
export function NewWorkflowDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("workflows.list.create");
  const tc = useTranslations("common");
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) return showErrorToast(t("nameRequired"));
    setBusy(true);
    try {
      const created = await service.create({
        name: name.trim(),
        description: description.trim() || null,
        document: startingDocument(),
      });
      router.push(`/workflow/${created.id}`);
      // stays busy: the page is going away
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : t("failed"));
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
        aria-labelledby="new-workflow-title"
        onSubmit={(e) => void submit(e)}
        className="w-full max-w-md max-h-full overflow-y-auto rounded-lg bg-card text-card-foreground border border-border shadow-lg p-6 flex flex-col gap-4"
      >
        <h2 id="new-workflow-title" className="text-lg font-semibold text-foreground">
          {t("title")}
        </h2>
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("name")}
          <input
            autoFocus
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("namePlaceholder")}
            disabled={busy}
            className={inputCls}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("description")}
          <textarea
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("descriptionPlaceholder")}
            disabled={busy}
            className={`${inputCls} resize-y`}
          />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 rounded-md border border-border bg-background text-sm text-foreground hover:bg-accent disabled:opacity-50"
          >
            {tc("cancel")}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t("creating") : t("submit")}
          </button>
        </div>
      </form>
    </div>
  );
}
