import type { Place } from "@/dto/visualisation/dashboard";

// The page's grid (T3.8.9): 12 columns, rows as many as needed, nothing over
// anything else and no empty row above a widget that could move up. Every
// function gives back new places; the given ones are never changed.

export const COLUMNS = 12;
export const MIN_WIDTH = 2;
export const MIN_HEIGHT = 2;
export const MAX_HEIGHT = 20;

// start and end: of the row, so they turn around with the language
export type Direction = "start" | "end" | "up" | "down";

const clamp = (n: number, low: number, high: number) => Math.min(Math.max(Math.round(n), low), high);

export function overlaps(a: Place, b: Place): boolean {
  return a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

const sharesColumn = (a: Place, b: Place) => a.x < b.x + b.w && b.x < a.x + a.w;

/** As they are read: by row, then from the start of the row. */
export function inReadingOrder<P extends Place>(items: P[]): P[] {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * Each widget as far up as it goes, taken in reading order; one that would be
 * over another goes under it. `first`: on the same row, this one goes first.
 */
export function compact<P extends Place>(items: P[], first?: string): P[] {
  const order = [...items].sort(
    (a, b) => a.y - b.y || Number(b.id === first) - Number(a.id === first) || a.x - b.x,
  );
  const placed: P[] = [];
  for (const item of order) {
    let y = 0;
    // the lowest edge above it among those in its columns: they are placed
    // top to bottom, so nothing placed later can be above
    for (const other of placed) if (sharesColumn(item, other)) y = Math.max(y, other.y + other.h);
    placed.push({ ...item, y });
  }
  const at = new Map(placed.map((p) => [p.id, p]));
  return items.map((item) => at.get(item.id)!);
}

function samePlaces(a: Place[], b: Place[]): boolean {
  return a.every((p, i) => p.x === b[i].x && p.y === b[i].y && p.w === b[i].w && p.h === b[i].h);
}

/** Puts one widget where it is wanted: those in its way go down, then all move up. */
function put<P extends Place>(items: P[], wanted: P): P[] {
  const others = inReadingOrder(items.filter((i) => i.id !== wanted.id));
  const placed: P[] = [wanted];
  for (const item of others) {
    let { y } = item;
    for (;;) {
      const inTheWay = placed.filter((p) => overlaps({ ...item, y }, p));
      if (inTheWay.length === 0) break;
      y = Math.max(...inTheWay.map((p) => p.y + p.h));
    }
    placed.push({ ...item, y });
  }
  const at = new Map(placed.map((p) => [p.id, p]));
  const next = compact(items.map((item) => at.get(item.id)!), wanted.id);
  return samePlaces(items, next) ? items : next;
}

/** The same list back when nothing changes. */
export function moveTo<P extends Place>(items: P[], id: string, to: { x: number; y: number }): P[] {
  const item = items.find((i) => i.id === id);
  if (!item) return items;
  return put(items, { ...item, x: clamp(to.x, 0, COLUMNS - item.w), y: Math.max(0, Math.round(to.y)) });
}

export function resizeTo<P extends Place>(items: P[], id: string, to: { w: number; h: number }): P[] {
  const item = items.find((i) => i.id === id);
  if (!item) return items;
  const widest = COLUMNS - item.x;
  return put(items, {
    ...item,
    w: clamp(to.w, Math.min(MIN_WIDTH, widest), widest),
    h: clamp(to.h, MIN_HEIGHT, MAX_HEIGHT),
  });
}

/** One step with the buttons: a column sideways, or past the neighbour above or below. */
export function moveStep<P extends Place>(items: P[], id: string, direction: Direction): P[] {
  const item = items.find((i) => i.id === id);
  if (!item) return items;
  if (direction === "start" || direction === "end") {
    return moveTo(items, id, { x: item.x + (direction === "start" ? -1 : 1), y: item.y });
  }
  const neighbours = items.filter((o) => o.id !== id && sharesColumn(o, item));
  if (direction === "up") {
    const above = neighbours.filter((o) => o.y < item.y).sort((a, b) => b.y - a.y)[0];
    return above ? moveTo(items, id, { x: item.x, y: above.y }) : items;
  }
  const below = neighbours.filter((o) => o.y > item.y).sort((a, b) => a.y - b.y)[0];
  return below ? moveTo(items, id, { x: item.x, y: below.y + below.h }) : items;
}

/** Where a new widget goes: the first gap that fits it, else a row of its own at the end. */
export function placeFor(items: Place[], size: { w: number; h: number }): Omit<Place, "id"> {
  const end = items.reduce((y, i) => Math.max(y, i.y + i.h), 0);
  for (let y = 0; y < end; y++) {
    for (let x = 0; x + size.w <= COLUMNS; x++) {
      const spot = { id: "", x, y, ...size };
      if (!items.some((i) => overlaps(spot, i))) return { x, y, ...size };
    }
  }
  return { x: 0, y: end, ...size };
}
