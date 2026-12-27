"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import { field } from "@/components/workflow/canvas/styles";
import { MAX_VALUES } from "@/utils/visualisation/url-filters";

export interface PickOption {
  value: string;
  label: string;
}

// more than this and a search box helps
const SEARCH_FROM = 8;

/** A button that opens a list to tick several values of. */
export function MultiPick({
  label, anyLabel, options, value, onChange, disabled = false,
}: {
  label: string;
  // said when nothing is ticked
  anyLabel: string;
  options: PickOption[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("visualisation.pick");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const known = new Set(options.map((o) => o.value));
  // a value of a shared address this person has no name for can still be unticked
  const all = [...options, ...value.filter((v) => !known.has(v)).map((v) => ({ value: v, label: t("unknown") }))];
  const needle = search.trim().toLowerCase();
  const shown = needle ? all.filter((o) => o.label.toLowerCase().includes(needle)) : all;
  const picked = all.filter((o) => value.includes(o.value));
  const full = value.length >= MAX_VALUES;
  const text = picked.length === 0 ? anyLabel : picked.length === 1 ? picked[0].label : t("count", { count: picked.length });

  return (
    <div
      ref={box}
      className="relative min-w-0"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        // closes the list, not the dialog around it
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        setOpen(false);
        opener.current?.focus();
      }}
    >
      <button
        ref={opener}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${label}: ${text}`}
        onClick={() => {
          setSearch("");
          setOpen((o) => !o);
        }}
        className={`${field} flex cursor-pointer items-center justify-between gap-2 text-start`}
      >
        <bdi className="min-w-0 truncate">{text}</bdi>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      {open && (
        <div id={listId} role="group" aria-label={label} className="absolute start-0 top-full z-30 mt-1 w-full min-w-56 max-w-[calc(100vw-2rem)] rounded-md border border-border bg-popover text-popover-foreground shadow-lg">
          {all.length > SEARCH_FROM && (
            <div className="border-b border-border p-2">
              <input
                type="search"
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("search")}
                aria-label={t("search")}
                className={field}
              />
            </div>
          )}
          <ul className="max-h-60 overflow-y-auto py-1">
            {shown.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{t("nothing")}</li>}
            {shown.map((o) => {
              const on = value.includes(o.value);
              return (
                <li key={o.value}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-accent">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && full}
                      onChange={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
                      className="h-4 w-4 shrink-0 accent-primary"
                    />
                    <bdi className="min-w-0 break-words">{o.label}</bdi>
                  </label>
                </li>
              );
            })}
          </ul>
          {full && <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{t("full", { max: MAX_VALUES })}</p>}
          {value.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onChange([]);
                opener.current?.focus();
              }}
              className="w-full cursor-pointer border-t border-border px-3 py-2 text-start text-sm text-foreground hover:bg-accent"
            >
              {t("clear")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
