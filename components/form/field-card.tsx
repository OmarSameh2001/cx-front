"use client";

import { useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Copy,
  GripVertical,
  Trash2,
  Type,
  CircleDot,
  ListChecks,
  ToggleLeft,
  Calendar,
  Phone,
  Mail,
  Upload,
  BarChart3,
  AlignLeft,
  ChevronDownSquare,
  Hash,
  Gauge,
  Star,
  Grid3x3,
  LayoutGrid,
  Table2,
  Banknote,
  SlidersHorizontal,
  Images,
  Clock,
  Heading,
  Pilcrow,
  Image as ImageIcon,
  Video,
  ListOrdered,
  ArrowDown,
  ArrowUp,
  MapPin,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  FIELD_TYPE_GROUPS,
  isDisplayType,
  isGridType,
  splitChoices,
  withDefaultsForType,
  type FieldType,
  type FormField,
} from "@/dto/form/form-field";
import SingleChoice from "./fields/single/single-choice";
import MultiChoice from "./fields/multi/multi-choice";
import BooleanField from "./fields/boolean/boolean";
import TextField from "./fields/text/text";
import DateField from "./fields/date/date";
import PhoneField from "./fields/phone/phone";
import EmailField from "./fields/email/email";
import FileField from "./fields/file/file";
import ScaleField from "./fields/scale/scale";
import { NpsField, RatingField } from "./fields/rating/rating";
import { CurrencyField, LongTextField, NumberField, SliderField, TimeField } from "./fields/number/number";
import GridField from "./fields/grid/grid";
import { ImageBlockField, QuestionPicture, TextBlockField, VideoBlockField } from "./fields/blocks/blocks";
import {
  AcceptedAnswersInput,
  ChoiceSettings,
  DateSettings,
  FileCountSetting,
  GridKeyInput,
  GridSettings,
  LookupSettings,
  RankingKeyInput,
  RankingSettings,
  RatingIconSetting,
  TimeModeSetting,
  ValidationEditor,
} from "./fields/more-settings";
import VisibilityEditor from "./logic/visibility-editor";
import RequiredIfEditor from "./logic/required-if-editor";
import PointsEditor from "./points-editor";
import FeedbackEditor from "./feedback-editor";
import TagsEditor from "./tags-editor";
import { FEEDBACK_TYPES, POINT_TYPES, hasAnswerKey, isGradable, isGradedByHand } from "@/utils/form/grading";
import type { OptionRename } from "@/utils/form/branching";
import { useTypeDefaults } from "@/utils/form/use-type-defaults";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  isActive?: boolean;
  isExam?: boolean;
  /** The form is scored (an exam, or a questionnaire with scoring on): show grading. */
  scored?: boolean;
  scoringMode?: "weight" | "percentage";
  /** Max allowed score_weight for this field (used in percentage mode to cap at remaining budget). */
  maxScore?: number;
  onFocus?: () => void;
  /** Form has responses: only the question, help text, required flag and order can change. */
  locked?: boolean;
  /** Moves the question one place up (-1) or down (1): dragging has buttons that do the same (WCAG 2.2 2.5.7). */
  onMove?: (by: -1 | 1) => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  /** The other sections the question can move to (T2.11.3); none: no picker. */
  moveTargets?: { id: number; label: string }[];
  onMoveToSection?: (sectionId: number) => void;
}

const TYPE_ICONS: Record<FieldType, React.ComponentType<{ className?: string }>> = {
  single_choice: CircleDot,
  multi_choice: ListChecks,
  boolean: ToggleLeft,
  text: Type,
  date: Calendar,
  phone_number: Phone,
  email: Mail,
  file: Upload,
  scale: BarChart3,
  long_text: AlignLeft,
  dropdown: ChevronDownSquare,
  number: Hash,
  nps: Gauge,
  rating: Star,
  likert: Table2,
  choice_grid: Grid3x3,
  checkbox_grid: LayoutGrid,
  currency: Banknote,
  slider: SlidersHorizontal,
  image_choice: Images,
  time: Clock,
  ranking: ListOrdered,
  lookup: MapPin,
  heading: Heading,
  paragraph: Pilcrow,
  image: ImageIcon,
  video: Video,
};

function RightAnswerInput({
  field,
  onChange,
  renaming,
}: {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  /** Option being edited: the answer still stores its old text until blur. */
  renaming?: OptionRename | null;
}) {
  const t = useTranslations("builder");
  const tc = useTranslations("common");
  if (field.type === "boolean") {
    const value = field.right_answer ?? "";
    return (
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t("correctAnswer")}</span>
        <select
          value={value}
          onChange={(e) => onChange({ right_answer: e.target.value || undefined })}
          className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
        >
          <option value="">—</option>
          <option value="true">{tc("yes")}</option>
          <option value="false">{tc("no")}</option>
        </select>
      </label>
    );
  }
  if (field.type === "single_choice" || field.type === "dropdown") {
    const options = field.options ?? [];
    const value =
      renaming && field.right_answer === renaming.from ? renaming.to : field.right_answer ?? "";
    return (
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t("correctAnswer")}</span>
        <select
          value={value}
          onChange={(e) => onChange({ right_answer: e.target.value || undefined })}
          className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
        >
          <option value="">—</option>
          {/* options can briefly share a text while one is being renamed */}
          {options.map((o, i) => (
            <option key={i} value={o}>
              {o}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (field.type === "multi_choice") {
    const options = field.options ?? [];
    const shown = (answer: string) =>
      renaming && answer === renaming.from.trim() ? renaming.to.trim() : answer;
    // while an option is renamed the answer still stores its old text
    const known = renaming ? [...options, renaming.from] : options;
    const selected = new Set(
      splitChoices(field.right_answer ?? "", known)
        .map((s) => shown(s))
        .filter(Boolean)
    );
    const toggle = (text: string) => {
      const opt = text.trim();
      if (selected.has(opt)) selected.delete(opt);
      else selected.add(opt);
      const joined = Array.from(selected).join(",");
      onChange({ right_answer: joined || undefined });
    };
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          {t("correctAnswers")}
        </span>
        <div className="flex flex-wrap gap-1">
          {options.map((o, i) => (
            <button
              type="button"
              key={i}
              onClick={() => toggle(o)}
              className={[
                "px-2 py-1 rounded-full text-xs border",
                selected.has(o.trim())
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-foreground border-border hover:bg-muted/60",
              ].join(" ")}
            >
              {o}
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (field.type === "choice_grid" || field.type === "checkbox_grid") {
    return <GridKeyInput field={field} onChange={onChange} />;
  }
  if (field.type === "ranking") {
    return <RankingKeyInput field={field} onChange={onChange} />;
  }
  if (field.type === "text") {
    return (
      <>
      <AcceptedAnswersInput field={field} onChange={onChange} />
      <label className="flex flex-col gap-1 sm:col-span-2">
        <span className="text-xs text-muted-foreground">{t("referenceAnswer")}</span>
        <textarea
          value={field.right_answer ?? ""}
          onChange={(e) => onChange({ right_answer: e.target.value || undefined })}
          rows={2}
          placeholder={t("referencePlaceholder")}
          className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary resize-y"
        />
        <span className="text-xs text-muted-foreground">
          {t("referenceHint")}
        </span>
      </label>
      </>
    );
  }
  return null;
}

// what a respondent sees of a picker: a box to search in
function LookupPreview() {
  const t = useTranslations("builder.lookup");
  return (
    <div className="border-b border-dashed border-border w-full max-w-md">
      <span className="text-sm text-muted-foreground italic">{t("preview")}</span>
    </div>
  );
}

// a question's editor with the settings below it
function WithSettings({ children, settings }: { children: React.ReactNode; settings: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      {children}
      {settings}
    </div>
  );
}

function FieldBody({
  field,
  onChange,
  locked,
  onRenaming,
}: {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  locked?: boolean;
  onRenaming?: (rename: OptionRename | null) => void;
}) {
  switch (field.type) {
    case "single_choice":
      return (
        <WithSettings settings={<ChoiceSettings field={field} onChange={onChange} />}>
          <SingleChoice
            field={field}
            onChange={onChange}
            locked={locked}
            onRenaming={onRenaming}
          />
        </WithSettings>
      );
    case "multi_choice":
      return (
        <WithSettings settings={<ChoiceSettings field={field} onChange={onChange} />}>
          <MultiChoice
            field={field}
            onChange={onChange}
            locked={locked}
            onRenaming={onRenaming}
          />
        </WithSettings>
      );
    case "boolean":
      return <BooleanField />;
    case "text":
      return (
        <WithSettings settings={<ValidationEditor field={field} onChange={onChange} kinds={["number", "text", "length", "regex"]} />}>
          <TextField />
        </WithSettings>
      );
    case "date":
      return (
        <WithSettings settings={<DateSettings field={field} onChange={onChange} />}>
          <DateField />
        </WithSettings>
      );
    case "phone_number":
      return <PhoneField />;
    case "email":
      return <EmailField />;
    case "file":
      return (
        <WithSettings settings={<FileCountSetting field={field} onChange={onChange} />}>
          <FileField field={field} onChange={onChange} locked={locked} />
        </WithSettings>
      );
    case "scale":
      return <ScaleField field={field} onChange={onChange} />;
    case "dropdown":
      return (
        <WithSettings settings={<ChoiceSettings field={field} onChange={onChange} />}>
          <SingleChoice field={field} onChange={onChange} locked={locked} onRenaming={onRenaming} marker="number" />
        </WithSettings>
      );
    case "image_choice":
      return (
        <div className="flex flex-col gap-3">
          <SingleChoice
            field={field}
            onChange={onChange}
            locked={locked}
            onRenaming={onRenaming}
            marker={field.config?.multiple ? "square" : "circle"}
            pictures
          />
          <ImageChoiceMultiple field={field} onChange={onChange} />
          <ChoiceSettings field={field} onChange={onChange} />
        </div>
      );
    case "long_text":
      return (
        <WithSettings settings={<ValidationEditor field={field} onChange={onChange} kinds={["length", "regex"]} />}>
          <LongTextField field={field} onChange={onChange} />
        </WithSettings>
      );
    case "number":
      return <NumberField field={field} onChange={onChange} />;
    case "currency":
      return <CurrencyField field={field} onChange={onChange} />;
    case "slider":
      return <SliderField field={field} onChange={onChange} />;
    case "nps":
      return <NpsField field={field} onChange={onChange} />;
    case "rating":
      return (
        <WithSettings settings={<RatingIconSetting field={field} onChange={onChange} />}>
          <RatingField field={field} onChange={onChange} />
        </WithSettings>
      );
    case "time":
      return (
        <WithSettings settings={<TimeModeSetting field={field} onChange={onChange} />}>
          <TimeField />
        </WithSettings>
      );
    case "lookup":
      return (
        <WithSettings settings={<LookupSettings field={field} onChange={onChange} />}>
          <LookupPreview />
        </WithSettings>
      );
    case "ranking":
      return (
        <WithSettings settings={<RankingSettings field={field} onChange={onChange} />}>
          <SingleChoice field={field} onChange={onChange} locked={locked} onRenaming={onRenaming} marker="number" />
        </WithSettings>
      );
    case "likert":
    case "choice_grid":
    case "checkbox_grid":
      return (
        <WithSettings settings={<GridSettings field={field} onChange={onChange} />}>
          <GridField field={field} onChange={onChange} locked={locked} />
        </WithSettings>
      );
    case "heading":
    case "paragraph":
      return <TextBlockField field={field} />;
    case "image":
      return <ImageBlockField field={field} onChange={onChange} locked={locked} />;
    case "video":
      return <VideoBlockField field={field} onChange={onChange} />;
  }
}

function ImageChoiceMultiple({ field, onChange }: { field: FormField; onChange: (patch: Partial<FormField>) => void }) {
  const t = useTranslations("builder");
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none w-fit">
      <input
        type="checkbox"
        checked={!!field.config?.multiple}
        onChange={(e) => onChange({ config: { ...(field.config ?? {}), multiple: e.target.checked } })}
        className="h-4 w-4 accent-primary"
      />
      {t("allowSeveral")}
    </label>
  );
}

export default function FieldCard({
  field,
  onChange,
  onDelete,
  onDuplicate,
  isActive,
  isExam,
  scored = isExam,
  scoringMode = "weight",
  maxScore,
  onFocus,
  locked,
  onMove,
  canMoveUp = false,
  canMoveDown = false,
  moveTargets,
  onMoveToSection,
}: Props) {
  const t = useTranslations("builder");
  const tt = t;
  const typeDefaults = useTypeDefaults();
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState<OptionRename | null>(null);

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: field.id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const handleTypeChange = (type: FieldType) => {
    const next = withDefaultsForType(field, type, typeDefaults(type));
    // rules are keyed by the old type's answers, so they can't carry over
    if (type !== field.type) next.branching = undefined;
    // a chosen option isn't a reference answer, nor the other way round
    if ((type === "text") !== (field.type === "text")) next.right_answer = undefined;
    onChange(next);
    setTypeMenuOpen(false);
  };

  const TypeIcon = TYPE_ICONS[field.type];
  const display = isDisplayType(field.type);
  // a picture with the question: always on blocks' own editors, else when open or set
  const pictureKey = field.type === "file" ? "image_ref" : "image";
  const showPicture = !display && (isActive || !!field.config?.[pictureKey]);

  return (
    <div
      ref={setNodeRef}
      id={`field-card-${field.id}`}
      style={style}
      onClick={onFocus}
      className={[
        "relative rounded-lg bg-card text-card-foreground border shadow-sm",
        "transition-shadow",
        isActive
          ? "border-s-4 border-s-primary shadow-md"
          : "border-border hover:shadow-md",
      ].join(" ")}
    >
      {/* Drag handle */}
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={t("dragToReorder")}
        className="absolute top-1 left-1/2 -translate-x-1/2 text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing p-1"
      >
        <GripVertical className="h-4 w-4 rotate-90" />
      </button>

      <div className="p-4 pt-7 sm:p-6 sm:pt-7 flex flex-col gap-4">
        {/* Header: question + type selector */}
        <div className="flex items-start gap-3 flex-col md:flex-row">
          <div className="w-full min-w-0 flex-1 flex flex-col gap-2">
            <input
              type="text"
              value={field.question}
              onChange={(e) => onChange({ question: e.target.value })}
              placeholder={display ? t(field.type === "heading" ? "headingText" : "blockTitle") : t("question")}
              aria-label={display ? t(field.type === "heading" ? "headingText" : "blockTitle") : t("question")}
              className={[
                "w-full bg-muted/40 hover:bg-muted/60 focus:bg-transparent border-b border-transparent focus:border-primary outline-none px-3 py-2 text-foreground rounded-t-md transition",
                field.type === "heading" ? "text-lg font-semibold" : "text-base",
              ].join(" ")}
            />
            {field.type === "paragraph" ? (
              <textarea
                value={field.help_text ?? ""}
                onChange={(e) => onChange({ help_text: e.target.value })}
                placeholder={t("paragraphText")}
                aria-label={t("paragraphText")}
                rows={3}
                className="w-full bg-transparent border border-border rounded-md focus:border-primary outline-none px-3 py-2 text-sm text-foreground resize-y"
              />
            ) : (
              (isActive || field.help_text) && (
                <input
                  type="text"
                  value={field.help_text ?? ""}
                  onChange={(e) => onChange({ help_text: e.target.value })}
                  placeholder={t("descriptionOptional")}
                  aria-label={t("descriptionOptional")}
                  className="w-full bg-transparent border-b border-border focus:border-primary outline-none px-3 py-1 text-xs text-muted-foreground"
                />
              )
            )}
          </div>

          {/* Type selector */}
          <div className="relative w-full md:w-auto">
            <button
              type="button"
              disabled={locked}
              onClick={(e) => {
                e.stopPropagation();
                setTypeMenuOpen((v) => !v);
              }}
              className="flex items-center gap-2 px-3 py-2 rounded-md border border-border bg-background hover:bg-muted/60 text-sm text-foreground w-full md:w-auto md:min-w-[180px] disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-background"
            >
              <TypeIcon className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-start">
                {t(`fieldType.${field.type}`)}
              </span>
            </button>
            {typeMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-10"
                  onClick={() => setTypeMenuOpen(false)}
                />
                <ul className="absolute end-0 top-full mt-1 z-20 w-60 max-w-full md:max-w-none max-h-[60vh] overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg">
                  {FIELD_TYPE_GROUPS.map((group) => (
                    <li key={group.key} className="border-b border-border last:border-b-0">
                      <span className="block px-3 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        {tt(`fieldGroup.${group.key}`)}
                      </span>
                      <ul>
                        {group.types.map((type) => {
                          const Icon = TYPE_ICONS[type];
                          return (
                            <li key={type}>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleTypeChange(type);
                                }}
                                className={[
                                  "flex items-center gap-2 w-full px-3 py-2 text-sm text-start hover:bg-accent hover:text-accent-foreground",
                                  type === field.type ? "bg-accent/60 text-accent-foreground" : "",
                                ].join(" ")}
                              >
                                <Icon className="h-4 w-4 text-muted-foreground" />
                                {tt(`fieldType.${type}`)}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>

        {/* Options, grading and conditions are structure: frozen when locked */}
        <fieldset disabled={locked} className="min-w-0 flex flex-col gap-4">
          {/* Body */}
          <div className="ps-1">
            <FieldBody
              field={field}
              onChange={onChange}
              locked={locked}
              onRenaming={setRenaming}
            />
          </div>

          {showPicture && <QuestionPicture field={field} onChange={onChange} locked={locked} />}

          <VisibilityEditor field={field} isActive={isActive} locked={locked} onChange={onChange} />
          {/* exam questions are never required, so a rule can't make them */}
          {!isExam && !display && (
            <RequiredIfEditor field={field} isActive={isActive} locked={locked} onChange={onChange} />
          )}
        </fieldset>

        {/* Grading (scored forms). The answer key stays editable on a form with
            responses: fixing it is how a regrade starts (T2.4.7). */}
        {scored && isGradable(field.type) && (
            <div className="flex flex-col gap-2 pt-3 border-t border-border">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t("grading")}
              </span>
              {isGradedByHand(field.type, field.right_answer, field.scoring?.accepted) && (
                <span className="text-xs text-muted-foreground">{t("gradedByHand")}</span>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {hasAnswerKey(field.type) && (
                  <RightAnswerInput field={field} onChange={onChange} renaming={renaming} />
                )}
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    {scoringMode === "percentage" ? t("scorePercent") : t("scoreWeight")}
                  </span>
                  {scoringMode === "percentage" ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        step="1"
                        min={0}
                        max={maxScore ?? 100}
                        value={field.score_weight}
                        onChange={(e) =>
                          onChange({ score_weight: Math.min(maxScore ?? 100, Math.max(0, Number(e.target.value) || 0)) })
                        }
                        className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
                      />
                      <span className="text-sm text-muted-foreground">%</span>
                    </div>
                  ) : (
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      value={field.score_weight}
                      onChange={(e) =>
                        onChange({ score_weight: Number(e.target.value) || 0 })
                      }
                      className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
                    />
                  )}
                </label>
                {POINT_TYPES.has(field.type) && <PointsEditor key={field.type} field={field} onChange={onChange} />}
                {FEEDBACK_TYPES.has(field.type) && <FeedbackEditor field={field} onChange={onChange} />}
              </div>
            </div>
        )}

        {/* Labels for the results: editable on a form with responses too */}
        <TagsEditor field={field} isActive={isActive} onChange={onChange} />

        {/* Footer */}
        <div className="flex items-center justify-end gap-1 pt-3 border-t border-border">
          {onMove && !locked && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMove(-1);
                }}
                disabled={!canMoveUp}
                aria-label={t("moveUp")}
                title={t("moveUp")}
                className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMove(1);
                }}
                disabled={!canMoveDown}
                aria-label={t("moveDown")}
                title={t("moveDown")}
                className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
            </>
          )}
          {onMoveToSection && moveTargets && moveTargets.length > 0 && !locked && (
            <select
              value=""
              aria-label={t("moveToSection")}
              title={t("moveToSection")}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                if (e.target.value) onMoveToSection(Number(e.target.value));
              }}
              className="me-auto max-w-48 px-2 py-1.5 rounded-md border border-border bg-background text-xs text-foreground hover:bg-muted/60"
            >
              <option value="">{t("moveToSectionPlaceholder")}</option>
              {moveTargets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          )}
          {onDuplicate && !locked && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDuplicate();
              }}
              aria-label={t("duplicate")}
              className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60"
            >
              <Copy className="h-4 w-4" />
            </button>
          )}
          {!locked && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete();
                }}
                aria-label={t("delete")}
                className="p-2 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60"
              >
                <Trash2 className="h-4 w-4" />
              </button>

              <div className="mx-2 h-6 w-px bg-border" />
            </>
          )}

          {/* exam questions are never required: a timed exam must be able to
              auto-submit with blanks, which simply score 0 */}
          {!isExam && !display && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <span className="text-sm text-foreground">
                {isGridType(field.type) ? t("requiredEachRow") : t("required")}
              </span>
              <span
                className={[
                  "relative inline-flex h-5 w-9 rounded-full transition-colors",
                  field.is_required ? "bg-primary" : "bg-muted",
                ].join(" ")}
              >
                <input
                  type="checkbox"
                  checked={field.is_required}
                  onChange={(e) =>
                    onChange(
                      e.target.checked && field.config?.required_if != null
                        // always required: a rule that makes it required adds nothing
                        ? { is_required: true, config: { ...field.config, required_if: null } }
                        : { is_required: e.target.checked }
                    )
                  }
                  className="sr-only"
                />
                <span
                  className={[
                    "absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-transform",
                    field.is_required ? "translate-x-4 rtl:-translate-x-4" : "translate-x-0.5 rtl:-translate-x-0.5",
                  ].join(" ")}
                />
              </span>
            </label>
          )}
        </div>
      </div>
    </div>
  );
}
