"use client";

import { useRef } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { MAX_BRANCHES, newPartId, type Branch } from "@/dto/workflow/document";
import { CARD, focusBeside, ICON_BUTTON, INPUT, REMOVE_BUTTON, Setting, SettingGroup, SMALL_BUTTON } from "./controls";
import { RuleEditor } from "./rule-editor";
import { useSettings } from "./settings-context";

const AT = "config.branches";

export function BranchesEditor({ value, onChange }: { value: Branch[]; onChange: (next: Branch[]) => void }) {
  const t = useTranslations("workflowSettings.branches");
  const { readOnly } = useSettings();
  const add = useRef<HTMLButtonElement>(null);
  const change = (id: string, patch: Partial<Branch>) => onChange(value.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const move = (from: number, to: number) => {
    const next = [...value];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };

  return (
    <SettingGroup anchor={AT} label={t("title")} hint={t("hint")}>
      <ol className="flex flex-col gap-3">
        {value.map((branch, i) => (
          <li key={branch.id} className={CARD}>
            <div className="flex items-center gap-1">
              <span className="me-auto text-xs font-medium text-muted-foreground">{t("number", { number: i + 1 })}</span>
              {!readOnly && (
                <>
                  <button type="button" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={t("moveUp", { number: i + 1 })} title={t("moveUp", { number: i + 1 })} className={ICON_BUTTON}>
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button type="button" disabled={i === value.length - 1} onClick={() => move(i, i + 1)} aria-label={t("moveDown", { number: i + 1 })} title={t("moveDown", { number: i + 1 })} className={ICON_BUTTON}>
                    <ArrowDown className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={(e) => {
                    focusBeside(e.currentTarget.closest("li"), add.current);
                    onChange(value.filter((b) => b.id !== branch.id));
                  }} aria-label={t("remove", { number: i + 1 })} title={t("remove", { number: i + 1 })} className={REMOVE_BUTTON}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              )}
            </div>
            <Setting anchor={`${AT}.${i}.label`} label={t("label")}>
              {(control) => (
                <input {...control} dir="auto" maxLength={120} value={branch.label} placeholder={t("labelPlaceholder")} onChange={(e) => change(branch.id, { label: e.target.value })} className={INPUT} />
              )}
            </Setting>
            <RuleEditor anchor={`${AT}.${i}.when`} label={t("when")} rule={branch.when} onChange={(when) => change(branch.id, { when })} />
          </li>
        ))}
        <li className={CARD}>
          <span className="text-sm font-medium text-foreground">{t("otherwise")}</span>
          <p className="text-xs text-muted-foreground">{t("otherwiseHint")}</p>
        </li>
      </ol>
      {!readOnly && (value.length < MAX_BRANCHES ? (
        <button ref={add} type="button" onClick={() => onChange([...value, { id: newPartId("branch"), label: "", when: null }])} className={SMALL_BUTTON}>
          <Plus className="h-3.5 w-3.5" />
          {t("add")}
        </button>
      ) : (
        <p className="text-xs text-muted-foreground">{t("max", { max: MAX_BRANCHES })}</p>
      ))}
    </SettingGroup>
  );
}
