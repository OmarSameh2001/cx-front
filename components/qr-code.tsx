"use client";

import { useRef, useState } from "react";
import { Download, QrCode as QrIcon } from "lucide-react";
import { QRCodeCanvas, QRCodeSVG } from "qrcode.react";
import { useTranslations } from "next-intl";

import { saveBlob } from "@/utils/file/save-blob";
import { showErrorToast } from "@/utils/toaster/toaster";

// What a QR code holds at each error-correction level. Codes near the limit
// are too dense for a phone to read, so long links drop to the lighter level
// and the longest get no code at all.
const MEDIUM_MAX = 600;
const LOW_MAX = 1800;
// big enough to print on a desk card
const PNG_SIZE = 1024;

function levelFor(value: string): "M" | "L" | null {
  const bytes = new TextEncoder().encode(value).length;
  return bytes <= MEDIUM_MAX ? "M" : bytes <= LOW_MAX ? "L" : null;
}

// A link's QR code (T2.6.1), shown on demand and saved as a picture. Always
// the library's dark-on-light squares, in both themes: many scanners can't
// read a light code on a dark page.
export default function QrCode({ value, fileName }: { value: string; fileName: string }) {
  const t = useTranslations("builder.qr");
  const [open, setOpen] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const level = levelFor(value);

  function savePng() {
    canvas.current?.toBlob((blob) => {
      if (blob) saveBlob(blob, `${fileName}.png`);
      else showErrorToast(t("failed"));
    }, "image/png");
  }

  function saveSvg() {
    if (!svg.current) return;
    const text = new XMLSerializer().serializeToString(svg.current);
    saveBlob(new Blob([text], { type: "image/svg+xml" }), `${fileName}.svg`);
  }

  const button =
    "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background text-xs font-medium text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={[button, "self-start"].join(" ")}
      >
        <QrIcon className="h-3.5 w-3.5" aria-hidden="true" />
        {open ? t("hide") : t("show")}
      </button>
      {open &&
        (level === null ? (
          <p className="text-xs text-muted-foreground">{t("tooLong")}</p>
        ) : (
          <div className="flex flex-col sm:flex-row items-start gap-4">
            <QRCodeSVG ref={svg} value={value} level={level} size={176} marginSize={4} title={t("alt")} role="img" className="rounded-md border border-border max-w-full h-auto" />
            {/* drawn large and kept hidden: the picture to download */}
            <QRCodeCanvas ref={canvas} value={value} level={level} size={PNG_SIZE} marginSize={4} style={{ display: "none" }} />
            <div className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground max-w-xs">{t("hint")}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={savePng} className={button}>
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  PNG
                </button>
                <button type="button" onClick={saveSvg} className={button}>
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  SVG
                </button>
              </div>
            </div>
          </div>
        ))}
    </div>
  );
}
