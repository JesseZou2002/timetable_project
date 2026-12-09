import type { Catalog } from "../services/validation.js";
import type { DayOfWeek, Section, SectionComponent, TimeStatus } from "../models/index.js";

const timestamp = "2026-11-07T21:00:00Z";
function sampleSection(id: string, courseId: string, code: string, startTime: string, endTime: string,
  component: SectionComponent = "LECTURE", timeStatus: TimeStatus = "SCHEDULED"): Section {
  return { id, courseId, termId: "term_demo", code, component, instructors: ["Demo Instructor"],
    deliveryMode: "IN_PERSON", timeStatus,
    meetings: timeStatus === "SCHEDULED" ? ([1, 3, 5] as DayOfWeek[]).map(day => ({
      id: `${id}_m${day}`, dayOfWeek: day, startTime, endTime,
      startDate: "2026-09-08", endDate: "2026-12-04", excludedDates: [], location: "Demo Room",
    })) : [],
    workdayUrl: null, workdayLinkStatus: "UNAVAILABLE", workdayVerifiedAt: null,
    dataSource: "sample", dataUpdatedAt: timestamp,
  };
}

/** Fictional demo catalog. Not official UBC offerings or availability data. */
export const sampleCatalog: Catalog = {
  terms: [{ id: "term_demo", name: "示例学期（测试数据）", campus: "UBC Vancouver",
    startDate: "2026-09-08", endDate: "2026-12-04", timezone: "America/Vancouver",
    dataSource: "sample", dataUpdatedAt: timestamp }],
  courses: [
    { id: "course_demo_320", code: "CPSC 320", subject: "CPSC", number: "320", title: "示例课程 A（测试数据）", description: null, credits: 3 },
    { id: "course_demo_200", code: "STAT 200", subject: "STAT", number: "200", title: "示例课程 B（测试数据）", description: null, credits: 3 },
  ],
  sections: [
    sampleSection("sec_demo_101", "course_demo_320", "101", "10:00", "11:00"),
    sampleSection("sec_demo_102", "course_demo_320", "102", "14:00", "15:00"),
    sampleSection("sec_demo_lab", "course_demo_320", "L01", "15:00", "16:00", "LAB"),
    sampleSection("sec_demo_stat", "course_demo_200", "101", "10:30", "11:30"),
    sampleSection("sec_demo_tba", "course_demo_200", "T01", "00:00", "00:00", "TUTORIAL", "TBA"),
  ],
};
