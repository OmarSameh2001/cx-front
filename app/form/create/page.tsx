"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { LayoutList, Plus, Redo2, Undo2 } from "lucide-react";
import { useAuth } from "@/app/_providers/auth-provider";
import { useBuilderHistory } from "@/utils/form/use-builder-history";
import { editorKey, newFormBackupKey, type EditorState } from "@/utils/form/editor-state";
import { UnitsMultiSelect } from "@/components/units-multi-select";
import FieldCard from "@/components/form/field-card";
import AiReviewPanel from "@/components/form/ai-review-panel";
import SectionCard from "@/components/form/section-card";
import AiGeneratePanel from "@/components/form/ai-generate-panel";
import {
  createField,
  newFieldKey,
  hasTooFewOptions,
  incompleteReason,
  UNTITLED_TYPES,
  type FormField,
} from "@/dto/form/form-field";
import type {
  FormCreatePayload,
  FormFieldCreatePayload,
  FormScoring,
  FormSection,
  FormType,
  SubmitterType,
} from "@/dto/form/form";
import type { LookupResult } from "@/dto/lookup/lookup";
import { FormService } from "@/services/form/form";
import { LookupService } from "@/services/lookup/lookup";
import {
  showConfirmToast,
  showErrorToast,
  showInfoToast,
  showSuccessToast,
} from "@/utils/toaster/toaster";
import { sectionBranchTargets } from "@/utils/form/branching";
import { sanitizeLogic } from "@/utils/form/conditions";
import { LogicScope } from "@/components/form/logic/logic-context";
import { cleanGrading, gradingClearedMessage, isScored, withExamRules } from "@/utils/form/grading";
import { aiDraftToState } from "@/utils/form/ai-draft";
import type { FormTheme } from "@/dto/form/question-config";
import type { FormBehaviour } from "@/dto/form/form";
import SettingsEditor, { cleanBehaviour } from "@/components/form/settings-editor";
import ScoringEditor, { cleanScoring, scoringOf } from "@/components/form/scoring-editor";
import ThemeEditor from "@/components/form/theme-editor";
import { MediaScope } from "@/components/form/media/media-context";
import { useTranslations } from "next-intl";
import { fittingTags } from "@/utils/form/tags";
import { useBranchLabels } from "@/utils/form/use-branch-labels";
import { useTypeDefaults } from "@/utils/form/use-type-defaults";

const formService = new FormService();
const lookupService = new LookupService();

const SUBMITTER_OPTIONS: SubmitterType[] = ["employee", "customer"];

function toFieldPayload(f: FormField): FormFieldCreatePayload {
  return {
    question: f.question,
    type: f.type,
    options: f.options ?? null,
    right_answer: f.right_answer ?? null,
    order: f.order,
    help_text: f.help_text ?? null,
    is_required: f.is_required,
    score_weight: f.score_weight,
    section_id: f.section_id ?? null,
    // routes live on sections; questions carry no branching any more
    branching: null,
    // the key lets rules saved with the new question name it
    key: f.key,
    visible_if: f.visible_if ?? null,
    config: f.config ?? null,
    scoring: f.scoring ?? null,
    tags: fittingTags(f),
  };
}

// pictures and videos may go without a title; questions may not
function missingTitle(f: FormField): boolean {
  return !f.question.trim() && !UNTITLED_TYPES.has(f.type);
}

function toSectionPayload(s: FormSection): FormSection {
  return { ...s, next_section_id: s.next_section_id ?? null, routes: s.routes ?? null };
}

export default function FormCreatePage() {
  const t = useTranslations("builder");
  const branchLabels = useBranchLabels();
  const typeDefaults = useTypeDefaults();
  const router = useRouter();
  const nextSectionId = useRef(1);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [submitterType, setSubmitterType] = useState<SubmitterType[]>([
    "employee",
  ]);
  const [formType, setFormType] = useState<FormType>("questionnaire");
  const [timeLimit, setTimeLimit] = useState<string>("");
  const [maxAttempts, setMaxAttempts] = useState<string>("");
  const [resultsRevealed, setResultsRevealed] = useState<boolean>(false);
  const [theme, setTheme] = useState<FormTheme | null>(null);
  // dates, endings, notifications and the other E2.2 settings
  const [behaviour, setBehaviour] = useState<FormBehaviour>({});
  // how the form is scored (E2.4)
  const [scoring, setScoring] = useState<FormScoring>(() => scoringOf(null));
  const scored = isScored(formType, scoring);
  const [selectedUnits, setSelectedUnits] = useState<LookupResult[]>([]);
  const hasUnits = selectedUnits.length > 0;

  useEffect(() => {
    if (hasUnits) {
      setSubmitterType((prev) =>
        prev.length === 1 && prev[0] === "employee" ? prev : ["employee"]
      );
    }
  }, [hasUnits]);

  const [fields, setFields] = useState<FormField[]>(() => [createField(0, "single_choice", typeDefaults())]);
  const [sections, setSections] = useState<FormSection[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [scoringMode, setScoringMode] = useState<"weight" | "percentage">("weight");
  const hasSections = sections.length > 0;
  // hidden fields (T2.2.7) that conditions may read
  const hiddenKeys = useMemo(
    () => new Set((behaviour.hidden_fields ?? []).map((h) => h.key)),
    [behaviour.hidden_fields]
  );
  const totalSectionWeight = sections.reduce((s, sec) => s + sec.score_weight, 0);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── undo, redo, and a copy kept in this browser (T2.10.11) ─────────────────
  // A new form has nothing on the server to save into: until it is created,
  // what is on the page is kept in localStorage and offered back next time.
  const { user } = useAuth();
  const backupKey = newFormBackupKey(user?.id);
  const editorState: EditorState = {
    name, description, submitterType, formType, timeLimit, maxAttempts, resultsRevealed,
    theme, behaviour, scoring, selectedUnits, fields, sections,
  };
  const putBack = useCallback((s: EditorState) => {
    setName(s.name);
    setDescription(s.description);
    setSubmitterType(s.submitterType);
    setFormType(s.formType);
    setTimeLimit(s.timeLimit);
    setMaxAttempts(s.maxAttempts);
    setResultsRevealed(s.resultsRevealed);
    setTheme(s.theme);
    setBehaviour(s.behaviour);
    setScoring(s.scoring);
    setSelectedUnits(s.selectedUnits);
    setSections(s.sections);
    setFields(s.fields);
    nextSectionId.current = Math.max(0, ...s.sections.map((x) => x.id)) + 1;
  }, []);
  const builder = useBuilderHistory({ snapshot: editorState, keyOf: editorKey, apply: putBack, autosave: false });

  // keep the form in the browser a second after each edit (not the blank one it opens with)
  const stateKey = editorKey(editorState);
  const openedWith = useRef<string | null>(null);
  useEffect(() => {
    if (openedWith.current === null) {
      openedWith.current = stateKey;
      return;
    }
    if (stateKey === openedWith.current) return;
    const state = editorState;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(backupKey, JSON.stringify(state));
      } catch {
        // full or blocked storage: the form is still on the page
      }
    }, 1000);
    return () => clearTimeout(timer);
    // the key says when the state changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey, backupKey]);

  // a form left unsaved last time is offered back
  useEffect(() => {
    let saved: EditorState | null = null;
    try {
      const raw = localStorage.getItem(backupKey);
      saved = raw ? (JSON.parse(raw) as EditorState) : null;
    } catch {
      saved = null;
    }
    if (!saved || !Array.isArray(saved.fields)) return;
    const found = saved;
    showConfirmToast({
      title: t("autosave.restoreTitle"),
      message: t("autosave.restoreMessage"),
      confirmText: t("autosave.restore"),
      cancelText: t("autosave.discard"),
      onConfirm: () => putBack(found),
      onCancel: () => localStorage.removeItem(backupKey),
    });
  }, [backupKey, putBack, t]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // ── Flat-mode field operations ──────────────────────────────────────────────

  const updateField = (id: string, patch: Partial<FormField>) => {
    setFields((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...patch } : f))
    );
  };

  const deleteField = (id: string) => {
    setFields((prev) =>
      prev.filter((f) => f.id !== id).map((f, i) => ({ ...f, order: i }))
    );
  };

  const duplicateField = (id: string) => {
    setFields((prev) => {
      const idx = prev.findIndex((f) => f.id === id);
      if (idx < 0) return prev;
      const clone: FormField = {
        ...prev[idx],
        id: crypto.randomUUID(),
        // a key of its own: two questions can't share one
        key: newFieldKey(),
        options: prev[idx].options ? [...prev[idx].options!] : undefined,
        // a section can only have one branching question
        branching: undefined,
      };
      const next = [...prev.slice(0, idx + 1), clone, ...prev.slice(idx + 1)];
      return next.map((f, i) => ({ ...f, order: i }));
    });
  };

  const addField = () => {
    setFields((prev) => {
      const next = [...prev, createField(prev.length, "single_choice", typeDefaults())];
      setActiveId(next[next.length - 1].id);
      return next;
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setFields((prev) => {
      const oldIndex = prev.findIndex((f) => f.id === active.id);
      const newIndex = prev.findIndex((f) => f.id === over.id);
      if (oldIndex < 0 || newIndex < 0) return prev;
      return arrayMove(prev, oldIndex, newIndex).map((f, i) => ({
        ...f,
        order: i,
      }));
    });
  };

  // ── Section operations ──────────────────────────────────────────────────────

  // Commits a structural section change, clearing branching targets that were
  // removed or no longer come later.
  const applySections = (
    nextSections: FormSection[],
    nextFields: FormField[],
    clearedMessage: string
  ) => {
    const cleaned = sanitizeLogic(formType, nextSections, nextFields, hiddenKeys);
    setSections(cleaned.sections);
    setFields(cleaned.fields);
    if (cleaned.changed) showInfoToast(clearedMessage);
  };

  const addSection = () => {
    const id = nextSectionId.current++;
    const newSection: FormSection = {
      id,
      title: "",
      description: null,
      order: sections.length,
      score_weight: 1,
    };
    if (sections.length === 0) {
      // First section: migrate all existing fields into it
      setSections([newSection]);
      setFields((prev) =>
        prev.map((f) => ({ ...f, section_id: id }))
      );
    } else {
      setSections((prev) => [...prev, newSection]);
    }
  };

  const removeSections = () => {
    applySections(
      [],
      fields.map((f) => ({ ...f, section_id: null })),
      t("branchingRemovedNoSections")
    );
  };

  const updateSection = (id: number, patch: Partial<FormSection>) => {
    setSections((prev) =>
      prev.map((s) => (s.id === id ? { ...s, ...patch } : s))
    );
  };

  const deleteSection = (id: number) => {
    applySections(
      sections.filter((s) => s.id !== id).map((s, i) => ({ ...s, order: i })),
      fields.filter((f) => f.section_id !== id),
      t("branchingClearedDeleted")
    );
  };

  const addFieldToSection = (sectionId: number) => {
    setFields((prev) => {
      const sectionFields = prev.filter((f) => f.section_id === sectionId);
      const newField = createField(sectionFields.length, "single_choice", typeDefaults());
      newField.section_id = sectionId;
      setActiveId(newField.id);
      return [...prev, newField];
    });
  };

  const reorderFieldsInSection = (sectionId: number, reordered: FormField[]) => {
    setFields((prev) => {
      const others = prev.filter((f) => f.section_id !== sectionId);
      return [...others, ...reordered];
    });
  };

  // the same moves as dragging, from buttons (WCAG 2.2 2.5.7)
  const moveField = (index: number, by: number) => {
    setFields((prev) => {
      const to = index + by;
      if (to < 0 || to >= prev.length) return prev;
      return arrayMove(prev, index, to).map((f, i) => ({ ...f, order: i }));
    });
  };
  const moveSection = (index: number, by: number) => {
    const to = index + by;
    if (to < 0 || to >= sections.length) return;
    applySections(
      arrayMove(sections, index, to).map((s, i) => ({ ...s, order: i })),
      fields,
      t("branchingClearedOrder")
    );
  };

  const handleSectionDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sections.findIndex((s) => `section-${s.id}` === active.id);
    const newIndex = sections.findIndex((s) => `section-${s.id}` === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    applySections(
      arrayMove(sections, oldIndex, newIndex).map((s, i) => ({ ...s, order: i })),
      fields,
      t("branchingClearedOrder")
    );
  };

  // ── AI draft ────────────────────────────────────────────────────────────────

  // Loads a generated draft over the current form; selected units are kept.
  const applyAiDraft = (payload: FormCreatePayload) => {
    const draft = aiDraftToState(payload);
    setName(draft.name);
    setDescription(draft.description);
    setFormType(draft.formType);
    // units only allow employee submitters
    setSubmitterType(hasUnits ? ["employee"] : draft.submitterType);
    setTimeLimit(draft.timeLimit);
    setMaxAttempts(draft.maxAttempts);
    setResultsRevealed(draft.resultsRevealed);
    setSections(draft.hasSections ? draft.sections : []);
    setFields(draft.fields);
    nextSectionId.current = draft.nextSectionId;
    setActiveId(null);
    setError(null);
    showSuccessToast(t("aiDraftLoaded"));
  };

  // ── Misc ────────────────────────────────────────────────────────────────────

  const changeFormType = (next: FormType) => {
    setFormType(next);
    // exams can't branch; questionnaires are graded only with scoring on
    const cleaned =
      next === "exam"
        ? sanitizeLogic(next, sections, fields, hiddenKeys)
        : cleanGrading(next, isScored(next, scoring), sections, fields);
    if (!cleaned.changed) return;
    setSections(cleaned.sections);
    setFields(cleaned.fields);
    showInfoToast(
      next === "exam"
        ? t("branchingRemovedExam")
        : t(gradingClearedMessage(next))
    );
  };

  const toggleSubmitter = (v: SubmitterType) => {
    setSubmitterType((prev) =>
      prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]
    );
  };

  const canSubmit = useMemo(() => {
    if (!name.trim()) return false;
    if (submitterType.length === 0) return false;
    if (hasSections) {
      if (sections.length === 0) return false;
      if (sections.some((s) => !s.title.trim())) return false;
      const sectionFields = fields.filter((f) => f.section_id != null);
      if (sectionFields.length === 0) return false;
      if (sectionFields.some(missingTitle)) return false;
    } else {
      if (fields.length === 0) return false;
      if (fields.some(missingTitle)) return false;
    }
    if (fields.some(hasTooFewOptions)) return false;
    return true;
  }, [name, submitterType, fields, sections, hasSections]);

  const handleSubmit = async () => {
    setError(null);
    if (!canSubmit) {
      showErrorToast(t("fillRequired"));
      setError(t("fillRequired"));
      return;
    }
    // a grid without rows, a picture block without its picture...
    const incomplete = fields.find((f) => incompleteReason(f));
    const reason = incomplete && incompleteReason(incomplete);
    if (incomplete && reason) {
      showErrorToast(
        t(`incomplete.${reason}`, {
          question: incomplete.question.trim() || t(`fieldType.${incomplete.type}`),
        })
      );
      setActiveId(incomplete.id);
      return;
    }
    const parsedTimeLimit =
      timeLimit.trim() === "" ? null : Number(timeLimit);
    const parsedMaxAttempts =
      maxAttempts.trim() === "" ? null : Number(maxAttempts);
    if (
      parsedTimeLimit != null &&
      (!Number.isFinite(parsedTimeLimit) || parsedTimeLimit < 1)
    ) {
      showErrorToast(t("timeLimitPositive"));
      return;
    }
    if (
      parsedMaxAttempts != null &&
      (!Number.isFinite(parsedMaxAttempts) || parsedMaxAttempts < 1)
    ) {
      showErrorToast(t("maxAttemptsPositive"));
      return;
    }
    // last guards: drop branching rules and correct answers the backend would
    // reject (e.g. on emptied options); unscored questionnaires carry no grading
    const branched = sanitizeLogic(formType, hasSections ? sections : [], fields, hiddenKeys);
    const cleaned = cleanGrading(formType, scored, branched.sections, branched.fields);
    if (branched.changed || cleaned.changed) {
      setSections(cleaned.sections);
      setFields(cleaned.fields);
    }
    if (branched.changed) {
      showInfoToast(
        t("logic.invalidRemoved")
      );
    }
    if (cleaned.changed) showInfoToast(t(gradingClearedMessage(formType)));
    const settings = cleanBehaviour(behaviour);
    if (settings.problem) {
      showErrorToast(t(`behaviour.${settings.problem}`));
      return;
    }
    const cleanedScoring = cleanScoring(scoring, hasSections ? sections : []);
    if (cleanedScoring.problem) {
      showErrorToast(t(`scoringEditor.${cleanedScoring.problem}`));
      return;
    }
    const payload: FormCreatePayload = {
      name: name.trim(),
      description: description.trim() || null,
      type: formType,
      submitter_type: submitterType,
      assigned_to_units:
        selectedUnits.length > 0 ? selectedUnits.map((u) => u.id) : null,
      time_limit_minutes: formType === "exam" ? parsedTimeLimit : null,
      max_attempts: parsedMaxAttempts,
      results_revealed: resultsRevealed,
      settings: { ...settings.settings, theme },
      scoring: cleanedScoring.scoring,
      fields: withExamRules(formType, cleaned.fields).map(toFieldPayload),
      sections: hasSections ? cleaned.sections.map(toSectionPayload) : null,
    };
    setSubmitting(true);
    try {
      const created = await formService.create(payload);
      // created: nothing left to offer back
      localStorage.removeItem(backupKey);
      showSuccessToast(t("created"));
      router.push(`/form/${created.id}`);
    } catch (e) {
      showErrorToast(t("createFailed"));
      setError(e instanceof Error ? e.message : t("createFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MediaScope>
    <LogicScope
      enabled={formType === "questionnaire"}
      sections={hasSections ? sections : []}
      fields={fields}
      hiddenFields={behaviour.hidden_fields ?? []}
    >
    <div className="flex-1 min-w-0 min-h-screen bg-muted/40">
      <div className="max-w-3xl mx-auto px-4 py-10 flex flex-col gap-4">
        <AiGeneratePanel onDraft={applyAiDraft} />

        <header className="rounded-lg bg-card text-card-foreground border border-border border-t-8 border-t-primary shadow-sm p-6 flex flex-col gap-4">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("untitled")}
            aria-label={t("untitled")}
            className="w-full bg-transparent outline-none border-b border-transparent focus:border-primary text-2xl font-semibold text-foreground placeholder:text-muted-foreground py-1"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("descriptionPlaceholder")}
            aria-label={t("descriptionPlaceholder")}
            className="w-full bg-transparent outline-none border-b border-transparent focus:border-primary text-sm text-foreground placeholder:text-muted-foreground py-1"
          />

          <div className="flex flex-col gap-2 pt-2">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              {t("submitterType")}
            </span>
            <div className="flex gap-2 flex-wrap">
              {SUBMITTER_OPTIONS.map((opt) => {
                const active = submitterType.includes(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => toggleSubmitter(opt)}
                    disabled={hasUnits}
                    className={[
                      "px-3 py-1.5 rounded-full text-sm border transition-colors",
                      active
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-foreground border-border hover:bg-muted/60",
                      hasUnits ? "opacity-60 cursor-not-allowed" : "",
                    ].join(" ")}
                  >
                    {t(`submitter.${opt}`)}
                  </button>
                );
              })}
            </div>
            {hasUnits && (
              <span className="text-xs text-muted-foreground">
                {t("lockedToEmployee")}
              </span>
            )}
          </div>

          <div className="flex flex-col gap-2 pt-2">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              {t("assignedUnits")}
            </span>
            <UnitsMultiSelect
              value={selectedUnits}
              onChange={setSelectedUnits}
            />
          </div>

          <div className="flex flex-col gap-2 pt-2">
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              {t("formType")}
            </span>
            <div className="flex gap-2 flex-wrap">
              {(["questionnaire", "exam"] as FormType[]).map((opt) => {
                const active = formType === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => changeFormType(opt)}
                    className={[
                      "px-3 py-1.5 rounded-full text-sm border transition-colors capitalize",
                      active
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background text-foreground border-border hover:bg-muted/60",
                    ].join(" ")}
                  >
                    {t(`formTypeOption.${opt}`)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            {formType === "exam" && (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                  {t("timeLimitMinutes")}
                </span>
                <input
                  type="number"
                  min={1}
                  value={timeLimit}
                  onChange={(e) => setTimeLimit(e.target.value)}
                  placeholder={t("timeLimitPlaceholder")}
                  className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
                />
              </label>
            )}
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t("maxAttempts")}
              </span>
              <input
                type="number"
                min={1}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(e.target.value)}
                placeholder={formType === "exam" ? "1" : t("unlimited")}
                className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
              />
            </label>
            <label className="flex items-center gap-2 self-end pb-2 cursor-pointer">
              <input
                type="checkbox"
                checked={resultsRevealed}
                onChange={(e) => setResultsRevealed(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <span className="text-sm text-foreground">
                {t("revealResults")}
              </span>
            </label>
          </div>
        </header>

        <ThemeEditor theme={theme} onChange={setTheme} />
        <SettingsEditor value={behaviour} onChange={setBehaviour} formType={formType} sections={sections} />
        <ScoringEditor value={scoring} onChange={setScoring} formType={formType} sections={hasSections ? sections : []} />

        {/* Sections toolbar */}
        <div className="flex items-center justify-between px-1 flex-wrap gap-2">
          <span className="text-sm text-muted-foreground">
            {hasSections
              ? t("sectionsCount", { count: sections.length })
              : t("flatLayout")}
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            {scored && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{t("scoring")}</span>
                <div className="flex items-center rounded-md border border-border overflow-hidden text-xs">
                  <button
                    type="button"
                    onClick={() => setScoringMode("weight")}
                    className={[
                      "px-3 py-1.5 transition-colors",
                      scoringMode === "weight"
                        ? "bg-primary text-primary-foreground"
                        : "bg-background text-muted-foreground hover:bg-muted/60",
                    ].join(" ")}
                  >
                    {t("points")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setScoringMode("percentage")}
                    className={[
                      "px-3 py-1.5 transition-colors",
                      scoringMode === "percentage"
                        ? "bg-primary text-primary-foreground"
                        : "bg-background text-muted-foreground hover:bg-muted/60",
                    ].join(" ")}
                  >
                    %
                  </button>
                </div>
                {scoringMode === "percentage" && hasSections && (
                  <span className={["text-xs", totalSectionWeight > 100 ? "text-destructive" : "text-muted-foreground"].join(" ")}>
                    {totalSectionWeight}% / 100%
                  </span>
                )}
              </div>
            )}
            {hasSections && (
              <button
                type="button"
                onClick={removeSections}
                className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2"
              >
                {t("removeSections")}
              </button>
            )}
            <button
              type="button"
              onClick={addSection}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-sm text-foreground hover:bg-muted/60"
            >
              <LayoutList className="h-4 w-4" />
              {hasSections ? t("addSection") : t("addSections")}
            </button>
          </div>
        </div>

        {/* Fields / Sections area */}
        {/* AI review of the questions' wording (T2.10.14) */}
        <AiReviewPanel
          fields={fields}
          formType={formType}
          onGoTo={(fieldId) => {
            setActiveId(fieldId);
            document.getElementById(`field-card-${fieldId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
        />

        {hasSections ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleSectionDragEnd}
          >
            <SortableContext
              items={sections.map((s) => `section-${s.id}`)}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-6">
                {sections.map((section, idx) => (
                  <SectionCard
                    key={section.id}
                    section={section}
                    fields={fields
                      .filter((f) => f.section_id === section.id)
                      .sort((a, b) => a.order - b.order)}
                    isExam={formType === "exam"}
                    scored={scored}
                    scoringMode={scoringMode}
                    maxWeight={scoringMode === "percentage" ? 100 - (totalSectionWeight - section.score_weight) : undefined}
                    position={idx + 1}
                    totalSections={sections.length}
                    branchTargets={
                      formType === "questionnaire"
                        ? sectionBranchTargets(sections, section.id, branchLabels)
                        : undefined
                    }
                    activeFieldId={activeId}
                    onUpdateSection={(patch) => updateSection(section.id, patch)}
                    onDeleteSection={() => deleteSection(section.id)}
                    onAddField={() => addFieldToSection(section.id)}
                    onUpdateField={(fieldId, patch) => updateField(fieldId, patch)}
                    onDeleteField={(fieldId) => deleteField(fieldId)}
                    onDuplicateField={(fieldId) => duplicateField(fieldId)}
                    onFocusField={(id) => setActiveId(id)}
                    onMoveSection={(by) => moveSection(idx, by)}
                    onReorderFields={(reordered) =>
                      reorderFieldsInSection(section.id, reordered)
                    }
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        ) : (
          <>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={fields.map((f) => f.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="flex flex-col gap-4">
                  {fields.map((field, index) => (
                    <FieldCard
                      onMove={(by) => moveField(index, by)}
                      canMoveUp={index > 0}
                      canMoveDown={index < fields.length - 1}
                      key={field.id}
                      field={field}
                      isActive={activeId === field.id}
                      isExam={formType === "exam"}
                      scored={scored}
                      scoringMode={scoringMode}
                      onFocus={() => setActiveId(field.id)}
                      onChange={(patch) => updateField(field.id, patch)}
                      onDelete={() => deleteField(field.id)}
                      onDuplicate={() => duplicateField(field.id)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>

            <button
              type="button"
              onClick={addField}
              className="self-center mt-2 flex items-center gap-2 px-5 py-2.5 rounded-md bg-primary text-primary-foreground hover:opacity-90 shadow-sm text-sm font-medium"
            >
              <Plus className="h-4 w-4" />
              {t("addQuestion")}
            </button>
          </>
        )}

        {error && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-sm px-4 py-2">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pb-10 flex-wrap">
          <button
            type="button"
            onClick={builder.undo}
            disabled={!builder.canUndo || submitting}
            aria-label={t("autosave.undo")}
            title={t("autosave.undo")}
            className="p-2 rounded-md border border-border bg-background text-foreground hover:bg-accent disabled:opacity-40 disabled:hover:bg-background"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={builder.redo}
            disabled={!builder.canRedo || submitting}
            aria-label={t("autosave.redo")}
            title={t("autosave.redo")}
            className="p-2 rounded-md border border-border bg-background text-foreground hover:bg-accent disabled:opacity-40 disabled:hover:bg-background"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => router.push("/form")}
            disabled={submitting}
            className="px-4 py-2 rounded-md border border-border bg-background text-foreground text-sm font-medium hover:bg-muted/60 disabled:opacity-50"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit || submitting}
            className="px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? t("saving") : t("saveForm")}
          </button>
        </div>
      </div>
    </div>
    </LogicScope>
    </MediaScope>
  );
}
