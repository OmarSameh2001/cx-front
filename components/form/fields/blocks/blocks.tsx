"use client";

import { useTranslations } from "next-intl";

import PictureInput from "@/components/form/media/picture-input";
import type { FormField } from "@/dto/form/form-field";
import { videoEmbedUrl } from "@/dto/form/question-config";
import { TextSetting } from "../settings";

interface Props {
  field: FormField;
  onChange: (patch: Partial<FormField>) => void;
  locked?: boolean;
}

// Heading and paragraph blocks: the title is the question line, the text is
// the description under it.
export function TextBlockField({ field }: { field: FormField }) {
  const t = useTranslations("builder");
  return (
    <p className="text-xs text-muted-foreground">
      {field.type === "heading" ? t("headingHint") : t("paragraphHint")}
    </p>
  );
}

export function ImageBlockField({ field, onChange, locked }: Props) {
  const t = useTranslations("builder");
  return (
    <PictureInput
      value={field.config?.image ?? null}
      onChange={(image) => onChange({ config: image ? { image } : null })}
      label={t("fieldType.image")}
      disabled={locked}
    />
  );
}

export function VideoBlockField({ field, onChange }: Props) {
  const t = useTranslations("builder");
  const url = field.config?.url ?? "";
  const embed = videoEmbedUrl(url);
  return (
    <div className="flex flex-col gap-3">
      <TextSetting
        type="url"
        label={t("videoLink")}
        value={url}
        maxLength={500}
        placeholder="https://www.youtube.com/watch?v=…"
        onChange={(v) => onChange({ config: { url: (v ?? "").trim() } })}
      />
      {url && !embed && <p className="text-xs text-destructive">{t("videoLinkInvalid")}</p>}
      {embed && (
        <div className="aspect-video w-full max-w-md rounded-md overflow-hidden border border-border bg-muted/30">
          <iframe
            src={embed}
            title={field.question || t("fieldType.video")}
            className="h-full w-full"
            loading="lazy"
            allow="encrypted-media; picture-in-picture; fullscreen"
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-presentation"
          />
        </div>
      )}
    </div>
  );
}

// The picture shown with a question (T2.1.14). File questions keep theirs in
// `image_ref`, since `image` there holds the upload's image settings.
export function QuestionPicture({ field, onChange, locked }: Props) {
  const t = useTranslations("builder");
  const key = field.type === "file" ? "image_ref" : "image";
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("questionPicture")}</span>
      <PictureInput
        value={field.config?.[key] ?? null}
        onChange={(image) => onChange({ config: { ...(field.config ?? {}), [key]: image } })}
        label={t("questionPicture")}
        disabled={locked}
      />
    </div>
  );
}
