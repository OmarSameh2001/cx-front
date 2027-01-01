// The organisation's business calendar: deadlines count its working hours,
// leave requests its working days. Every employee reads it, an admin changes it.

export interface Holiday {
  // "2027-01-07"
  date: string;
  name: string;
}

export interface BusinessCalendar {
  // an IANA name: Africa/Cairo
  timezone: string;
  // 1 Monday to 7 Sunday; 6 at most
  weekend_days: number[];
  // "09:00"
  work_start: string;
  work_end: string;
  holidays: Holiday[];
}

export interface BusinessCalendarRead extends BusinessCalendar {
  // nothing saved yet
  is_default: boolean;
  // whose was asked for; null: the organisation's
  unit_id: number | null;
  // the unit has none of its own: this is the organisation's
  inherited: boolean;
}

// a unit that has its own calendar
export interface CalendarUnit {
  id: number;
  name: string;
}

export const MAX_HOLIDAYS = 500;
