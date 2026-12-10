"use client";

import type { CSSProperties, ReactNode } from "react";
import { HEX_COLOR, type FormTheme, type RespondentBrand } from "@/dto/form/question-config";
import { useMedia } from "@/components/form/media/media-context";

// A form's own look on its respondent pages (T2.1.15). The form's colours
// replace the theme's primary colour inside the page through its CSS
// variable, so every bg-primary and text-primary there follows; the page's
// own classes stay those of app/globals.css. A colour the form doesn't set
// is its organisation's (T2.10.16), then the app's.

function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

// WCAG relative luminance, to pick readable text on the colour
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function themeStyle(theme: FormTheme | null | undefined, backgroundUrl: string | null): CSSProperties {
  const style: Record<string, string> = {};
  const primary = theme?.primary_color;
  if (primary && HEX_COLOR.test(primary)) {
    const [h, s, l] = hexToHsl(primary);
    style["--primary"] = `${h} ${s}% ${l}%`;
    style["--ring"] = `${h} ${s}% ${l}%`;
    // the light and dark foregrounds globals.css already pairs with primary
    style["--primary-foreground"] = luminance(primary) > 0.4 ? "222 47% 11%" : "0 0% 100%";
  }
  const background = theme?.background_color;
  if (background && HEX_COLOR.test(background)) style.backgroundColor = background;
  if (backgroundUrl) {
    style.backgroundImage = `url("${backgroundUrl.replace(/"/g, "%22")}")`;
    style.backgroundSize = "cover";
    style.backgroundPosition = "center";
    style.backgroundAttachment = "fixed";
  }
  return style as CSSProperties;
}

/** The form's colours, each one it leaves unset taken from its organisation. */
export function withBrand(theme: FormTheme | null | undefined, brand: RespondentBrand | null | undefined): FormTheme | null {
  if (!brand) return theme ?? null;
  return {
    ...(theme ?? {}),
    primary_color: theme?.primary_color || brand.primary_color || null,
    background_color: theme?.background_color || brand.background_color || null,
  };
}

/** The respondent page, in the form's (or its organisation's) colours and background. */
export function ThemedPage({
  theme,
  brand,
  children,
}: {
  theme?: FormTheme | null;
  brand?: RespondentBrand | null;
  children: ReactNode;
}) {
  const media = useMedia();
  const background = media.url(theme?.background_image?.file_id);
  return (
    // min-w-0: a wide question (a grid) scrolls in its card instead of
    // widening the page, which is a flex item of the layout
    <div className="flex-1 min-w-0 min-h-screen bg-muted/40" style={themeStyle(withBrand(theme, brand), background)}>
      {children}
    </div>
  );
}

/** Who the form is from: the organisation's logo and name, above the form. */
export function BrandBar({ brand }: { brand?: RespondentBrand | null }) {
  if (!brand) return null;
  return (
    <div className="flex items-center gap-3 min-w-0" data-testid="form-brand">
      {brand.logo && (
        // the name beside it says who it is
        <img src={brand.logo} alt="" className="h-10 w-auto max-w-40 object-contain shrink-0" />
      )}
      <span dir="auto" className="min-w-0 truncate text-sm font-medium text-foreground">
        {brand.name}
      </span>
    </div>
  );
}

/** The form's cover picture, above its title. */
export function CoverImage({ theme }: { theme?: FormTheme | null }) {
  const media = useMedia();
  const url = media.url(theme?.cover?.file_id);
  if (!url) return null;
  return (
    <img
      src={url}
      alt={theme?.cover?.alt ?? ""}
      className="w-full h-40 sm:h-56 object-cover rounded-lg border border-border"
    />
  );
}
