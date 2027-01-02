"use client";

import { useMemo, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import type { ChartColours } from "@/utils/visualisation/chart-option";
import { MAX_SERIES } from "@/utils/visualisation/plot";

const SERIES = Array.from({ length: MAX_SERIES }, (_, i) => `--chart-${i + 1}`);
const TOKENS = [...SERIES, "--muted-foreground", "--border", "--card", "--foreground"];

/** The tokens as they are now: the theme's, or the paper's while printing. */
function read(): string {
  const style = getComputedStyle(document.documentElement);
  return TOKENS.map((token) => style.getPropertyValue(token).trim()).join("|");
}

function subscribe(changed: () => void) {
  // the theme is a class on <html>
  const theme = new MutationObserver(changed);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  // the browser takes its picture of the page right after this event
  const print = window.matchMedia("print");
  const now = () => flushSync(changed);
  print.addEventListener("change", now);
  return () => {
    theme.disconnect();
    print.removeEventListener("change", now);
  };
}

/** "212 68% 50%" as echarts reads a colour: with commas. */
const colour = (token: string) => `hsl(${token.split(/\s+/).join(", ")})`;

/** The palette of app/globals.css, read again when the theme changes. */
export function useChartColours(): ChartColours {
  const tokens = useSyncExternalStore(subscribe, read, () => "");
  return useMemo(() => {
    const values = tokens.split("|").map(colour);
    const [text, grid, surface, strongText] = values.slice(MAX_SERIES);
    return { series: values.slice(0, MAX_SERIES), rest: text, text, strongText, grid, surface };
  }, [tokens]);
}
