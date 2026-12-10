"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { Circle, Plus, Square, X } from "lucide-react";
import {
  MIN_CHOICE_OPTIONS,
  renameInRightAnswer,
  validRightAnswer,
  type FormField,
} from "@/dto/form/form-field";
import type { MediaRef } from "@/dto/form/question-config";
import {
  dropBranchKey,
  renameBranchKey,
  type OptionRename,
} from "@/utils/form/branching";
import PictureInput from "@/components/form/media/picture-input";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  /** Options are frozen (form has responses). */
  locked?: boolean;
  /** Reports the option being renamed, so its rule and answer can still be shown mid-edit. */
  onRenaming?: (rename: OptionRename | null) => void;
  /** What sits before each option: a radio, a checkbox, or its number (dropdowns). */
  marker?: "circle" | "square" | "number";
  /** Each option may have a picture (config.option_images, by position). */
  pictures?: boolean;
}

// The options of a choice question: single and multiple choice, dropdowns
// and image choice.
export default function SingleChoice({
  field,
  onChange,
  locked,
  onRenaming,
  marker = "circle",
  pictures = false,
}: Props) {
  const t = useTranslations("builder");
  const options = field.options ?? [];
  const images = field.config?.option_images ?? [];
  // text of the option when editing started; its rule and answer move on blur
  const renameFrom = useRef<string | null>(null);

  // pictures are kept by position, so they move with their option
  const imagesWith = (next: (MediaRef | null)[]) => {
    const trimmed = [...next];
    while (trimmed.length && !trimmed[trimmed.length - 1]) trimmed.pop();
    return { ...(field.config ?? {}), option_images: trimmed.length ? trimmed : null };
  };

  const updateOption = (index: number, value: string) => {
    const next = [...options];
    next[index] = value;
    onChange({ options: next });
    if (renameFrom.current != null) onRenaming?.({ from: renameFrom.current, to: value });
  };

  // branching and the correct answer are keyed by option text, so they follow
  // the finished rename
  const finishRename = (value: string) => {
    const from = renameFrom.current;
    renameFrom.current = null;
    onRenaming?.(null);
    if (from != null && from !== value) {
      onChange({
        branching: renameBranchKey(field.branching, from, value, options),
        right_answer: renameInRightAnswer(field, from, value, options),
      });
    }
  };

  const removeOption = (index: number) => {
    if (options.length <= MIN_CHOICE_OPTIONS) return;
    const next = options.filter((_, i) => i !== index);
    onChange({
      options: next,
      branching: dropBranchKey(field.branching, options[index], next),
      right_answer: validRightAnswer(field.type, next, field.right_answer, field.config),
      ...(images.length > index ? { config: imagesWith(images.filter((_, i) => i !== index)) } : {}),
    });
  };

  const setImage = (index: number, image: MediaRef | null) => {
    const next = Array.from({ length: Math.max(images.length, index + 1) }, (_, i) => images[i] ?? null);
    next[index] = image;
    onChange({ config: imagesWith(next) });
  };

  const addOption = () => {
    onChange({ options: [...options, t("option", { number: options.length + 1 })] });
  };

  return (
    <div className="flex flex-col gap-2">
      {options.map((opt, i) => (
        <div key={i} className="flex items-center gap-3 group">
          {marker === "number" ? (
            <span className="w-4 text-end text-xs text-muted-foreground shrink-0">{i + 1}.</span>
          ) : marker === "square" ? (
            <Square className="h-4 w-4 text-muted-foreground shrink-0" />
          ) : (
            <Circle className="h-4 w-4 text-muted-foreground shrink-0" />
          )}
          <input
            type="text"
            value={opt}
            onFocus={() => {
              renameFrom.current = opt;
            }}
            onChange={(e) => updateOption(i, e.target.value)}
            onBlur={(e) => finishRename(e.target.value)}
            placeholder={t("option", { number: i + 1 })}
            aria-label={t("option", { number: i + 1 })}
            className="flex-1 min-w-0 bg-transparent border-b border-transparent hover:border-border focus:border-primary outline-none py-1 text-sm text-foreground"
          />
          {pictures && (
            <PictureInput
              compact
              value={images[i] ?? null}
              onChange={(image) => setImage(i, image)}
              label={t("option", { number: i + 1 })}
              disabled={locked}
            />
          )}
          {options.length > MIN_CHOICE_OPTIONS && !locked && (
            <button
              type="button"
              onClick={() => removeOption(i)}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100 text-muted-foreground hover:text-destructive transition"
              aria-label={t("removeOption")}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
      {!locked && (
        <button
          type="button"
          onClick={addOption}
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-primary mt-1 w-fit"
        >
          <Plus className="h-4 w-4" />
          {t("addOption")}
        </button>
      )}
    </div>
  );
}
