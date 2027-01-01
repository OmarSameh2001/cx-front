"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { LoadingLabel } from "@/components/loading/loading-label";
import type { LookupResult } from "@/dto/lookup/lookup";
import { HttpError } from "@/services/http";
import { LookupService } from "@/services/lookup/lookup";
import { useSettings } from "./settings-context";

const lookups = new LookupService();
// as many as are listed at once; the search finds the rest
const LIMIT = 50;

type Kind = "forms" | "roles" | "units" | "workflows" | "tables";

// workflows and tables are searched by what asks for them: which may be picked depends on the step
const search: Record<"forms" | "roles" | "units", (text?: string) => Promise<LookupResult[]>> = {
  forms: (text) => lookups.forms(text, LIMIT),
  roles: (text) => lookups.roles(text, LIMIT),
  units: (text) => lookups.units(text, LIMIT),
};

interface PickerProps {
  kind: Kind;
  value: number | null;
  placeholder: string;
  clearable?: boolean;
  onPick: (id: number, name: string) => void;
  onClear?: () => void;
  id?: string;
  disabled?: boolean;
  /** where no <label> names it */
  label?: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

type Find = (text?: string) => Promise<LookupResult[]>;

/** LookupPicker in the settings panel. The one stored shows by the name the
 * workflow came with, whether or not it is among them. */
export function IdPicker({ onPick, disabled, ...props }: PickerProps) {
  const { nameOf, onReferences, readOnly } = useSettings();
  return (
    <LookupPicker
      {...props}
      disabled={disabled || readOnly}
      name={props.value === null ? null : nameOf(props.kind, props.value)}
      onPick={(id, name) => {
        onReferences(props.kind, id, name);
        onPick(id, name);
      }}
    />
  );
}

/** Picks a form, a role or a unit from those the person may see, or what
 * `find` lists (the same function each time). `name`: of the one picked. */
export function LookupPicker({
  kind, value, name: picked, placeholder, clearable, onPick, onClear, id, disabled: off = false, label, find, ...aria
}: PickerProps & { name: string | null; find?: Find }) {
  const t = useTranslations("workflowSettings.picker");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // the list goes with what has the focus in it
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const [text, setText] = useState("");
  const [results, setResults] = useState<LookupResult[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed" | "denied">("loading");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setState("loading");
      try {
        const found = await (find ?? search[kind as keyof typeof search])(text.trim() || undefined);
        if (cancelled) return;
        setResults(found);
        setState("ready");
      } catch (error) {
        if (!cancelled) setState(error instanceof HttpError && error.status === 403 ? "denied" : "failed");
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, text, kind, find]);

  const name = value === null ? placeholder : (picked ?? "");
  const note = "px-3 py-2 text-muted-foreground";

  return (
    <div className="relative min-w-0 w-full" onKeyDown={(e) => {
      if (e.key !== "Escape" || !open) return;
      // only the list closes, not the sheet or the dialog it may be in
      e.stopPropagation();
      e.preventDefault();
      close();
    }}>
      <div className="flex items-center gap-1">
        <button
          {...aria}
          ref={button}
          id={id}
          type="button"
          disabled={off}
          aria-expanded={open}
          aria-label={label && `${label}: ${name}`}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-start text-sm text-foreground hover:bg-accent aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span dir="auto" className={`min-w-0 break-words ${value === null ? "text-muted-foreground" : ""}`}>{name}</span>
          <ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
        {clearable && value !== null && !off && (
          <button
            type="button"
            onClick={() => {
              onClear?.();
              button.current?.focus();
            }}
            aria-label={t("clear")}
            title={t("clear")}
            className="rounded-md border border-border p-2 text-muted-foreground hover:bg-accent hover:text-destructive"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      {open && !off && (
        <>
          <div className="fixed inset-0 z-10" onClick={close} />
          <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md border border-border bg-card text-foreground shadow-lg">
            <div className="border-b border-border p-2">
              <input
                autoFocus
                type="search"
                value={text}
                aria-label={t("search")}
                placeholder={t("search")}
                onChange={(e) => setText(e.target.value)}
                className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground"
              />
            </div>
            <ul className="max-h-60 overflow-y-auto py-1 text-sm">
              {state === "loading" ? (
                <li className={note}><LoadingLabel label={t("loading")} /></li>
              ) : state === "denied" ? (
                <li className={note}>{kind === "forms" ? t("formsDenied") : t("denied")}</li>
              ) : state === "failed" ? (
                <li className="px-3 py-2 text-destructive">{t("failed")}</li>
              ) : results.length === 0 ? (
                <li className={note}>{t("none")}</li>
              ) : (
                results.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      dir="auto"
                      aria-current={r.id === value || undefined}
                      onClick={() => {
                        onPick(r.id, r.name);
                        close();
                      }}
                      className="w-full break-words px-3 py-2 text-start hover:bg-accent aria-[current]:font-medium"
                    >
                      {r.name}
                    </button>
                  </li>
                ))
              )}
              {state === "ready" && results.length === LIMIT && <li className={`${note} text-xs`}>{t("more")}</li>}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
