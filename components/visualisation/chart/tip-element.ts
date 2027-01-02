import type { Tip } from "@/utils/visualisation/chart-option";

function part(tag: string, className: string, text?: string) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** The tooltip as elements: names are other people's words, so they are only ever text. */
export function tipElement(tip: Tip, dir: string): HTMLElement {
  const box = part("div", "max-w-64 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md whitespace-normal break-words");
  box.dir = dir;
  box.append(part("bdi", "block font-medium", tip.title));
  for (const row of tip.rows) {
    const line = part("div", "mt-1 flex items-center gap-2");
    const mark = part("span", "h-0.5 w-3 shrink-0 rounded-full");
    mark.style.backgroundColor = row.colour;
    line.append(mark, part("strong", "font-semibold", row.value), part("bdi", "min-w-0 text-muted-foreground", row.name));
    box.append(line);
  }
  return box;
}
