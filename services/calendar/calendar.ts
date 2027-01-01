import { HttpService } from "../http";
import type { BusinessCalendar, BusinessCalendarRead, CalendarUnit } from "@/dto/calendar/calendar";

const path = (unitId: number | null) => (unitId === null ? "/business-calendar" : `/business-calendar?unit_id=${unitId}`);

// The caller's own organisation's, from the token; `unitId` null is the organisation's.
export class BusinessCalendarService extends HttpService {
  async read(unitId: number | null = null) {
    return this.get<BusinessCalendarRead>(path(unitId));
  }

  // admin only: the units that have their own
  async units() {
    return this.get<CalendarUnit[]>("/business-calendar/units");
  }

  // admin only; replaces the whole calendar, holidays included
  async save(calendar: BusinessCalendar, unitId: number | null = null) {
    return this.put<BusinessCalendarRead>(path(unitId), calendar);
  }

  // admin only: the unit goes back to the organisation's
  async remove(unitId: number) {
    return this.delete<BusinessCalendarRead>(path(unitId));
  }
}
