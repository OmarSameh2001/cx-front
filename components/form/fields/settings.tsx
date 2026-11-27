"use client";

import type { ReactNode } from "react";

// Small inputs the question editors share. Values are kept as typed; the
// backend checks them on save.

const inputCls =
  "w-full px-3 py-2 rounded-md border border-border bg-background outline-none focus:border-primary text-sm text-foreground disabled:opacity-60";

export function NumberSetting({
  label,
  value,
  onChange,
  min,
  max,
  step,
  placeholder,
}: {
  label: string;
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number | "any";
  placeholder?: string;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <input
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step ?? "any"}
        value={value ?? ""}
        placeholder={placeholder}
        onChange={(e) => {
          const raw = e.target.value;
          onChange(raw === "" || !Number.isFinite(Number(raw)) ? null : Number(raw));
        }}
        className={inputCls}
      />
    </label>
  );
}

export function SelectSetting<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select
        value={String(value)}
        onChange={(e) => {
          const picked = options.find((o) => String(o.value) === e.target.value);
          if (picked) onChange(picked.value);
        }}
        className={inputCls}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TextSetting({
  label,
  value,
  onChange,
  maxLength,
  placeholder,
  type = "text",
}: {
  label: string;
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  maxLength?: number;
  placeholder?: string;
  type?: "text" | "url";
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <input
        type={type}
        value={value ?? ""}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        className={inputCls}
      />
    </label>
  );
}

export function CheckSetting({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-primary"
      />
      {label}
    </label>
  );
}

export function SettingsGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{children}</div>;
}

// A row of numbered dots, previewing a scale's points.
export function PointsPreview({ from, to }: { from: number; to: number }) {
  return (
    <div className="flex items-center gap-3 flex-wrap">
      {Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i).map((n) => (
        <div key={n} className="flex flex-col items-center gap-1">
          <span className="text-xs text-muted-foreground">{n}</span>
          <div className="h-5 w-5 rounded-full border-2 border-muted-foreground/40" />
        </div>
      ))}
    </div>
  );
}
