"use client";

// A picker question's answer (T2.10.10): a country, a city, a branch or an
// item of the organisation's own list, searched as it is typed. The answer
// is the item's code; its name is shown. A combobox: arrows move through the
// matches, Enter picks one, Escape closes the list.

import { useEffect, useId, useState } from "react";
import { Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";

import type { FormFieldRead } from "@/dto/form/form";
import type { LookupOption } from "@/dto/form/question-config";
import { FormService } from "@/services/form/form";
import { PublicService } from "@/services/public/public";
import { useAnswerOf } from "./answers-context";
import { useUploadContext } from "./upload-context";

const formService = new FormService();
const publicService = new PublicService();

interface Naming {
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:text-base";

export default function LookupAnswer({
  field,
  value,
  onChange,
  disabled,
  naming,
}: {
  field: FormFieldRead;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  naming?: Naming;
}) {
  const t = useTranslations("forms.lookup");
  const scope = useUploadContext();
  const answerOf = useAnswerOf();
  const listId = useId();
  const config = field.config ?? {};
  const code = typeof value === "string" && value ? value : null;
  // a city picker that follows a country question
  const pickedCountry = config.country_key ? answerOf(config.country_key) : null;
  const country = config.source === "city" ? config.country ?? (typeof pickedCountry === "string" ? pickedCountry : null) : null;
  const waitsForCountry = config.source === "city" && !!config.country_key && !country;

  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<LookupOption[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});

  // the options matching what is typed, or the name of an answer already
  // given (asked for by its code: a branch's code is its id, not its name)
  const wanted = open ? search : code && !names[code] ? code : null;
  useEffect(() => {
    if (wanted === null || !scope || (open && waitsForCountry)) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const params = open ? { search: wanted, country } : { codes: [wanted] };
        const found =
          scope.kind === "public"
            ? await publicService.lookupOptions(scope.token, field.id, params)
            : await formService.lookupOptions(scope.formId, field.id, params);
        if (cancelled) return;
        setNames((prev) => ({ ...prev, ...Object.fromEntries(found.map((o) => [o.code, o.label])) }));
        if (open) {
          setOptions(found);
          setActive(0);
        }
      } catch {
        if (!cancelled && open) setOptions([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, open ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [wanted, open, scope, field.id, country, waitsForCountry]);

  // a city of another country than the one now picked before it goes
  const strayCity =
    config.source === "city" && !!config.country_key && !!code && !(country && code.startsWith(`${country}-`));
  useEffect(() => {
    if (strayCity && !disabled) onChange(undefined);
  }, [strayCity, disabled, onChange]);

  const pick = (option: LookupOption) => {
    setNames((prev) => ({ ...prev, [option.code]: option.label }));
    onChange(option.code);
    setOpen(false);
    setSearch("");
  };

  if (code) {
    return (
      <div className="flex items-center gap-2 max-w-md">
        <span dir="auto" className="flex-1 min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground break-words">
          {names[code] ?? code}
        </span>
        {!disabled && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            aria-label={t("change")}
            title={t("change")}
            className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent pointer-coarse:p-3"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    );
  }

  if (waitsForCountry) {
    return <p className="text-sm text-muted-foreground">{t("countryFirst")}</p>;
  }

  return (
    <div className="relative max-w-md">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        value={search}
        placeholder={t(`placeholder.${config.source ?? "country"}`)}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setSearch(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, options.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && open && options[active]) {
            e.preventDefault();
            e.stopPropagation();
            pick(options[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        className={inputCls}
        {...naming}
      />
      {loading && <Loader2 className="absolute end-3 top-2.5 h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />}
      {open && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg"
        >
          {options.length === 0 && !loading && <li className="px-3 py-2 text-sm text-muted-foreground">{t("none")}</li>}
          {options.map((option, i) => (
            <li
              key={option.code}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // picked before the input's blur closes the list
              onMouseDown={(e) => {
                e.preventDefault();
                pick(option);
              }}
              onMouseEnter={() => setActive(i)}
              className={[
                "px-3 py-2 text-sm cursor-pointer pointer-coarse:min-h-11",
                i === active ? "bg-accent text-accent-foreground" : "text-foreground",
              ].join(" ")}
            >
              <bdi>{option.label}</bdi>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
