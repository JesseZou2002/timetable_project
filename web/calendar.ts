import type { Course, Meeting, Schedule, ScheduleItem, Section } from "../src/models/index.js";
import { DEFAULT_LOCALE, translate } from "./i18n.ts";
import type { Locale } from "./i18n.ts";

const weekdayKeys = ["calendar.mon", "calendar.tue", "calendar.wed", "calendar.thu", "calendar.fri", "calendar.sat", "calendar.sun"] as const;
const weekDateFormats = {
  en: new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "short", day: "numeric" }),
  zh: new Intl.DateTimeFormat("zh-CN", { timeZone: "UTC", month: "short", day: "numeric" }),
};

export function weekdayLabels(locale: Locale = DEFAULT_LOCALE): string[] {
  return weekdayKeys.map(key => translate(locale, key));
}

export function formatWeekRange(start: string, end: string, locale: Locale = DEFAULT_LOCALE): string {
  const dates = weekDateFormats[locale];
  return translate(locale, "calendar.dateRange", {
    start: dates.format(new Date(`${start}T00:00:00Z`)),
    end: dates.format(new Date(`${end}T00:00:00Z`)),
  });
}

export const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function addDays(date: string, amount: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

export function monday(date: string): string {
  return addDays(date, 1 - (new Date(`${date}T00:00:00Z`).getUTCDay() || 7));
}

export function localToday(timezone: string): string {
  const parts = new Intl.DateTimeFormat("en", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts();
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export interface CalendarEvent {
  item: ScheduleItem;
  section: Section;
  course: Course;
  meeting: Meeting;
  start: number;
  end: number;
  lane: number;
  lanes: number;
}

/** Only occurrences on this exact date; partition overlaps into visible columns. */
export function dayEvents(date: string, schedule: Schedule | undefined, sections: Map<string, Section>, courses: Map<string, Course>): CalendarEvent[] {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  const events: CalendarEvent[] = [];
  for (const item of schedule?.items ?? []) {
    const section = sections.get(item.sectionId);
    const course = section && courses.get(section.courseId);
    if (!section || !course) continue;
    for (const meeting of section.meetings) {
      if (meeting.dayOfWeek !== weekday || date < meeting.startDate || date > meeting.endDate || meeting.excludedDates.includes(date)) continue;
      events.push({ item, section, course, meeting, start: minutes(meeting.startTime), end: minutes(meeting.endTime), lane: 0, lanes: 1 });
    }
  }
  events.sort((a, b) => a.start - b.start || a.end - b.end);
  let cluster: CalendarEvent[] = [];
  let clusterEnd = -1;
  const finish = () => {
    const laneEnds: number[] = [];
    for (const event of cluster) {
      let lane = laneEnds.findIndex(end => end <= event.start);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = event.end;
      event.lane = lane;
    }
    for (const event of cluster) event.lanes = laneEnds.length;
  };
  for (const event of events) {
    if (event.start >= clusterEnd) { finish(); cluster = []; clusterEnd = -1; }
    cluster.push(event); clusterEnd = Math.max(clusterEnd, event.end);
  }
  finish();
  return events;
}
