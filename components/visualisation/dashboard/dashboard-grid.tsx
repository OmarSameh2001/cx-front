"use client";

import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FoldHorizontal, FoldVertical, GripVertical, UnfoldHorizontal, UnfoldVertical,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import type { AnyWidget } from "@/dto/visualisation/dashboard";
import { isLocked } from "@/dto/visualisation/dashboard";
import { directionOf } from "@/i18n/locales";
import { COLUMNS, inReadingOrder, moveStep, moveTo, resizeTo } from "@/utils/visualisation/layout";

// in pixels: a row of the grid, and the space around a widget
const ROW = 76;
const GAP = 16;
// a hand that shakes on a click isn't dragging
const STILL = 5;

const handleClass =
  "hidden h-8 w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing md:inline-flex pointer-coarse:h-11 pointer-coarse:w-11";
const stepClass =
  "inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11";

interface Drag {
  id: string;
  mode: "move" | "resize";
  // where the pointer went down, on the page, and the widget as it was then
  startX: number;
  startY: number;
  from: { x: number; y: number; w: number; h: number };
  columnStep: number;
  moved: boolean;
}

/**
 * The page of widgets (T3.8.9): 12 columns, moved and resized with the pointer
 * or with buttons. On a phone they are one column, top to bottom, only to look
 * at. `widgets` changes when the pointer lets go, so what loads by it doesn't
 * load again on the way.
 */
export function DashboardGrid({
  widgets, editing, onChange, nameOf, children,
}: {
  widgets: AnyWidget[];
  editing: boolean;
  onChange: (next: AnyWidget[]) => void;
  nameOf: (widget: AnyWidget) => string;
  children: (widget: AnyWidget, handle: ReactNode) => ReactNode;
}) {
  const t = useTranslations("visualisation.move");
  const rtl = directionOf(useLocale()) === "rtl";
  const grid = useRef<HTMLDivElement>(null);
  const dragging = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const [preview, setPreview] = useState<{ id: string; widgets: AnyWidget[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const placed = new Map((preview?.widgets ?? widgets).map((w) => [w.id, w]));

  /** The widgets with the dragged one where the pointer is. */
  const under = (drag: Drag, e: PointerEvent): AnyWidget[] => {
    const across = Math.round(((e.pageX - drag.startX) * (rtl ? -1 : 1)) / drag.columnStep);
    const down = Math.round((e.pageY - drag.startY) / (ROW + GAP));
    return drag.mode === "move"
      ? moveTo(widgets, drag.id, { x: drag.from.x + across, y: drag.from.y + down })
      : resizeTo(widgets, drag.id, { w: drag.from.w + across, h: drag.from.h + down });
  };
  const end = () => {
    dragging.current = null;
    setPreview(null);
  };
  const onMove = useEffectEvent((e: PointerEvent) => {
    const drag = dragging.current;
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.pageX - drag.startX, e.pageY - drag.startY) < STILL) return;
    drag.moved = true;
    setPreview({ id: drag.id, widgets: under(drag, e) });
  });
  const onUp = useEffectEvent((e: PointerEvent) => {
    const drag = dragging.current;
    if (!drag) return;
    if (drag.moved) {
      const next = under(drag, e);
      if (next !== widgets) onChange(next);
      // the click that follows isn't one on the handle
      justDragged.current = true;
      setTimeout(() => {
        justDragged.current = false;
      }, 0);
    }
    end();
  });
  const onStop = useEffectEvent((e: Event) => {
    if (!dragging.current || (e instanceof KeyboardEvent && e.key !== "Escape")) return;
    end();
  });

  // on the window: the pointer leaves the handle as soon as things move
  useEffect(() => {
    if (!editing) return;
    const move = (e: PointerEvent) => onMove(e);
    const up = (e: PointerEvent) => onUp(e);
    const stop = (e: Event) => onStop(e);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", stop);
    };
  }, [editing]);

  const start = (widget: AnyWidget, mode: Drag["mode"]) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || !grid.current) return;
    dragging.current = {
      id: widget.id,
      mode,
      startX: e.pageX,
      startY: e.pageY,
      from: widget,
      columnStep: (grid.current.clientWidth + GAP) / COLUMNS,
      moved: false,
    };
  };

  const steps = (widget: AnyWidget) => {
    const size = (w: number, h: number) => resizeTo(widgets, widget.id, { w: widget.w + w, h: widget.h + h });
    return [
      { key: "start", Icon: ArrowLeft, flips: true, next: moveStep(widgets, widget.id, "start") },
      { key: "end", Icon: ArrowRight, flips: true, next: moveStep(widgets, widget.id, "end") },
      { key: "up", Icon: ArrowUp, flips: false, next: moveStep(widgets, widget.id, "up") },
      { key: "down", Icon: ArrowDown, flips: false, next: moveStep(widgets, widget.id, "down") },
      { key: "wider", Icon: UnfoldHorizontal, flips: false, next: size(1, 0) },
      { key: "narrower", Icon: FoldHorizontal, flips: false, next: size(-1, 0) },
      { key: "taller", Icon: UnfoldVertical, flips: false, next: size(0, 1) },
      { key: "shorter", Icon: FoldVertical, flips: false, next: size(0, -1) },
    ] as const;
  };

  return (
    <div ref={grid} className="flex flex-col gap-4 md:grid md:grid-cols-12" style={{ gridAutoRows: ROW }}>
      {/* in reading order for the keyboard and the phone; it only changes once the pointer lets go */}
      {inReadingOrder(widgets).map((widget) => {
        const at = placed.get(widget.id) ?? widget;
        const name = nameOf(widget);
        const style = {
          "--column": `${at.x + 1} / span ${at.w}`,
          "--row": `${at.y + 1} / span ${at.h}`,
        } as CSSProperties;
        const kpi = !isLocked(widget) && widget.chart.type === "kpi";
        return (
          <div
            key={widget.id}
            style={style}
            className={`relative min-w-0 md:h-auto md:[grid-column:var(--column)] md:[grid-row:var(--row)] ${kpi || isLocked(widget) ? "h-36" : "h-80"} ${
              preview?.id === widget.id ? "z-10 rounded-lg opacity-90 ring-2 ring-primary select-none" : ""
            }`}
          >
            {children(
              widget,
              editing ? (
                <button
                  type="button"
                  className={handleClass}
                  onPointerDown={start(widget, "move")}
                  onClick={() => {
                    if (!justDragged.current) setOpen((id) => (id === widget.id ? null : widget.id));
                  }}
                  aria-expanded={open === widget.id}
                  aria-label={t("handle", { name })}
                  title={t("handle", { name })}
                >
                  <GripVertical className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null,
            )}
            {editing && open === widget.id && (
              <div
                role="group"
                aria-label={t("title", { name })}
                className="absolute start-2 top-12 z-20 hidden max-w-full flex-wrap items-center gap-1 rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg md:flex"
              >
                {steps(widget).map(({ key, Icon, flips, next }) => (
                  <button
                    key={key}
                    type="button"
                    className={stepClass}
                    // still focusable: the keyboard doesn't lose its place at the edge
                    aria-disabled={next === widgets}
                    onClick={() => next !== widgets && onChange(next)}
                    aria-label={t(key)}
                    title={t(key)}
                  >
                    <Icon className={`h-4 w-4 ${flips ? "rtl:-scale-x-100" : ""}`} aria-hidden="true" />
                  </button>
                ))}
                <span role="status" className="px-1 text-xs text-muted-foreground">
                  {t("place", { column: widget.x + 1, row: widget.y + 1, width: widget.w, height: widget.h })}
                </span>
              </div>
            )}
            {editing && (
              // the size by keyboard is among the buttons above
              <span
                aria-hidden="true"
                onPointerDown={start(widget, "resize")}
                className="absolute end-0 bottom-0 hidden h-5 w-5 cursor-nwse-resize touch-none rounded-ee-lg border-e-4 border-b-4 border-border hover:border-primary md:block rtl:cursor-nesw-resize pointer-coarse:h-8 pointer-coarse:w-8"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
