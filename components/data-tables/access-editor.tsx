"use client";

import { useTranslations } from "next-intl";

import type { Access } from "@/dto/data-table/data-table";
import type { LookupResult } from "@/dto/lookup/lookup";

/** Which roles may see the rows, and which may also change them. */
export function AccessEditor({ access, roles, disabled, onChange }: {
  access: Access;
  roles: LookupResult[];
  disabled: boolean;
  onChange: (access: Access) => void;
}) {
  const t = useTranslations("dataTables.access");
  const group = (kind: keyof Access) => {
    // a role deleted since, or past those listed: still shown, so it can be taken out
    const others = access[kind].filter((id) => !roles.some((r) => r.id === id)).map((id) => ({ id, name: t("unknown", { id }) }));
    return (
      <fieldset className="flex min-w-0 flex-col gap-1">
        <legend className="mb-1 text-xs text-muted-foreground">{t(kind)}</legend>
        <div className="flex flex-wrap gap-2">
          {[...roles, ...others].map((role) => (
            <label
              key={role.id}
              className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground hover:bg-accent has-[:checked]:border-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
            >
              <input
                type="checkbox"
                checked={access[kind].includes(role.id)}
                disabled={disabled}
                onChange={(e) => onChange({
                  ...access,
                  [kind]: e.target.checked ? [...access[kind], role.id].sort((a, b) => a - b) : access[kind].filter((id) => id !== role.id),
                })}
                className="h-4 w-4 accent-primary"
              />
              <bdi className="break-all">{role.name}</bdi>
            </label>
          ))}
        </div>
      </fieldset>
    );
  };
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{t("heading")}</h3>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>
      {group("read")}
      {group("write")}
    </div>
  );
}
