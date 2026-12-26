"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useSettings } from "./settings-context";

// The panel's building blocks: a setting with its label, hint and issues, all
// tied together for screen readers. `anchor` is the path of what it sets
// (issues.ts); node-settings.tsx scrolls to it by data-setting.

export const INPUT =
  "w-full min-w-0 px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary aria-invalid:border-destructive disabled:opacity-60 disabled:cursor-not-allowed";
export const SELECT = `${INPUT} hover:bg-accent`;
export const SMALL_BUTTON =
  "inline-flex items-center gap-1.5 self-start px-2 py-1.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed";
export const ICON_BUTTON =
  "p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed";
export const REMOVE_BUTTON =
  "p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed";
export const CARD = "flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3";
const LABEL = "text-sm font-medium text-foreground";

export interface ControlProps {
  id: string;
  disabled: boolean;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

export function useSetting(anchor: string, hint: boolean, problem?: string | null) {
  const { placed, prefix, readOnly } = useSettings();
  const id = `${prefix}${anchor.replaceAll(".", "-")}`;
  const messages = [...(problem ? [problem] : []), ...(placed.get(anchor) ?? [])];
  const describedBy = [hint && `${id}-hint`, messages.length > 0 && `${id}-issues`].filter(Boolean).join(" ") || undefined;
  const control: ControlProps = {
    id, disabled: readOnly, "aria-invalid": messages.length > 0 || undefined, "aria-describedby": describedBy,
  };
  return { id, messages, describedBy, control };
}

export function Messages({ id, messages }: { id: string; messages: string[] }) {
  if (messages.length === 0) return null;
  return (
    <ul id={`${id}-issues`} className="flex flex-col gap-1 text-xs text-destructive">
      {messages.map((m) => (
        <li key={m} dir="auto">{m}</li>
      ))}
    </ul>
  );
}

const Hint = ({ id, children }: { id: string; children: ReactNode }) => (
  <p id={`${id}-hint`} className="text-xs text-muted-foreground">{children}</p>
);

/** One labelled control. */
export function Setting({
  anchor, label, hint, problem, children,
}: {
  anchor: string;
  label: string;
  hint?: ReactNode;
  /** what is wrong with what is being typed, before anything is sent */
  problem?: string | null;
  children: (control: ControlProps) => ReactNode;
}) {
  const { id, messages, control } = useSetting(anchor, !!hint, problem);
  return (
    <div data-setting={anchor} tabIndex={-1} className="flex min-w-0 flex-col gap-1.5 outline-none">
      <label htmlFor={id} className={LABEL}>{label}</label>
      {children(control)}
      {hint && <Hint id={id}>{hint}</Hint>}
      <Messages id={id} messages={messages} />
    </div>
  );
}

/** Several controls under one title. */
export function SettingGroup({
  anchor, label, hint, children,
}: {
  anchor: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  const { id, messages, describedBy } = useSetting(anchor, !!hint);
  return (
    <div
      role="group"
      data-setting={anchor}
      tabIndex={-1}
      aria-labelledby={`${id}-label`}
      aria-describedby={describedBy}
      className="flex min-w-0 flex-col gap-2 outline-none"
    >
      <span id={`${id}-label`} className={LABEL}>{label}</span>
      {hint && <Hint id={id}>{hint}</Hint>}
      <Messages id={id} messages={messages} />
      {children}
    </div>
  );
}

export function SelectSetting<V extends string>({
  anchor, label, hint, value, options, onChange,
}: {
  anchor: string;
  label: string;
  hint?: ReactNode;
  value: V;
  options: { value: V; label: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <Setting anchor={anchor} label={label} hint={hint}>
      {(control) => (
        <select {...control} value={value} onChange={(e) => onChange(e.target.value as V)} className={SELECT}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
    </Setting>
  );
}

/** One choice of a few, each with a line that explains it. */
export function RadioSetting<V extends string>({
  anchor, label, hint, value, options, onChange,
}: {
  anchor: string;
  label: string;
  hint?: ReactNode;
  value: V | null;
  options: { value: V; label: string; hint?: string }[];
  onChange: (value: V) => void;
}) {
  const { id, messages, describedBy } = useSetting(anchor, !!hint);
  const { readOnly } = useSettings();
  return (
    <div
      role="radiogroup"
      data-setting={anchor}
      tabIndex={-1}
      aria-labelledby={`${id}-label`}
      aria-describedby={describedBy}
      aria-invalid={messages.length > 0 || undefined}
      className="flex min-w-0 flex-col gap-2 outline-none"
    >
      <span id={`${id}-label`} className={LABEL}>{label}</span>
      {hint && <Hint id={id}>{hint}</Hint>}
      {options.map((o) => (
        <label
          key={o.value}
          className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-60"
        >
          <input
            type="radio"
            name={id}
            checked={value === o.value}
            disabled={readOnly}
            aria-describedby={o.hint ? `${id}-${o.value}` : undefined}
            onChange={() => onChange(o.value)}
            className="mt-0.5 accent-primary"
          />
          <span className="min-w-0">
            {o.label}
            {o.hint && <span id={`${id}-${o.value}`} className="block text-xs text-muted-foreground">{o.hint}</span>}
          </span>
        </label>
      ))}
      <Messages id={id} messages={messages} />
    </div>
  );
}

export function CheckboxSetting({
  anchor, label, hint, checked, onChange,
}: {
  anchor: string;
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { id, messages, control } = useSetting(anchor, !!hint);
  return (
    <div data-setting={anchor} tabIndex={-1} className="flex min-w-0 flex-col gap-1.5 outline-none">
      <label className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-60">
        <input
          {...control}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 accent-primary"
        />
        {label}
      </label>
      {hint && <Hint id={id}>{hint}</Hint>}
      <Messages id={id} messages={messages} />
    </div>
  );
}

/** A number that is sent only while it is one the API takes; what is typed
 * in between stays here. */
export function useNumberDraft(value: number, valid: (n: number) => boolean, onChange: (n: number) => void) {
  const [draft, setDraft] = useState(String(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    // not while "1.0" is being typed on the way to "1.05"
    if (draft === "" || Number(draft) !== value) setDraft(String(value));
  }
  const ok = (text: string) => text.trim() !== "" && Number.isFinite(Number(text)) && valid(Number(text));
  return {
    invalid: !ok(draft),
    input: {
      type: "number" as const,
      value: draft,
      onChange: (e: { target: { value: string } }) => {
        setDraft(e.target.value);
        if (ok(e.target.value) && Number(e.target.value) !== value) onChange(Number(e.target.value));
      },
    },
  };
}

export function NumberSetting({
  anchor, label, hint, value, min, max, onChange,
}: {
  anchor: string;
  label: string;
  hint?: ReactNode;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const t = useTranslations("workflowSettings");
  const { invalid, input } = useNumberDraft(value, (n) => Number.isInteger(n) && n >= min && n <= max, onChange);
  return (
    <Setting anchor={anchor} label={label} hint={hint} problem={invalid ? t("numberRange", { min, max }) : null}>
      {(control) => <input {...control} {...input} min={min} max={max} step={1} className={INPUT} />}
    </Setting>
  );
}

/** Before an item of a list is removed: the focus goes to the one after it, or
 * before it, or to the button that adds one, as it would be lost with it. */
export function focusBeside(item: Element | null, add: HTMLElement | null) {
  const field = (li?: Element | null) => li?.querySelector<HTMLElement>("input:enabled, select:enabled");
  (field(item?.nextElementSibling) ?? field(item?.previousElementSibling) ?? add)?.focus();
}
