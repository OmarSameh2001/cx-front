"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, X } from "lucide-react";
import type { PersonLookupResult } from "@/dto/lookup/lookup";
import { LookupService } from "@/services/lookup/lookup";
import { LoadingLabel } from "@/components/loading/loading-label";

const lookupService = new LookupService();

export type PickedEmployee = { id: number; name: string };

// Picks one employee of the organisation (a manager, a unit head). By
// default it looks across the whole organisation, which needs the right to
// edit employees or units; scope "units" lists the caller's own units only.
// `excludeId` keeps someone out of the list (an employee can't manage
// themselves).
export function EmployeePicker({
  value,
  onChange,
  excludeId,
  placeholder,
  id,
  scope = "organisation",
}: {
  value: PickedEmployee | null;
  onChange: (next: PickedEmployee | null) => void;
  excludeId?: number | null;
  placeholder?: string;
  id?: string;
  scope?: "units" | "organisation";
}) {
  const t = useTranslations("common.employeePicker");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // the list goes with what has the focus in it
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<PersonLookupResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      setFailed(false);
      try {
        const data = await lookupService.employees(search || undefined, 20, scope);
        if (!cancelled) setResults(data.filter((p) => p.id !== excludeId));
      } catch {
        if (!cancelled) {
          setResults([]);
          setFailed(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, search, excludeId, scope]);

  return (
    <div className="relative" onKeyDown={(e) => {
      if (e.key !== "Escape" || !open) return;
      // only the list closes, not what it may be in
      e.stopPropagation();
      close();
    }}>
      <div className="flex items-center gap-1">
        <button
          ref={button}
          id={id}
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex-1 min-h-10 flex items-center gap-2 px-3 py-2 rounded-md border border-border bg-background hover:bg-accent text-sm text-foreground text-start"
        >
          <span className={value ? "" : "text-muted-foreground"}>{value ? value.name : placeholder ?? t("select")}</span>
          <ChevronDown className="h-4 w-4 ms-auto text-muted-foreground" />
        </button>
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange(null);
              button.current?.focus();
            }}
            aria-label={t("clear")}
            title={t("clear")}
            className="p-2 rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-destructive"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={close} />
          <div className="absolute inset-x-0 top-full mt-1 z-20 rounded-md border border-border bg-card text-foreground shadow-lg overflow-hidden">
            <div className="p-2 border-b border-border">
              <input
                autoFocus
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("search")}
                className="w-full px-2 py-1.5 rounded border border-border bg-background text-sm text-foreground"
              />
            </div>
            <ul className="max-h-60 overflow-y-auto py-1 text-sm">
              {loading ? (
                <li className="px-3 py-2 text-muted-foreground">
                  <LoadingLabel label={t("loading")} />
                </li>
              ) : failed ? (
                <li className="px-3 py-2 text-destructive">{t("failed")}</li>
              ) : results.length === 0 ? (
                <li className="px-3 py-2 text-muted-foreground">{t("none")}</li>
              ) : (
                results.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onChange({ id: p.id, name: p.name });
                        close();
                      }}
                      className="w-full text-start px-3 py-2 hover:bg-accent flex flex-col"
                    >
                      <span>{p.name}</span>
                      {p.unit_name && <span className="text-xs text-muted-foreground">{p.unit_name}</span>}
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
