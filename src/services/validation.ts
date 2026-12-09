/* 使用zod 在运行时验证数据合法性避免schema冲突 */

import { z } from "zod";
import { TimetableError } from "./errors.js";
import type { ErrorCode } from "../models/index.js";

export const idSchema = z.string().min(1).max(200).refine(value => value.trim() === value, "ID cannot contain surrounding whitespace");

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

const timestamp = z.iso.datetime({ offset: false });

const source = z.enum(["sample", "manual", "official"]);

const color = z.string().regex(/^#[\da-fA-F]{6}$/);

const note = z.string().max(500);

const name = z.string().trim().min(1).max(80);

const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1);

export const componentSchema = z.enum(["LECTURE", "LAB", "TUTORIAL", "SEMINAR", "OTHER"]);

const day = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7)]);

export const termSchema = z.strictObject({
  id: idSchema, name: z.string().min(1), campus: z.string().min(1),
  startDate: date, endDate: date,
  timezone: z.string().refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Invalid timezone"),
  dataSource: source, dataUpdatedAt: timestamp,
}).refine(value => value.startDate <= value.endDate, "Invalid term range");

export const courseSchema = z.strictObject({
  id: idSchema, code: z.string().min(1), subject: z.string().min(1), number: z.string().min(1),
  title: z.string().min(1), description: z.string().nullable(), credits: z.number().nonnegative().nullable(),
});

export const meetingSchema = z.strictObject({
  id: idSchema, dayOfWeek: day, startTime: time, endTime: time,
  startDate: date, endDate: date, excludedDates: z.array(date), location: z.string().nullable(),
}).refine(value => value.startDate <= value.endDate && value.startTime < value.endTime, "Invalid meeting range")
  .refine(value => value.excludedDates.every(d => d >= value.startDate && d <= value.endDate), "Excluded date outside meeting range");

export const sectionSchema = z.strictObject({
  id: idSchema, courseId: idSchema, termId: idSchema, code: z.string().min(1),
  component: componentSchema, instructors: z.array(z.string()),
  deliveryMode: z.enum(["IN_PERSON", "ONLINE", "HYBRID", "UNKNOWN"]),
  timeStatus: z.enum(["SCHEDULED", "TBA", "ASYNCHRONOUS"]), meetings: z.array(meetingSchema),
  // 坏链接仍然可读，当读取时最终跳转到home.
  workdayUrl: z.string().nullable(), workdayLinkStatus: z.enum(["VERIFIED", "UNVERIFIED", "UNAVAILABLE"]),
  workdayVerifiedAt: timestamp.nullable(), dataSource: source, dataUpdatedAt: timestamp,
}).refine(value => value.timeStatus === "SCHEDULED" ? value.meetings.length > 0 : value.meetings.length === 0,
  "Meeting list does not match time status");

export const catalogSchema = z.strictObject({
  terms: z.array(termSchema), courses: z.array(courseSchema), sections: z.array(sectionSchema),
}).superRefine((catalog, ctx) => {
  for (const rows of [catalog.terms, catalog.courses, catalog.sections]) {
    if (new Set(rows.map(row => row.id)).size !== rows.length) ctx.addIssue({ code: "custom", message: "Duplicate catalog ID" });
  }
  for (const section of catalog.sections) {
    const term = catalog.terms.find(t => t.id === section.termId);
    if (!term || !catalog.courses.some(c => c.id === section.courseId)) {
      ctx.addIssue({ code: "custom", message: "Missing section reference" });
    }
    if (new Set(section.meetings.map(m => m.id)).size !== section.meetings.length) {
      ctx.addIssue({ code: "custom", message: "Duplicate meeting ID" });
    }
    if (term && section.meetings.some(m => m.startDate < term.startDate || m.endDate > term.endDate)) {
      ctx.addIssue({ code: "custom", message: "Meeting outside term range" });
    }
  }
});

export type Catalog = z.infer<typeof catalogSchema>;

const itemSchema = z.strictObject({ id: idSchema, sectionId: idSchema, color, note });

const conflictSchema = z.strictObject({
  itemIds: z.tuple([idSchema, idSchema]), meetingIds: z.tuple([idSchema, idSchema]), dayOfWeek: day,
  overlapStartTime: time, overlapEndTime: time, dates: z.array(date),
});

const warningSchema = z.strictObject({
  code: z.enum(["TIME_TBA", "COMPONENT_RULES_UNVERIFIED"]), sectionIds: z.array(idSchema), message: z.string(),
});

export const scheduleSchema = z.strictObject({
  id: idSchema, name, termId: idSchema, version,
  items: z.array(itemSchema), conflicts: z.array(conflictSchema), warnings: z.array(warningSchema),
  createdAt: timestamp, updatedAt: timestamp,
}).refine(value => new Set(value.items.map(i => i.id)).size === value.items.length &&
  new Set(value.items.map(i => i.sectionId)).size === value.items.length, "Duplicate schedule item");

export const storageSchema = z.strictObject({ schemaVersion: z.literal(1), schedules: z.array(scheduleSchema) })
  .refine(value => new Set(value.schedules.map(s => s.id)).size === value.schedules.length, "Duplicate schedule ID");

const pagination = { page: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(), pageSize: z.number().int().min(1).max(100).optional() };

export const termsQuerySchema = z.strictObject({ ...pagination, campus: z.string().optional() });

export const coursesQuerySchema = z.strictObject({ ...pagination, termId: idSchema, q: z.string().trim().max(100).optional(), subject: z.string().optional() });

export const sectionsQuerySchema = z.strictObject({ ...pagination, termId: idSchema, component: componentSchema.optional() });

export const schedulesQuerySchema = z.strictObject({ ...pagination, termId: idSchema.optional() });

export const createScheduleSchema = z.strictObject({ name, termId: idSchema });

export const updateScheduleSchema = z.strictObject({ name, expectedVersion: version });

export const deleteSchema = z.strictObject({ expectedVersion: version });

export const addItemSchema = z.strictObject({ sectionId: idSchema, color: color.default("#2563EB"), note: note.default(""), expectedVersion: version });

export const updateItemSchema = z.strictObject({ sectionId: idSchema.optional(), color: color.optional(), note: note.optional(), expectedVersion: version })
  .refine(value => value.sectionId !== undefined || value.color !== undefined || value.note !== undefined, "Provide at least one editable field");

export function parse<T>(schema: z.ZodType<T>, value: unknown, code: ErrorCode = "VALIDATION_ERROR"): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new TimetableError(code, "数据校验失败。", {
    issues: result.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })),
  });
  return result.data;
}
