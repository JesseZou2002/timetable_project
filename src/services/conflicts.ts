import type { Conflict, ScheduleItem, ScheduleWarning, Section } from "../models/index.js";

/** Date arithmetic uses UTC only as a calendar counter, not to convert class times. */
export function calculateSchedule(items: ScheduleItem[], sections: ReadonlyMap<string, Section>): {
  conflicts: Conflict[]; warnings: ScheduleWarning[];
} {
  const conflicts: Conflict[] = [];
  const warnings: ScheduleWarning[] = [];
  const unknownTimes = items.filter(i => sections.get(i.sectionId)?.timeStatus === "TBA").map(i => i.sectionId);
  if (unknownTimes.length) warnings.push({ code: "TIME_TBA", sectionIds: unknownTimes, message: "部分班次尚未公布上课时间。" });
  if (items.length) warnings.push({ code: "COMPONENT_RULES_UNVERIFIED", sectionIds: items.map(i => i.sectionId), message: "尚未核验 Lecture、Lab、Tutorial 的组合及注册资格。" });
  for (const [index, a] of items.entries()) {
    for (const b of items.slice(index + 1)) {
      const sectionA = sections.get(a.sectionId);
      const sectionB = sections.get(b.sectionId);
      if (sectionA?.timeStatus !== "SCHEDULED" || sectionB?.timeStatus !== "SCHEDULED") continue;
      for (const ma of sectionA.meetings) for (const mb of sectionB.meetings) {
        if (ma.dayOfWeek !== mb.dayOfWeek) continue;
        const start = ma.startTime > mb.startTime ? ma.startTime : mb.startTime;
        const end = ma.endTime < mb.endTime ? ma.endTime : mb.endTime;
        if (start >= end) continue;
        const from = ma.startDate > mb.startDate ? ma.startDate : mb.startDate;
        const until = ma.endDate < mb.endDate ? ma.endDate : mb.endDate;
        if (from > until) continue;
        const excluded = new Set([...ma.excludedDates, ...mb.excludedDates]);
        const dates: string[] = [];
        const cursor = new Date(`${from}T00:00:00Z`);
        cursor.setUTCDate(cursor.getUTCDate() + (ma.dayOfWeek - (cursor.getUTCDay() || 7) + 7) % 7);
        const lastDate = new Date(`${until}T00:00:00Z`).getTime();
        while (cursor.getTime() <= lastDate) {
          const date = cursor.toISOString().slice(0, 10);
          if (!excluded.has(date)) dates.push(date);
          cursor.setUTCDate(cursor.getUTCDate() + 7);
        }
        if (dates.length) conflicts.push({ itemIds: [a.id, b.id], meetingIds: [ma.id, mb.id], dayOfWeek: ma.dayOfWeek, overlapStartTime: start, overlapEndTime: end, dates });
      }
    }
  }
  return { conflicts, warnings };
}
