"use client";

import { useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { button, field, primaryButton } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import { showErrorToast } from "@/utils/toaster/toaster";

export const NAME_MAX = 120;
export const DESCRIPTION_MAX = 500;

/**
 * Asks for a dashboard's name and description. `onSubmit` closes the dialog
 * or leaves the page; when it throws, the dialog stays and says why.
 */
export function DashboardDialog({
  title, submit, submitting, name: firstName = "", description: firstDescription = "", onSubmit, onClose,
}: {
  title: string;
  submit: string;
  submitting: string;
  name?: string;
  description?: string;
  onSubmit: (name: string, description: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const t = useTranslations("visualisation.dialog");
  const tc = useTranslations("common");
  const titleId = useId();
  const [name, setName] = useState(firstName);
  const [description, setDescription] = useState(firstDescription);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  useDialog(box, onClose, !busy);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) return showErrorToast(t("nameRequired"));
    setBusy(true);
    try {
      // stays busy when it works: the dialog, or the page, is going away
      await onSubmit(name.trim(), description.trim() || null);
    } catch (err) {
      showErrorToast(err instanceof Error ? err.message : tc("unknownError"));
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
        aria-labelledby={titleId}
        onSubmit={(e) => void send(e)}
        className="flex max-h-full w-full max-w-md flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <h2 id={titleId} className="text-lg font-semibold text-foreground">
          {title}
        </h2>
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("name")}
          <input
            autoFocus
            value={name}
            maxLength={NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("namePlaceholder")}
            disabled={busy}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-foreground">
          {t("description")}
          <textarea
            rows={3}
            maxLength={DESCRIPTION_MAX}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={busy}
            className={`${field} resize-y`}
          />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={button}>
            {tc("cancel")}
          </button>
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? submitting : submit}
          </button>
        </div>
      </form>
    </div>
  );
}
