import { createHash } from "node:crypto";

const DAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const COMPONENTS = { Lecture: "LECTURE", Laboratory: "LAB", Lab: "LAB", Tutorial: "TUTORIAL", Discussion: "TUTORIAL", Seminar: "SEMINAR" };
const hash = value => createHash("sha256").update(value).digest("hex").slice(0, 24);

export function sectionKey(row) {
  return row.reference || row.heading;
}

export function parseTime(value) {
  const match = /^(\d{1,2})(?::([0-5]\d))?([ap])m$/.exec(value.toLowerCase().replace(/[.\s]/g, ""));
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 12) throw new Error(`无法解析上课钟点：${value}`);
  const hour = Number(match[1]) % 12 + (match[3] === "p" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${match[2] ?? "00"}`;
}

function validDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseMeeting(text, sectionId, index, term) {
  const fields = text.split("|").map(field => field.trim());
  if (fields.length < 4) throw new Error("上课安排缺少星期、钟点或日期。");
  const [daysText, timeText, dateText] = fields.slice(-3);
  const dates = /^(\d{4}-\d{2}-\d{2})\s*-\s*(\d{4}-\d{2}-\d{2})$/.exec(dateText);
  const times = timeText.split(/\s+-\s+/);
  const days = daysText.split(/\s+/);
  if (!dates || !validDate(dates[1]) || !validDate(dates[2]) || times.length !== 2 || !days.every(day => DAYS[day])) {
    throw new Error("非标准每周上课安排，需人工核对。");
  }
  const startTime = parseTime(times[0]); const endTime = parseTime(times[1]);
  if (startTime >= endTime || dates[1] > dates[2] || dates[1] < term.startDate || dates[2] > term.endDate) {
    throw new Error("上课安排跨午夜、日期不合法或超出所选学期。");
  }
  return [...new Set(days)].map(day => ({
    id: `${sectionId}:m${index}:${DAYS[day]}`, dayOfWeek: DAYS[day], startTime, endTime,
    startDate: dates[1], endDate: dates[2], excludedDates: [], location: fields.slice(0, -3).join(" | ") || null,
  }));
}

/** Preserve original rows separately; do not invent data missing from the list. */
export function normalizeRows(rows, options) {
  if (!validDate(options.startDate) || !validDate(options.endDate) || options.startDate > options.endDate) throw new Error("学期起止日期无效。");
  const timestamp = options.timestamp ?? new Date().toISOString();
  const term = { id: `workday:term:${hash(`${options.campus}:${options.term}`)}`, name: `${options.term} (${options.campus})`,
    campus: options.campus === "UBC-V" ? "UBC Vancouver" : "UBC Okanagan", startDate: options.startDate, endDate: options.endDate,
    timezone: "America/Vancouver", dataSource: "manual", dataUpdatedAt: timestamp };
  const courses = new Map(); const sections = new Map(); const issues = [];
  for (const row of rows) {
    const heading = /^([A-Z][A-Z0-9_]+)\s+([A-Z0-9]+)-(.+?)\s+-\s+(.+)$/.exec(row.heading);
    if (!heading) { issues.push({ heading: row.heading, code: "UNPARSED_SECTION", message: "无法解析课程与班次代码；原始记录仍保留。" }); continue; }
    const [, subject, number, code, title] = heading;
    const expectedSuffix = options.campus === "UBC-V" ? "_V" : "_O";
    if (!subject.endsWith(expectedSuffix)) {
      issues.push({ heading: row.heading, code: "UNPARSED_SECTION", message: "课程代码校区与指定校区不匹配。" }); continue;
    }
    const courseId = `workday:course:${hash(`${subject}:${number}`)}`;
    const id = `workday:section:${hash(`${term.id}:${sectionKey(row)}`)}`;
    const summary = row.summary.split("|").map(value => value.trim());
    const component = COMPONENTS[summary[0]] ?? "OTHER";
    const credits = /(?:^|\|)\s*(\d+(?:\.\d+)?)\s+Credits?\b/i.exec(row.summary);
    const creditValue = credits ? Number(credits[1]) : null;
    if (!courses.has(courseId)) courses.set(courseId, { id: courseId, code: `${subject} ${number}`, subject, number, title, description: null, credits: creditValue });
    else if (courses.get(courseId).credits !== creditValue || courses.get(courseId).title !== title) {
      // Topic titles and variable credits may differ between Sections.
      const course = courses.get(courseId);
      if (course.credits !== creditValue) course.credits = null;
      issues.push({ heading: row.heading, code: "COURSE_VARIATION", message: "同一课程存在不同标题或学分；请参考原始班次记录。" });
    }
    let meetings = [];
    try { meetings = (row.meetingTexts ?? []).flatMap((text, index) => parseMeeting(text, id, index, term)); }
    catch (error) { issues.push({ heading: row.heading, code: "MEETING_REVIEW_REQUIRED", message: error.message }); }
    if (!meetings.length) issues.push({ heading: row.heading, code: "TIME_UNSPECIFIED", message: "列表未提供可完整解析的时间，标记为 TBA；不能据此认定异步课。" });
    const mode = summary.find(value => /Learning/.test(value)) ?? "";
    sections.set(id, { id, courseId, termId: term.id, code, component, instructors: [],
      deliveryMode: /Multi-access|Hybrid|Blended/i.test(mode) ? "HYBRID" : /In Person/i.test(mode) ? "IN_PERSON" : /Online/i.test(mode) ? "ONLINE" : "UNKNOWN",
      timeStatus: meetings.length ? "SCHEDULED" : "TBA", meetings,
      // The listing exposes JS actions, not verified stable deep links.
      workdayUrl: null, workdayLinkStatus: "UNAVAILABLE", workdayVerifiedAt: null,
      dataSource: "manual", dataUpdatedAt: timestamp });
  }
  return { catalog: { terms: [term], courses: [...courses.values()], sections: [...sections.values()] }, issues };
}

export function resultCount(text) {
  const match = /\b([\d,]+)\s+Results?\b/i.exec(text);
  return match ? Number(match[1].replaceAll(",", "")) : /\b0\s+item\(s\)/i.test(text) ? 0 : null;
}

export function makeReport(rows, options, expectedTotal, reason, bounds) {
  const dateBounds = { startDate: bounds.startDate, endDate: bounds.endDate };
  const normalized = normalizeRows(rows, { ...options, ...dateBounds });
  const unparsed = normalized.issues.filter(issue => issue.code === "UNPARSED_SECTION").length;
  const rawComplete = reason === "complete" && expectedTotal !== null && rows.length === expectedTotal;
  return {
    format: "ubc-workday-export/v1", exportedAt: new Date().toISOString(),
    source: "Authenticated Workday course-search UI (not a public API)",
    selection: { campus: options.campus, term: options.term, academicLevel: options.level, ...dateBounds,
      ...(options.subjects?.length ? { subjects: options.subjects } : {}) },
    expectedSectionCount: expectedTotal, capturedSectionCount: rows.length,
    normalizedSectionCount: normalized.catalog.sections.length,
    complete: rawComplete && unparsed === 0 && normalized.catalog.sections.length === rows.length,
    captureComplete: rawComplete, stopReason: reason,
    limitations: ["范围仅为所选校区、学期和 Academic Level 的搜索结果。", "教师、停课日期、先修课及组件配对规则尚未从详情采集。", "TBA 可能表示数据缺失或不支持的时间格式；导入前请检查 issues。", "workdayUrl 未经重登录核验，全部保留 null。"],
    ...normalized, rawSections: rows,
  };
}
