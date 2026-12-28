"use client";

import { useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

// as many as are listed at once; the search finds the rest
const LIMIT = 50;

/** "Africa/Cairo" as people look for it: "africa cairo". */
const words = (zone: string) => zone.toLowerCase().replace(/[/_]/g, " ");

export function TimezonePicker({ value, onPick, id, disabled, ...aria }: {
  value: string;
  onPick: (zone: string) => void;
  id: string;
  disabled?: boolean;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}) {
  const t = useTranslations("organisation.calendar");
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  // the one saved is listed whether or not this browser knows it
  const zones = useMemo(() => [...new Set([value, "UTC", ...Intl.supportedValuesOf("timeZone")])], [value]);
  const wanted = words(text.trim());
  const found = zones.filter((z) => words(z).includes(wanted)).slice(0, LIMIT);

  const close = () => {
    setOpen(false);
    setText("");
    button.current?.focus();
  };

  return (
    <div className="relative w-full min-w-0" onKeyDown={(e) => {
      if (e.key !== "Escape" || !open) return;
      e.stopPropagation();
      close();
    }}>
      <button
        {...aria}
        ref={button}
        id={id}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-start text-sm text-foreground hover:bg-accent aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-60"
      >
        <bdi className="min-w-0 break-words">{value.replaceAll("_", " ")}</bdi>
        <ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
      {open && !disabled && (
        <>
          <div className="fixed inset-0 z-10" onClick={close} />
          <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md border border-border bg-card text-foreground shadow-lg">
            <div className="border-b border-border p-2">
              <input
                autoFocus
                type="search"
                value={text}
                aria-label={t("timezoneSearch")}
                placeholder={t("timezoneSearch")}
                onChange={(e) => setText(e.target.value)}
                // Enter picks the only one left, and never sends the form around it
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (found.length === 1) {
                    onPick(found[0]);
                    close();
                  }
                }}
                className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground"
              />
            </div>
            <ul className="max-h-60 overflow-y-auto py-1 text-sm">
              {found.length === 0 && <li className="px-3 py-2 text-muted-foreground">{t("timezoneNone")}</li>}
              {found.map((zone) => (
                <li key={zone}>
                  <button
                    type="button"
                    aria-current={zone === value || undefined}
                    onClick={() => {
                      onPick(zone);
                      close();
                    }}
                    className="w-full break-words px-3 py-2 text-start hover:bg-accent aria-[current]:font-medium"
                  >
                    <bdi>{zone.replaceAll("_", " ")}</bdi>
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
