"use client";

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  arrayMove,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from "lucide-react";
import type { FormSection } from "@/dto/form/form";
import type { FormField } from "@/dto/form/form-field";
import {
  decodeTarget,
  encodeTarget,
  type BranchTarget,
} from "@/utils/form/branching";
import FieldCard from "./field-card";
import RoutesEditor from "./logic/routes-editor";
import { useTranslations } from "next-intl";
import { isGradable } from "@/utils/form/grading";

interface Props {
  section: FormSection;
  fields: FormField[];
  isExam: boolean;
  /** The form is scored (an exam, or a questionnaire with scoring on): show weights. */
  scored?: boolean;
  scoringMode?: "weight" | "percentage";
  /** Max allowed score_weight for this section (percentage mode only). */
  maxWeight?: number;
  /** 1-based position, so section numbers in the "go to" pickers are easy to match. */
  position: number;
  totalSections: number;
  /** Later sections plus "End form"; leave undefined where branching isn't allowed (exams). */
  branchTargets?: BranchTarget[];
  /** Form has responses: only the title and description can change. */
  locked?: boolean;
  activeFieldId: string | null;
  onUpdateSection: (patch: Partial<FormSection>) => void;
  onDeleteSection: () => void;
  onAddField: () => void;
  onUpdateField: (fieldId: string, patch: Partial<FormField>) => void;
  onDeleteField: (fieldId: string) => void;
  onDuplicateField: (fieldId: string) => void;
  onFocusField: (fieldId: string | null) => void;
  onReorderFields: (reorderedFields: FormField[]) => void;
  /** Moves the section one place up (-1) or down (1), without dragging. */
  onMoveSection?: (by: -1 | 1) => void;
  /** The other sections a question can move to, and the move (T2.11.3). */
  moveTargets?: { id: number; label: string }[];
  onMoveField?: (fieldId: string, sectionId: number) => void;
}


export default function SectionCard({
  section,
  fields,
  isExam,
  scored = isExam,
  scoringMode = "weight",
  maxWeight,
  position,
  totalSections,
  branchTargets,
  locked,
  activeFieldId,
  onUpdateSection,
  onDeleteSection,
  onAddField,
  onUpdateField,
  onDeleteField,
  onDuplicateField,
  onFocusField,
  onReorderFields,
  onMoveSection,
  moveTargets,
  onMoveField,
}: Props) {
  const t = useTranslations("builder");
  const gradableFields = fields.filter((f) => isGradable(f.type));
  const totalFieldScore = gradableFields.reduce((s, f) => s + f.score_weight, 0);
  const isLastSection = position === totalSections;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: `section-${section.id}` });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleFieldDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = fields.findIndex((f) => f.id === active.id);
    const newIndex = fields.findIndex((f) => f.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = arrayMove(fields, oldIndex, newIndex).map((f, i) => ({
      ...f,
      order: i,
    }));
    onReorderFields(reordered);
  };

  return (
    <div ref={setNodeRef} style={style} className="flex flex-col gap-3">
      {/* Section header card */}
      <div className="relative rounded-lg bg-card border border-border shadow-sm">
        {/* Section drag handle (section order is structure, frozen when locked) */}
        {!locked && (
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={t("dragSection")}
            className="absolute top-1 left-1/2 -translate-x-1/2 text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing p-1"
          >
            <GripVertical className="h-4 w-4 rotate-90" />
          </button>
        )}

        <div className="p-5 pt-7 flex flex-col gap-3">
          <div className="flex items-center gap-1">
            <span className="flex-1 text-xs font-medium text-muted-foreground uppercase tracking-wide">
              {t("sectionOf", { position, total: totalSections })}
            </span>
            {onMoveSection && !locked && (
              <>
                <button
                  type="button"
                  onClick={() => onMoveSection(-1)}
                  disabled={position === 1}
                  aria-label={t("moveSectionUp")}
                  title={t("moveSectionUp")}
                  className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onMoveSection(1)}
                  disabled={position === totalSections}
                  aria-label={t("moveSectionDown")}
                  title={t("moveSectionDown")}
                  className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
              </>
            )}
          </div>
          <div className="flex items-start gap-3 flex-col md:flex-row">
            <div className="flex-1 w-full flex flex-col gap-2">
              <input
                type="text"
                value={section.title}
                onChange={(e) => onUpdateSection({ title: e.target.value })}
                placeholder={t("sectionTitle")}
                aria-label={t("sectionTitle")}
                className="w-full bg-muted/40 hover:bg-muted/60 focus:bg-transparent border-b border-transparent focus:border-primary outline-none px-3 py-2 text-base font-medium text-foreground rounded-t-md transition"
              />
              <input
                type="text"
                value={section.description ?? ""}
                onChange={(e) =>
                  onUpdateSection({
                    description: e.target.value || null,
                  })
                }
                placeholder={t("sectionDescription")}
                aria-label={t("sectionDescription")}
                className="w-full bg-transparent border-b border-border focus:border-primary outline-none px-3 py-1 text-xs text-muted-foreground"
              />
            </div>

            {scored && (
              <div className="w-full min-w-0 md:w-40 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {scoringMode === "percentage" ? t("sectionPercent") : t("sectionWeight")}
                  </span>
                  {scoringMode === "percentage" && gradableFields.length > 0 && (
                    <span className={["text-xs", totalFieldScore > 100 ? "text-destructive" : "text-muted-foreground"].join(" ")}>
                      {t("questionsPercent", { percent: totalFieldScore })}
                    </span>
                  )}
                </div>
                {scoringMode === "percentage" ? (
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="1"
                      min={1}
                      max={maxWeight ?? 100}
                      value={section.score_weight}
                      disabled={locked}
                      onChange={(e) =>
                        onUpdateSection({
                          // the backend needs a weight above 0; going over the
                          // remaining budget shows in the red total instead
                          score_weight: Math.max(1, Math.min(maxWeight ?? 100, Number(e.target.value) || 0)),
                        })
                      }
                      className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed"
                    />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                ) : (
                  <input
                    type="number"
                    step="1"
                    min={1}
                    value={section.score_weight}
                    disabled={locked}
                    onChange={(e) =>
                      onUpdateSection({
                        score_weight: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-full min-w-0 px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                )}
              </div>
            )}

            {!locked && (
              <button
                type="button"
                onClick={onDeleteSection}
                aria-label={t("deleteSection")}
                className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60 mt-1"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>

          {branchTargets && (
            <label className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 pt-1">
              <span className="text-xs text-muted-foreground shrink-0">
                {t("afterSection")}
              </span>
              <select
                value={encodeTarget(section.next_section_id)}
                onChange={(e) =>
                  onUpdateSection({ next_section_id: decodeTarget(e.target.value) })
                }
                disabled={locked}
                className="w-full sm:w-72 px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="">
                  {isLastSection ? t("submitDefault") : t("nextDefault")}
                </option>
                {branchTargets.map((t) => (
                  <option key={encodeTarget(t.value)} value={encodeTarget(t.value)}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {branchTargets && (
            <RoutesEditor
              section={section}
              targets={branchTargets}
              locked={locked}
              onChange={(routes) => onUpdateSection({ routes })}
            />
          )}
        </div>
      </div>

      {/* Fields within this section */}
      <div className="ps-4 flex flex-col gap-3 border-s-2 border-border ms-2">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleFieldDragEnd}
        >
          <SortableContext
            items={fields.map((f) => f.id)}
            strategy={verticalListSortingStrategy}
          >
            {fields.map((field, index) => (
              <FieldCard
                key={field.id}
                field={field}
                onMove={(by) =>
                  onReorderFields(arrayMove(fields, index, index + by).map((f, i) => ({ ...f, order: i })))
                }
                canMoveUp={index > 0}
                canMoveDown={index < fields.length - 1}
                moveTargets={moveTargets}
                onMoveToSection={onMoveField ? (sectionId) => onMoveField(field.id, sectionId) : undefined}
                onChange={(patch) => onUpdateField(field.id, patch)}
                onDelete={() => onDeleteField(field.id)}
                onDuplicate={() => onDuplicateField(field.id)}
                isActive={activeFieldId === field.id}
                isExam={isExam}
                scored={scored}
                scoringMode={scoringMode}
                maxScore={scoringMode === "percentage" ? 100 - (totalFieldScore - field.score_weight) : undefined}
                onFocus={() => onFocusField(field.id)}
                locked={locked}
              />
            ))}
          </SortableContext>
        </DndContext>

        {!locked && (
          <button
            type="button"
            onClick={onAddField}
            className="flex items-center gap-2 px-4 py-2 rounded-lg border border-dashed border-border text-muted-foreground hover:text-foreground hover:border-primary hover:bg-muted/40 text-sm transition"
          >
            <Plus className="h-4 w-4" />
            {t("addQuestion")}
          </button>
        )}
      </div>
    </div>
  );
}
