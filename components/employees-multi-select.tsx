"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, X } from "lucide-react";
import type { LookupResult } from "@/dto/lookup/lookup";
import { LookupService } from "@/services/lookup/lookup";
import { LoadingLabel } from "@/components/loading/loading-label";

const lookupService = new LookupService();

// Picks employees of the caller's organisation by id; ids saved earlier get
// their names from the lookup (or show as #id when it doesn't list them).
export function EmployeesMultiSelect({
  value,
  onChange,
}: {
  value: number[];
  onChange: (next: number[]) => void;
}) {
  const t = useTranslations("builder.peoplePicker");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<LookupResult[]>([]);
  const [names, setNames] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);

  // names for ids saved earlier
  const missingNames = value.some((id) => !(id in names));
  useEffect(() => {
    if (!missingNames) return;
    let cancelled = false;
    lookupService
      .employees(undefined, 100)
      .then((people) => {
        if (!cancelled) setNames((prev) => ({ ...prev, ...Object.fromEntries(people.map((p) => [p.id, p.name])) }));
      })
      .catch(() => {
        // names stay as ids
      });
    return () => {
      cancelled = true;
    };
  }, [missingNames]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const data = await lookupService.employees(search || undefined);
        if (!cancelled) {
          setResults(data);
          setNames((prev) => ({ ...prev, ...Object.fromEntries(data.map((p) => [p.id, p.name])) }));
        }
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, search]);

  const selected = useMemo(() => new Set(value), [value]);
  const toggle = (id: number) => onChange(selected.has(id) ? value.filter((v) => v !== id) : [...value, id]);
  const nameOf = (id: number) => names[id] ?? `#${id}`;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full min-h-10 flex items-center gap-2 flex-wrap px-3 py-2 rounded-md border border-border bg-background hover:bg-muted/60 text-sm text-foreground"
      >
        {value.length === 0 ? (
          <span className="text-muted-foreground">{t("select")}</span>
        ) : (
          value.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground text-xs"
            >
              {nameOf(id)}
              <span
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    toggle(id);
                  }
                }}
                className="hover:text-destructive cursor-pointer"
                aria-label={t("remove", { name: nameOf(id) })}
              >
                <X className="h-3 w-3" />
              </span>
            </span>
          ))
        )}
        <ChevronDown className="h-4 w-4 ms-auto text-muted-foreground" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute inset-x-0 top-full mt-1 z-20 rounded-md border border-border bg-popover text-popover-foreground shadow-lg overflow-hidden">
            <div className="p-2 border-b border-border">
              <input
                autoFocus
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("search")}
                aria-label={t("search")}
                className="w-full px-2 py-1.5 rounded-md bg-background border border-border outline-none focus:border-primary text-sm"
              />
            </div>
            <ul className="max-h-60 overflow-y-auto">
              {loading && (
                <li className="px-3 py-2 text-sm text-muted-foreground">
                  <LoadingLabel label={tc("loading")} />
                </li>
              )}
              {!loading && results.length === 0 && (
                <li className="px-3 py-2 text-sm text-muted-foreground">{t("none")}</li>
              )}
              {!loading &&
                results.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => toggle(p.id)}
                      className={[
                        "flex items-center gap-2 w-full px-3 py-2 text-sm text-start hover:bg-accent hover:text-accent-foreground",
                        selected.has(p.id) ? "bg-accent/60 text-accent-foreground" : "",
                      ].join(" ")}
                    >
                      <input type="checkbox" readOnly checked={selected.has(p.id)} className="h-4 w-4 accent-primary" />
                      {p.name}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
