import type { BusinessCalendar, BusinessCalendarRead, Holiday } from "@/dto/calendar/calendar";

const byDate = (a: Holiday, b: Holiday) => a.date.localeCompare(b.date);

/** What is saved, and nothing else, in the order the API keeps it. */
export function plain(c: BusinessCalendar | BusinessCalendarRead): BusinessCalendar {
  return {
    timezone: c.timezone,
    weekend_days: [...c.weekend_days].sort((a, b) => a - b),
    work_start: c.work_start,
    work_end: c.work_end,
    holidays: c.holidays.map((h) => ({ date: h.date, name: h.name.trim() })).sort(byDate),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const sameCalendar = (a: BusinessCalendar, b: BusinessCalendar) => same(plain(a), plain(b));

/**
 * My edits put on what someone else saved meanwhile: what I changed since
 * `base` is mine, all the rest is theirs. Holidays go day by day, so theirs
 * stay unless I removed or renamed that very day.
 */
export function mergeCalendars(base: BusinessCalendar, mine: BusinessCalendar, theirs: BusinessCalendar): BusinessCalendar {
  const [b, m, t] = [plain(base), plain(mine), plain(theirs)];
  const pick = <K extends keyof BusinessCalendar>(key: K): BusinessCalendar[K] => (same(m[key], b[key]) ? t[key] : m[key]);
  const [bd, md, td] = [b, m, t].map((c) => new Map(c.holidays.map((h) => [h.date, h.name])));
  const holidays: Holiday[] = [];
  for (const date of new Set([...md.keys(), ...td.keys()])) {
    const name = md.get(date) === bd.get(date) ? td.get(date) : md.get(date);
    if (name !== undefined) holidays.push({ date, name });
  }
  // the two hours belong together: one of each could end before it starts
  const hours = same([m.work_start, m.work_end], [b.work_start, b.work_end]) ? t : m;
  return {
    timezone: pick("timezone"), weekend_days: pick("weekend_days"),
    work_start: hours.work_start, work_end: hours.work_end, holidays: holidays.sort(byDate),
  };
}

/** Every day from first to last, both included; none when last is before first. */
export function daysBetween(first: string, last: string, max: number): string[] {
  const days: string[] = [];
  // counted in UTC, where every day has 24 hours
  const end = Date.parse(`${last}T00:00:00Z`);
  for (let at = Date.parse(`${first}T00:00:00Z`); at <= end && days.length <= max; at += 86_400_000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

/** Today's date where the organisation is. */
export function todayIn(timezone: string): string {
  const options: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit" };
  try {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: timezone }).format(new Date());
  } catch {
    // a name this browser doesn't know
    return new Intl.DateTimeFormat("en-CA", options).format(new Date());
  }
}
