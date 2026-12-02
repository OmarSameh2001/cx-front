"use client";

import { useTranslations } from "next-intl";

import type { FormFieldRead } from "@/dto/form/form";
import { isDisplayType } from "@/dto/form/form-field";
import { videoEmbedUrl } from "@/dto/form/question-config";
import { useMedia } from "@/components/form/media/media-context";
import { questionElementId, type AnswerProblem } from "@/utils/form/answer-check";
import AnswerField from "./answer-field";
import { useContentDirection } from "./form-language";

interface Props {
  field: FormFieldRead;
  // the question's number; display blocks have none
  num?: number;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  // what's wrong with the answer, once it has been checked
  problem?: AnswerProblem | null;
}

// One question as respondents see it (with its picture), or a display
// block: a heading, a paragraph, a picture or a video.
export default function QuestionCard({ field, num, value, onChange, disabled, problem }: Props) {
  const t = useTranslations("forms");
  const tv = useTranslations("validation.answer");
  const media = useMedia();
  // the whole card runs the way its question does, choices included
  const dir = useContentDirection();
  const config = field.config ?? {};

  if (isDisplayType(field.type)) {
    const embed = field.type === "video" ? videoEmbedUrl(config.url) : null;
    const picture = field.type === "image" ? media.url(config.image?.file_id) : null;
    return (
      <div dir={dir} className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3">
        {field.question &&
          (field.type === "heading" ? (
            <h2 className="text-lg font-semibold text-foreground">{field.question}</h2>
          ) : (
            <p className="text-sm font-medium text-foreground">{field.question}</p>
          ))}
        {field.help_text && (
          <p className="text-sm text-muted-foreground whitespace-pre-line">{field.help_text}</p>
        )}
        {picture && (
          <img src={picture} alt={config.image?.alt ?? field.question ?? ""} className="w-full max-h-[28rem] rounded-md object-contain" />
        )}
        {field.type === "video" &&
          (embed ? (
            <div className="aspect-video w-full rounded-md overflow-hidden border border-border bg-muted/30">
              <iframe
                src={embed}
                title={field.question || t("video")}
                className="h-full w-full"
                loading="lazy"
                allow="encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
                sandbox="allow-scripts allow-same-origin allow-presentation"
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("videoUnavailable")}</p>
          ))}
      </div>
    );
  }

  const imageRef = field.type === "file" ? config.image_ref : config.image;
  const picture = media.url(imageRef?.file_id);
  const labelId = `${questionElementId(field.id)}-label`;
  const errorId = `${questionElementId(field.id)}-error`;
  return (
    <div
      id={questionElementId(field.id)}
      dir={dir}
      className={[
        "rounded-lg bg-card text-card-foreground border shadow-sm p-5 flex flex-col gap-3 scroll-mt-4",
        problem ? "border-destructive" : "border-border",
      ].join(" ")}
    >
      <div>
        <p id={labelId} className="text-sm font-medium text-foreground">
          {num != null && `${num}. `}
          {field.question}
          {field.is_required && <span className="text-destructive ms-1">*</span>}
        </p>
        {field.help_text && <p className="text-xs text-muted-foreground mt-1">{field.help_text}</p>}
      </div>
      {picture && (
        <img src={picture} alt={imageRef?.alt ?? ""} className="w-full max-h-80 rounded-md object-contain" />
      )}
      <AnswerField
        field={field}
        value={value}
        onChange={onChange}
        disabled={disabled}
        labelId={labelId}
        errorId={problem ? errorId : undefined}
      />
      {problem && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {tv(problem.key, problem.values)}
        </p>
      )}
    </div>
  );
}

/** Question numbers, skipping display blocks: field id -> number. */
export function questionNumbers(fields: { id: number; type: string }[], start = 0): Map<number, number> {
  const out = new Map<number, number>();
  let n = start;
  for (const f of fields) if (!isDisplayType(f.type)) out.set(f.id, ++n);
  return out;
}
