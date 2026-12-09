import type {
  AddScheduleItemRequest, ApiListResponse, CreateScheduleRequest, DeleteScheduleItemQuery,
  DeleteScheduleQuery, ListCoursesQuery, ListSchedulesQuery, ListSectionsQuery, ListTermsQuery,
  Schedule, ScheduleItem, ScheduleStorage, TimetableApi, UpdateScheduleItemRequest,
  UpdateScheduleRequest,
} from "../models/index.js";
import { calculateSchedule } from "./conflicts.js";
import { fail } from "./errors.js";
import { readSchedules, writeSchedules } from "./storage.js";
import type { KeyValueStorage } from "./storage.js";
import {
  addItemSchema, catalogSchema, coursesQuerySchema, createScheduleSchema, deleteSchema,
  idSchema, parse, schedulesQuerySchema, sectionsQuerySchema, termsQuerySchema,
  updateItemSchema, updateScheduleSchema,
} from "./validation.js";
import { resolveWorkdayLink } from "./workday.js";

export interface TimetableOptions {
  catalog: unknown;
  storage: KeyValueStorage;
  /** Injection points for deterministic tests; production uses crypto.randomUUID. */
  newId?: () => string;
  now?: () => string;
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function sorted<T extends { id: string }>(rows: T[], keys: Array<(value: T) => string>): T[] {
  return rows.sort((a, b) => {
    for (const key of keys) { const result = compare(key(a), key(b)); if (result) return result; }
    return compare(a.id, b.id);
  });
}

function list<T>(rows: T[], query: { page?: number | undefined; pageSize?: number | undefined }): ApiListResponse<T> {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 20;
  return { data: structuredClone(rows.slice((page - 1) * pageSize, page * pageSize)), meta: { page, pageSize, total: rows.length } };
}

/**
 * All 14 API operations. Each mutation reads, validates and writes synchronously
 * before returning a Promise, so failed mutations never change stored state.
 * Browser callers must still limit editing to one tab (localStorage has no CAS).
 */
export function createTimetableApi(options: TimetableOptions): TimetableApi {
  const catalog = parse(catalogSchema, options.catalog, "CATALOG_UNAVAILABLE");
  const terms = new Map(catalog.terms.map(t => [t.id, t]));
  const courses = new Map(catalog.courses.map(c => [c.id, c]));
  const sections = new Map(catalog.sections.map(s => [s.id, s]));

  const now = options.now ?? (() => new Date().toISOString());

  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());

  const term = (id: string) => terms.get(parse(idSchema, id, "BAD_REQUEST")) ?? fail("TERM_NOT_FOUND", "学期不存在。");

  const course = (id: string) => courses.get(parse(idSchema, id, "BAD_REQUEST")) ?? fail("COURSE_NOT_FOUND", "课程不存在。");

  const section = (id: string) => sections.get(parse(idSchema, id, "BAD_REQUEST")) ?? fail("SECTION_NOT_FOUND", "班次不存在。");

  const derive = (schedule: Schedule): Schedule => ({ ...schedule, ...calculateSchedule(schedule.items, sections) });

  function load(): ScheduleStorage {
    const state = readSchedules(options.storage);
    // Persisted references may become stale if the catalog is replaced.
    for (const schedule of state.schedules) {
      if (!terms.has(schedule.termId) || schedule.items.some(item => sections.get(item.sectionId)?.termId !== schedule.termId)) {
        fail("STORAGE_CORRUPTED", "课表引用了当前目录中不存在或学期不匹配的数据；原始数据已保留。");
      }
    }
    state.schedules = state.schedules.map(derive);
    return state;
  }

  function find(state: ScheduleStorage, id: string): Schedule {
    return state.schedules.find(s => s.id === parse(idSchema, id, "BAD_REQUEST")) ?? fail("SCHEDULE_NOT_FOUND", "课表不存在。");
  }

  function item(schedule: Schedule, id: string): ScheduleItem {
    return schedule.items.find(i => i.id === parse(idSchema, id, "BAD_REQUEST")) ?? fail("ITEM_NOT_FOUND", "课表中不存在该项。");
  }

  function checkSection(schedule: Schedule, sectionId: string, exceptItemId?: string): void {
    const selected = section(sectionId);
    if (selected.termId !== schedule.termId) fail("TERM_MISMATCH", "所选班次与课表学期不同。", { sectionId, field: "sectionId" });
    if (schedule.items.some(i => i.sectionId === sectionId && i.id !== exceptItemId)) fail("SECTION_ALREADY_ADDED", "此班次已在课表中。", { sectionId });
  }

  function mutate(id: string, expectedVersion: number, edit: (schedule: Schedule) => void): { data: Schedule } {
    const state = load();
    const schedule = find(state, id);
    if (schedule.version !== expectedVersion) fail("VERSION_CONFLICT", "课表已被修改，请重新读取后重试。", { currentVersion: schedule.version });
    edit(schedule);
    schedule.version += 1;
    schedule.updatedAt = now();
    Object.assign(schedule, derive(schedule));
    writeSchedules(options.storage, state);
    return { data: schedule };
  }

  return {

    async listTerms(query: ListTermsQuery = {}) {
      const q = parse(termsQuerySchema, query, "BAD_REQUEST");
      return list(sorted(catalog.terms.filter(t => q.campus === undefined || t.campus === q.campus), [t => t.startDate]), q);
    },

    async listCourses(query: ListCoursesQuery) {
      const q = parse(coursesQuerySchema, query, "BAD_REQUEST"); term(q.termId);
      const offered = new Set(catalog.sections.filter(s => s.termId === q.termId).map(s => s.courseId));
      const text = q.q?.toLowerCase() ?? "";
      return list(sorted(catalog.courses.filter(c => offered.has(c.id) &&
        (q.subject === undefined || c.subject.toLowerCase() === q.subject.toLowerCase()) &&
        (c.code.toLowerCase().includes(text) || c.title.toLowerCase().includes(text))), [c => c.code]), q);
    },

    async getCourse(id) { return { data: structuredClone(course(id)) }; },

    async listSections(courseId: string, query: ListSectionsQuery) {
      const q = parse(sectionsQuerySchema, query, "BAD_REQUEST"); course(courseId); term(q.termId);
      return list(sorted(catalog.sections.filter(s => s.courseId === courseId && s.termId === q.termId &&
        (q.component === undefined || s.component === q.component)), [s => s.component, s => s.code]), q);
    },

    async getSection(id) { return { data: structuredClone(section(id)) }; },

    async getWorkdayLink(id) {
      const selected = section(id);
      return { data: resolveWorkdayLink(selected, course(selected.courseId), term(selected.termId)) };
    },

    async listSchedules(query: ListSchedulesQuery = {}) {
      const q = parse(schedulesQuerySchema, query, "BAD_REQUEST");
      if (q.termId !== undefined) term(q.termId);
      return list(sorted(load().schedules.filter(s => q.termId === undefined || s.termId === q.termId), [s => s.createdAt]), q);
    },

    async createSchedule(request: CreateScheduleRequest) {
      const body = parse(createScheduleSchema, request); term(body.termId);
      const state = load();
      const timestamp = now();
      const schedule: Schedule = { id: newId(), name: body.name, termId: body.termId, version: 1,
        items: [], conflicts: [], warnings: [], createdAt: timestamp, updatedAt: timestamp };
      state.schedules.push(schedule);
      writeSchedules(options.storage, state);
      return { data: schedule };
    },

    async getSchedule(id) { return { data: find(load(), id) }; },

    async updateSchedule(id: string, request: UpdateScheduleRequest) {
      const body = parse(updateScheduleSchema, request);
      return mutate(id, body.expectedVersion, schedule => { schedule.name = body.name; });
    },

    async deleteSchedule(id: string, query: DeleteScheduleQuery) {
      const q = parse(deleteSchema, query, "BAD_REQUEST");
      const state = load(); const schedule = find(state, id);
      if (schedule.version !== q.expectedVersion) fail("VERSION_CONFLICT", "课表版本不一致。", { currentVersion: schedule.version });
      state.schedules = state.schedules.filter(s => s.id !== id);
      writeSchedules(options.storage, state);
    },

    async addScheduleItem(id: string, request: AddScheduleItemRequest) {
      const body = parse(addItemSchema, request);
      return mutate(id, body.expectedVersion, schedule => {
        checkSection(schedule, body.sectionId);
        schedule.items.push({ id: newId(), sectionId: body.sectionId, color: body.color, note: body.note });
      });
    },

    async updateScheduleItem(id: string, itemId: string, request: UpdateScheduleItemRequest) {
      const body = parse(updateItemSchema, request);
      return mutate(id, body.expectedVersion, schedule => {
        const selected = item(schedule, itemId);
        if (body.sectionId !== undefined) { checkSection(schedule, body.sectionId, itemId); selected.sectionId = body.sectionId; }
        if (body.color !== undefined) selected.color = body.color;
        if (body.note !== undefined) selected.note = body.note;
      });
    },

    async deleteScheduleItem(id: string, itemId: string, query: DeleteScheduleItemQuery) {
      const q = parse(deleteSchema, query, "BAD_REQUEST");
      return mutate(id, q.expectedVersion, schedule => {
        item(schedule, itemId); schedule.items = schedule.items.filter(i => i.id !== itemId);
      });
    },
  };
}
