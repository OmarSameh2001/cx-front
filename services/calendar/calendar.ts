import { HttpService } from "../http";
import type { BusinessCalendar, BusinessCalendarRead } from "@/dto/calendar/calendar";

// The caller's own organisation's, from the token.
export class BusinessCalendarService extends HttpService {
  async read() {
    return this.get<BusinessCalendarRead>("/business-calendar");
  }

  // admin only; replaces the whole calendar, holidays included
  async save(calendar: BusinessCalendar) {
    return this.put<BusinessCalendarRead>("/business-calendar", calendar);
  }
}
