"use client";

import { useRef, useState } from "react";
import { ImageIcon, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import FileDropzone from "@/components/file/file-dropzone";
import type { MediaRef } from "@/dto/form/question-config";
import { FileUploadService } from "@/services/file/file-upload";
import { uploadErrorMessage } from "@/utils/file/upload-error";
import { showErrorToast } from "@/utils/toaster/toaster";
import { useMedia } from "./media-context";

const fileService = new FileUploadService();
const ACCEPT = "image/png,image/jpeg,image/webp";

interface Props {
  value: MediaRef | null | undefined;
  onChange: (value: MediaRef | null) => void;
  // what the picture is for, read out to screen readers
  label: string;
  // a small square button, for option pictures
  compact?: boolean;
  disabled?: boolean;
}

// A picture for a form: uploaded as a form picture (purpose form_media) and
// tied to the form when the form is saved.
export default function PictureInput({ value, onChange, label, compact, disabled }: Props) {
  const t = useTranslations("builder");
  const tf = useTranslations("files");
  const media = useMedia();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const url = media.url(value?.file_id);
  const busy = progress !== null;

  async function upload(file: File) {
    setProgress(0);
    try {
      const { file: stored } = await fileService.add(file, { purpose: "form_media" }, { onProgress: setProgress });
      media.remember(stored.id, URL.createObjectURL(file));
      onChange({ file_id: stored.id, alt: value?.alt ?? null });
    } catch (e) {
      showErrorToast(uploadErrorMessage(e, tf, t("pictureFailed")));
    } finally {
      setProgress(null);
    }
  }

  if (compact) {
    return (
      <span className="inline-flex items-center gap-1 shrink-0">
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={disabled || busy}
          aria-label={value ? t("replacePicture", { label }) : t("addPicture", { label })}
          title={value ? t("replacePicture", { label }) : t("addPicture", { label })}
          className="h-9 w-9 rounded-md border border-border bg-background overflow-hidden flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-60"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : url ? (
            <img src={url} alt="" className="h-full w-full object-cover" />
          ) : (
            <ImagePlus className="h-4 w-4" />
          )}
        </button>
        {value && !busy && !disabled && (
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={t("removePicture", { label })}
            title={t("removePicture", { label })}
            className="p-1 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted/60"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </span>
    );
  }

  return (
    <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
      <div className="h-20 w-28 shrink-0 rounded-md border border-border bg-muted/30 flex items-center justify-center overflow-hidden">
        {url ? (
          <img src={url} alt={value?.alt ?? ""} className="h-full w-full object-cover" />
        ) : (
          <ImageIcon className="h-7 w-7 text-muted-foreground" />
        )}
      </div>
      <div className="flex-1 flex flex-col gap-2 min-w-0">
        <FileDropzone
          onFile={(file) => void upload(file)}
          accept={ACCEPT}
          hint={t("pictureHint")}
          progress={progress}
          disabled={disabled}
          label={value ? t("replacePicture", { label }) : t("addPicture", { label })}
        />
        {value && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={value.alt ?? ""}
              onChange={(e) => onChange({ ...value, alt: e.target.value || null })}
              maxLength={255}
              placeholder={t("pictureAlt")}
              aria-label={t("pictureAlt")}
              disabled={disabled}
              className="flex-1 min-w-0 bg-transparent border-b border-border focus:border-primary outline-none py-1 text-xs text-foreground"
            />
            {!busy && !disabled && (
              <button
                type="button"
                onClick={() => onChange(null)}
                className="inline-flex items-center gap-1.5 text-xs text-destructive hover:underline"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("removePicture", { label })}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
