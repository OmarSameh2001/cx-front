"use client";

import { useId, useRef, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button } from "@/components/workflow/canvas/styles";
import { useDialog } from "@/components/workflow/list/use-dialog";
import type { Opened } from "./use-opened";

/** A dialog that reads what it shows first. */
export function DialogFrame<T>({
  title, hint, busy, opened, retry, onClose, footer, children,
}: {
  title: string;
  hint: string;
  busy: boolean;
  opened: Opened<T>;
  retry: () => void;
  onClose: () => void;
  // beside Close
  footer?: ReactNode;
  children: (read: T) => ReactNode;
}) {
  const t = useTranslations("visualisation.sharing");
  const tc = useTranslations("common");
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose, !busy);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
      <div
        ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <h2 id={titleId} className="text-lg font-semibold text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground">{hint}</p>
        {opened.state === "loading" ? (
          <p className="py-4 text-center text-sm text-muted-foreground"><LoadingLabel label={tc("loading")} /></p>
        ) : opened.state === "ready" ? (
          children(opened.read)
        ) : (
          <div role="alert" className="flex flex-col items-center gap-3 py-4">
            <p className="text-sm text-destructive">{(opened.state === "failed" && opened.message) || t("loadFailed")}</p>
            <button type="button" className={button} onClick={retry}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {tc("retry")}
            </button>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={button}>{tc("close")}</button>
          {footer}
        </div>
      </div>
    </div>
  );
}
