"use client";

import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAuth } from "@/app/_providers/auth-provider";
import { EmployeePicker } from "@/components/employee-picker";
import {
  MAX_PEOPLE, type About, type ApproverRule, type EmployeeRule, type PersonRule, type RoleRule, type UnitHeadRule,
} from "@/dto/workflow/document";
import { CARD, focusBeside, ICON_BUTTON, REMOVE_BUTTON, SELECT, SMALL_BUTTON, INPUT, SelectSetting, Setting, SettingGroup, useSetting, Messages } from "./controls";
import { IdPicker } from "./id-picker";
import { useSettings } from "./settings-context";

type Kind = PersonRule["kind"];
const APPROVER_KINDS: Kind[] = ["manager", "unit_head", "role", "employee"];
const ABOUTS: About[] = ["requester", "subject"];
const MAX_LEVELS = 10;
// who may look across the whole organisation (cx-api modules/shared/lookup/route.py)
const ORGANISATION_PICKERS = ["employees:create", "employees:update", "units:create", "units:update"];

function newRule(kind: Kind, of: About = "requester"): PersonRule {
  switch (kind) {
    case "manager":
      return { kind, of, levels: 1 };
    case "unit_head":
      return { kind, of, unit_id: null };
    case "role":
      return { kind, of, role_id: null, unit_id: null };
    case "employee":
      return { kind, employee_id: null };
    case "requester":
      return { kind };
  }
}

/** `ordered`: they are asked one after the other, so they can be moved. */
export function PeopleEditor({
  anchor, label, hint, value, ordered, onChange, ...only
}: {
  anchor: string;
  label: string;
  hint?: string;
  ordered?: boolean;
} & (
  | { approvers: true; value: ApproverRule[]; onChange: (next: ApproverRule[]) => void }
  | { approvers?: false; value: PersonRule[]; onChange: (next: PersonRule[]) => void }
)) {
  const t = useTranslations("workflowSettings.people");
  const { readOnly } = useSettings();
  const add = useRef<HTMLButtonElement>(null);
  const approvers = only.approvers === true;
  // the card of an approver never offers the requester
  const send = onChange as (next: PersonRule[]) => void;
  const move = (from: number, to: number) => {
    const next = [...value];
    next.splice(to, 0, ...next.splice(from, 1));
    send(next);
  };

  return (
    <SettingGroup anchor={anchor} label={label} hint={hint}>
      {value.length === 0 && <p className="text-sm text-muted-foreground">{t("nobody")}</p>}
      {value.length > 0 && (
        <ol className="flex flex-col gap-2">
          {value.map((rule, i) => (
            <li key={i}>
              <PersonCard
                anchor={`${anchor}.${i}`}
                title={ordered ? t("turn", { number: i + 1 }) : t("person", { number: i + 1 })}
                rule={rule}
                approver={approvers}
                onChange={(next) => send(value.map((r, j) => (j === i ? next : r)))}
                actions={
                  !readOnly && (
                    <>
                      {ordered && (
                        <>
                          <button type="button" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={t("moveUp", { number: i + 1 })} title={t("moveUp", { number: i + 1 })} className={ICON_BUTTON}>
                            <ArrowUp className="h-4 w-4" />
                          </button>
                          <button type="button" disabled={i === value.length - 1} onClick={() => move(i, i + 1)} aria-label={t("moveDown", { number: i + 1 })} title={t("moveDown", { number: i + 1 })} className={ICON_BUTTON}>
                            <ArrowDown className="h-4 w-4" />
                          </button>
                        </>
                      )}
                      <button type="button" onClick={(e) => {
                        // the cards are kept by their place: only the last one's goes from the page
                        if (i === value.length - 1) focusBeside(e.currentTarget.closest("li"), add.current);
                        send(value.filter((_, j) => j !== i));
                      }} aria-label={t("remove", { number: i + 1 })} title={t("remove", { number: i + 1 })} className={REMOVE_BUTTON}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )
                }
              />
            </li>
          ))}
        </ol>
      )}
      {!readOnly && (value.length < MAX_PEOPLE ? (
        <button ref={add} type="button" onClick={() => send([...value, newRule("manager")])} className={SMALL_BUTTON}>
          <Plus className="h-3.5 w-3.5" />
          {t("add")}
        </button>
      ) : (
        <p className="text-xs text-muted-foreground">{t("max", { max: MAX_PEOPLE })}</p>
      ))}
    </SettingGroup>
  );
}

/** One person, or none yet. */
export function PersonSetting({
  anchor, label, value, onChange,
}: {
  anchor: string;
  label: string;
  value: PersonRule | null;
  onChange: (next: PersonRule | null) => void;
}) {
  const t = useTranslations("workflowSettings.people");
  const { readOnly } = useSettings();
  // the button that removed the person went with them
  const [removed, setRemoved] = useState(false);
  if (value) {
    return (
      <PersonCard
        anchor={anchor}
        title={label}
        rule={value}
        onChange={onChange}
        actions={
          !readOnly && (
            <button type="button" onClick={() => {
              setRemoved(true);
              onChange(null);
            }} aria-label={t("removeOne")} title={t("removeOne")} className={REMOVE_BUTTON}>
              <Trash2 className="h-4 w-4" />
            </button>
          )
        }
      />
    );
  }
  return (
    <SettingGroup anchor={anchor} label={label}>
      <p className="text-sm text-muted-foreground">{t("nobody")}</p>
      {!readOnly && (
        <button type="button" autoFocus={removed} onClick={() => onChange(newRule("manager"))} className={SMALL_BUTTON}>
          <Plus className="h-3.5 w-3.5" />
          {t("choose")}
        </button>
      )}
    </SettingGroup>
  );
}

function PersonCard({
  anchor, title, rule, approver, actions, onChange,
}: {
  anchor: string;
  title: string;
  rule: PersonRule;
  approver?: boolean;
  actions: React.ReactNode;
  onChange: (next: PersonRule) => void;
}) {
  const t = useTranslations("workflowSettings.people");
  const { id, messages, control } = useSetting(anchor, false);
  const kinds: Kind[] = approver ? APPROVER_KINDS : [...APPROVER_KINDS, "requester"];
  return (
    <div data-setting={anchor} tabIndex={-1} role="group" aria-labelledby={`${id}-title`} className={`${CARD} outline-none`}>
      <div className="flex items-center gap-1">
        <span id={`${id}-title`} className="me-auto text-xs font-medium text-muted-foreground">{title}</span>
        {actions}
      </div>
      <select
        {...control}
        aria-label={t("who")}
        value={rule.kind}
        onChange={(e) => onChange(newRule(e.target.value as Kind, "of" in rule ? rule.of : undefined))}
        className={SELECT}
      >
        {kinds.map((kind) => (
          <option key={kind} value={kind}>{t(`kind.${kind}`)}</option>
        ))}
      </select>
      <Messages id={id} messages={messages} />
      {rule.kind === "manager" && (
        <>
          <SelectSetting
            anchor={`${anchor}.levels`}
            label={t("levels")}
            value={String(rule.levels)}
            options={Array.from({ length: MAX_LEVELS }, (_, i) => ({ value: String(i + 1), label: t("level", { count: i + 1 }) }))}
            onChange={(levels) => onChange({ ...rule, levels: Number(levels) })}
          />
          <OfSetting anchor={anchor} label={t("managerOf")} value={rule.of} onChange={(of) => onChange({ ...rule, of })} />
        </>
      )}
      {rule.kind === "role" && (
        <Setting anchor={`${anchor}.role_id`} label={t("role")}>
          {(props) => (
            <IdPicker {...props} kind="roles" value={rule.role_id} placeholder={t("chooseRole")} onPick={(role_id) => onChange({ ...rule, role_id })} />
          )}
        </Setting>
      )}
      {(rule.kind === "unit_head" || rule.kind === "role") && <UnitSettings anchor={anchor} rule={rule} onChange={onChange} />}
      {rule.kind === "employee" && <EmployeeSetting anchor={`${anchor}.employee_id`} rule={rule} onChange={onChange} />}
    </div>
  );
}

function OfSetting({
  anchor, label, value, onChange,
}: {
  anchor: string;
  label: string;
  value: About;
  onChange: (of: About) => void;
}) {
  const t = useTranslations("workflowSettings.people");
  return (
    <SelectSetting
      anchor={`${anchor}.of`}
      label={label}
      value={value}
      options={ABOUTS.map((of) => ({ value: of, label: t(`of.${of}`) }))}
      onChange={onChange}
    />
  );
}

/** The unit whose head or role is meant: a chosen one, or that of a person. */
export function UnitSettings<R extends UnitHeadRule | RoleRule>({
  anchor, rule, onChange,
}: {
  anchor: string;
  rule: R;
  onChange: (next: R) => void;
}) {
  const t = useTranslations("workflowSettings.people");
  return (
    <>
      <Setting anchor={`${anchor}.unit_id`} label={t("unit")}>
        {(props) => (
          <IdPicker
            {...props}
            kind="units"
            value={rule.unit_id}
            placeholder={t("ownUnit")}
            clearable
            onPick={(unit_id) => onChange({ ...rule, unit_id })}
            onClear={() => onChange({ ...rule, unit_id: null })}
          />
        )}
      </Setting>
      {rule.unit_id === null && (
        <OfSetting anchor={anchor} label={t("unitOf")} value={rule.of} onChange={(of) => onChange({ ...rule, of })} />
      )}
    </>
  );
}

function EmployeeSetting({
  anchor, rule, onChange,
}: {
  anchor: string;
  rule: EmployeeRule;
  onChange: (next: EmployeeRule) => void;
}) {
  const t = useTranslations("workflowSettings.people");
  const { nameOf, onReferences, readOnly } = useSettings();
  const { isAdmin, permissions } = useAuth();
  const everyone = isAdmin || ORGANISATION_PICKERS.some((p) => permissions[p]);
  const { employee_id } = rule;
  const person = employee_id === null ? null : { id: employee_id, name: nameOf("employees", employee_id) };
  return (
    <Setting anchor={anchor} label={t("employee")} hint={!everyone && !readOnly ? t("ownUnitsOnly") : undefined}>
      {(control) =>
        readOnly ? (
          <input {...control} dir="auto" readOnly value={person?.name ?? t("notChosen")} className={INPUT} />
        ) : (
          <div role="group" aria-describedby={control["aria-describedby"]}>
            <EmployeePicker
              id={control.id}
              value={person}
              scope={everyone ? "organisation" : "units"}
              onChange={(next) => {
                if (next) onReferences("employees", next.id, next.name);
                onChange({ ...rule, employee_id: next?.id ?? null });
              }}
            />
          </div>
        )
      }
    </Setting>
  );
}
