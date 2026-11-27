"use client";

import { GitBranch, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FormSection, SectionRoute } from "@/dto/form/form";
import { decodeTarget, encodeTarget, type BranchTarget } from "@/utils/form/branching";
import { readableForSection, starterRule } from "@/utils/form/conditions";
import ConditionEditor from "./condition-editor";
import { useLogicScope } from "./logic-context";

// A section's routes (T2.3.4): tried in order after the section, the first
// whose conditions hold says where to go. They read the section's own
// questions and earlier ones.
export default function RoutesEditor({
  section,
  targets,
  locked,
  onChange,
}: {
  section: FormSection;
  /** Later sections plus "End form". */
  targets: BranchTarget[];
  locked?: boolean;
  onChange: (routes: SectionRoute[] | null) => void;
}) {
  const t = useTranslations("builder.logic");
  const scope = useLogicScope();
  const routes = section.routes ?? [];
  if (!scope.enabled || (locked && routes.length === 0)) return null;
  const questions = readableForSection(scope.sections, scope.fields, section.id);
  const firstTarget = targets[0]?.value ?? "end";

  const setRoute = (index: number, route: SectionRoute | null) => {
    const next = route == null ? routes.filter((_, i) => i !== index) : routes.map((r, i) => (i === index ? route : r));
    onChange(next.length > 0 ? next : null);
  };

  return (
    <div className="flex flex-col gap-2 pt-2">
      <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
        <GitBranch className="h-3.5 w-3.5" />
        {t("routes")}
      </span>
      {routes.length > 0 && <p className="text-xs text-muted-foreground">{t("routesHint")}</p>}
      {routes.map((route, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-md border border-border bg-muted/20 p-2 sm:p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">{t("routeNumber", { number: i + 1 })}</span>
            {!locked && (
              <button
                type="button"
                onClick={() => setRoute(i, null)}
                aria-label={t("removeRoute")}
                className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
          <ConditionEditor
            rule={route.when}
            questions={questions}
            disabled={locked}
            // a route needs a rule: with no conditions left it holds for nobody
            onChange={(when) => setRoute(i, { ...route, when: when ?? false })}
          />
          <label className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3">
            <span className="text-xs text-muted-foreground shrink-0">{t("routeGoTo")}</span>
            <select
              value={encodeTarget(route.to)}
              disabled={locked}
              onChange={(e) => {
                const to = decodeTarget(e.target.value);
                if (to != null) setRoute(i, { ...route, to });
              }}
              className="w-full sm:w-72 px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary hover:bg-accent disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {!targets.some((x) => x.value === route.to) && <option value={encodeTarget(route.to)}>—</option>}
              {targets.map((x) => (
                <option key={encodeTarget(x.value)} value={encodeTarget(x.value)}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ))}
      {!locked && questions.length + scope.hiddenFields.length > 0 && (
        <button
          type="button"
          onClick={() =>
            onChange([...routes, { when: starterRule(questions, scope.hiddenFields) ?? false, to: firstTarget }])
          }
          className="inline-flex items-center gap-1.5 self-start px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("addRoute")}
        </button>
      )}
    </div>
  );
}
