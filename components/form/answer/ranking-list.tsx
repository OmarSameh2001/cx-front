"use client";

// Putting options in order (T2.10.9): pick them in order from the pool, then
// move them by dragging or with the up and down buttons (dragging always has
// a button to do the same, WCAG 2.2 2.5.7).

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

interface Props {
  options: string[];
  /** the options in order so far */
  ranked: string[];
  /** how many to put in order: all the options, or the first N */
  count: number;
  onChange: (ranked: string[]) => void;
  disabled?: boolean;
  label?: string;
  naming?: { "aria-labelledby"?: string; "aria-describedby"?: string; "aria-invalid"?: boolean };
}

const iconButton =
  "p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:p-2.5";

function Item({
  option,
  place,
  last,
  disabled,
  onMove,
  onRemove,
}: {
  option: string;
  place: number;
  last: boolean;
  disabled?: boolean;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("forms.ranking");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: option, disabled });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1 }}
      className="flex items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground pointer-coarse:min-h-11"
    >
      <span className="w-6 text-center text-xs font-semibold text-primary tabular-nums">{place}</span>
      <button type="button" {...attributes} {...listeners} disabled={disabled} aria-label={t("drag", { option })} className={`${iconButton} cursor-grab`}>
        <GripVertical className="h-4 w-4" />
      </button>
      <span dir="auto" className="flex-1 min-w-0 break-words">{option}</span>
      <button type="button" onClick={() => onMove(-1)} disabled={disabled || place === 1} aria-label={t("up", { option })} className={iconButton}>
        <ArrowUp className="h-4 w-4" />
      </button>
      <button type="button" onClick={() => onMove(1)} disabled={disabled || last} aria-label={t("down", { option })} className={iconButton}>
        <ArrowDown className="h-4 w-4" />
      </button>
      <button type="button" onClick={onRemove} disabled={disabled} aria-label={t("remove", { option })} className={`${iconButton} hover:text-destructive`}>
        <X className="h-4 w-4" />
      </button>
    </li>
  );
}

export default function RankingList({ options, ranked, count, onChange, disabled, label, naming }: Props) {
  const t = useTranslations("forms.ranking");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const order = ranked.filter((r) => options.includes(r));
  const pool = options.filter((o) => !order.includes(o));
  const full = order.length >= count;

  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= order.length) return;
    onChange(arrayMove(order, i, j));
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    onChange(arrayMove(order, order.indexOf(String(active.id)), order.indexOf(String(over.id))));
  };

  return (
    <div className="flex flex-col gap-3" role="group" aria-label={label} {...naming}>
      <p className="text-xs text-muted-foreground">
        {count < options.length ? t("pickTop", { count }) : t("pickAll")}
      </p>
      {order.length > 0 && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={order} strategy={verticalListSortingStrategy}>
            <ol className="flex flex-col gap-1.5 max-w-md">
              {order.map((option, i) => (
                <Item
                  key={option}
                  option={option}
                  place={i + 1}
                  last={i === order.length - 1}
                  disabled={disabled}
                  onMove={(by) => move(i, by)}
                  onRemove={() => onChange(order.filter((o) => o !== option))}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      {pool.length > 0 && !full && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{order.length ? t("next", { place: order.length + 1 }) : t("first")}</span>
          <div className="flex flex-wrap gap-2">
            {pool.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => onChange([...order, option])}
                disabled={disabled}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-sm text-foreground hover:bg-accent disabled:opacity-60 pointer-coarse:min-h-11"
              >
                <Plus className="h-3.5 w-3.5 text-muted-foreground" />
                <bdi>{option}</bdi>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
