import { createHash, randomUUID } from "node:crypto";
import type { Schedule, ScheduleItem, TimetableApi } from "../models/index.js";
import { calculateSchedule } from "../services/conflicts.js";
import { fail, TimetableError } from "../services/errors.js";
import { createMemoryStorage } from "../services/storage.js";
import { createTimetableApi } from "../services/timetable.js";
import {
  addItemSchema, catalogSchema, createScheduleSchema, deleteSchema, idSchema, parse,
  scheduleSchema, schedulesQuerySchema, updateItemSchema, updateScheduleSchema,
} from "../services/validation.js";
import { inTransaction } from "./query.js";
import type { QueryExecutor, TransactionalDb } from "./query.js";

export interface SessionRecord {
  api: TimetableApi;
  expiresAt: number;
}

export interface SessionStore {
  get(token: string, nowMs: number): Promise<SessionRecord | undefined>;
  create(token: string, expiresAt: number, nowMs: number): Promise<SessionRecord>;
  pruneExpired?(nowMs: number): Promise<void>;
}

// Read each schedule and its items in the same PostgreSQL snapshot.
const SELECT_SCHEDULES = `
  SELECT s.id, s.name, s.term_id AS "termId", s.version,
         s.created_at AS "createdAt", s.updated_at AS "updatedAt",
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'id', i.id, 'sectionId', i.section_id, 'color', i.color, 'note', i.note
           ) ORDER BY i.position, i.id)
           FROM schedule_items i WHERE i.schedule_id = s.id
         ), '[]'::jsonb) AS items
  FROM schedules s WHERE s.session_token_hash = $1`;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const iso = (timestamp: number) => new Date(timestamp).toISOString();
const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

async function storageOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TimetableError) throw error;
    return fail("STORAGE_UNAVAILABLE", "无法访问课表存储。");
  }
}

export function createPostgresSessionStore(
  db: TransactionalDb,
  input: unknown,
  options: { now?: () => string; newId?: () => string } = {},
): SessionStore {
  const catalog = parse(catalogSchema, input, "CATALOG_UNAVAILABLE");
  const publicApi = createTimetableApi({ catalog, storage: createMemoryStorage() });
  const terms = new Set(catalog.terms.map(term => term.id));
  const sections = new Map(catalog.sections.map(section => [section.id, section]));
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? randomUUID;

  function withClient<T>(run: (client: QueryExecutor) => Promise<T>): Promise<T> {
    return storageOperation(async () => {
      const client = await db.connect();
      try {
        return await run(client);
      } finally {
        client.release();
      }
    });
  }

  function transaction<T>(run: (client: QueryExecutor) => Promise<T>): Promise<T> {
    return storageOperation(() => inTransaction(db, "BEGIN", run));
  }

  function checkTerm(termId: string): void {
    if (!terms.has(termId)) fail("TERM_NOT_FOUND", "学期不存在。");
  }

  function derive(row: Record<string, unknown>): Schedule {
    const schedule = parse(scheduleSchema, { ...row, conflicts: [], warnings: [] }, "STORAGE_CORRUPTED");
    if (!terms.has(schedule.termId) || schedule.items.some(item => sections.get(item.sectionId)?.termId !== schedule.termId)) {
      fail("STORAGE_CORRUPTED", "课表引用了当前目录中不存在或学期不匹配的数据；原始数据已保留。");
    }
    return { ...schedule, ...calculateSchedule(schedule.items, sections) };
  }

  function checkSection(schedule: Schedule, sectionId: string, exceptItemId?: string): void {
    const section = sections.get(sectionId) ?? fail("SECTION_NOT_FOUND", "班次不存在。");
    if (section.termId !== schedule.termId) fail("TERM_MISMATCH", "所选班次与课表学期不同。", { sectionId, field: "sectionId" });
    if (schedule.items.some(item => item.sectionId === sectionId && item.id !== exceptItemId)) {
      fail("DUPLICATE_SECTION", "此班次已在课表中。", { sectionId });
    }
  }

  function findItem(schedule: Schedule, itemId: string): ScheduleItem {
    const id = parse(idSchema, itemId, "BAD_REQUEST");
    return schedule.items.find(item => item.id === id) ?? fail("SCHEDULE_ITEM_NOT_FOUND", "课表中不存在该项。");
  }

  function makeSession(tokenHash: string, expiresAt: number): SessionRecord {
    async function readSchedule(client: QueryExecutor, id: string): Promise<Schedule> {
      const { rows: [row] } = await client.query(`${SELECT_SCHEDULES} AND s.id = $2`, [tokenHash, id]);
      return row ? derive(row) : fail("SCHEDULE_NOT_FOUND", "课表不存在。");
    }

    async function lockSchedule(client: QueryExecutor, id: string, expectedVersion: number, deleting = false): Promise<Schedule> {
      // Acquire the parent lock before loading items so a waiting writer sees the prior writer's committed changes.
      const { rows } = await client.query(
        "SELECT id FROM schedules WHERE session_token_hash = $1 AND id = $2 FOR UPDATE", [tokenHash, id],
      );
      if (rows.length === 0) fail("SCHEDULE_NOT_FOUND", "课表不存在。");
      const schedule = await readSchedule(client, id);
      if (schedule.version !== expectedVersion) {
        fail("VERSION_CONFLICT", deleting ? "课表版本不一致。" : "课表已被修改，请重新读取后重试。", { currentVersion: schedule.version });
      }
      return schedule;
    }

    function mutate(
      scheduleId: string,
      expectedVersion: number,
      edit: (client: QueryExecutor, schedule: Schedule) => void | Promise<void>,
    ): Promise<{ data: Schedule }> {
      const id = parse(idSchema, scheduleId, "BAD_REQUEST");
      return transaction(async client => {
        const schedule = await lockSchedule(client, id, expectedVersion);
        await edit(client, schedule);
        const updated = derive({ ...schedule, version: schedule.version + 1, updatedAt: now() });
        await client.query(
          "UPDATE schedules SET name = $3, version = $4, updated_at = $5 WHERE session_token_hash = $1 AND id = $2",
          [tokenHash, id, updated.name, updated.version, updated.updatedAt],
        );
        return { data: updated };
      });
    }

    const api: TimetableApi = {
      ...publicApi,

      async listSchedules(query = {}) {
        const q = parse(schedulesQuerySchema, query, "BAD_REQUEST");
        if (q.termId !== undefined) checkTerm(q.termId);
        const rows = await withClient(async client => (await (q.termId === undefined
          ? client.query(SELECT_SCHEDULES, [tokenHash])
          : client.query(`${SELECT_SCHEDULES} AND s.term_id = $2`, [tokenHash, q.termId]))).rows);
        const schedules = rows.map(derive).sort((a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id));
        const page = q.page ?? 1;
        const pageSize = q.pageSize ?? 20;
        return {
          data: schedules.slice((page - 1) * pageSize, page * pageSize),
          meta: { page, pageSize, total: schedules.length },
        };
      },

      async getSchedule(scheduleId) {
        const id = parse(idSchema, scheduleId, "BAD_REQUEST");
        return { data: await withClient(client => readSchedule(client, id)) };
      },

      async createSchedule(request) {
        const body = parse(createScheduleSchema, request);
        checkTerm(body.termId);
        return transaction(async client => {
          const timestamp = now();
          const schedule = derive({
            ...body, id: newId(), version: 1, items: [], createdAt: timestamp, updatedAt: timestamp,
          });
          await client.query(
            "INSERT INTO schedules (id, session_token_hash, name, term_id, version, created_at, updated_at) VALUES ($1, $2, $3, $4, 1, $5, $5)",
            [schedule.id, tokenHash, schedule.name, schedule.termId, timestamp],
          );
          return { data: schedule };
        });
      },

      async updateSchedule(id, request) {
        const body = parse(updateScheduleSchema, request);
        return mutate(id, body.expectedVersion, (_client, schedule) => { schedule.name = body.name; });
      },

      async deleteSchedule(scheduleId, query) {
        const q = parse(deleteSchema, query, "BAD_REQUEST");
        const id = parse(idSchema, scheduleId, "BAD_REQUEST");
        await transaction(async client => {
          await lockSchedule(client, id, q.expectedVersion, true);
          await client.query("DELETE FROM schedules WHERE session_token_hash = $1 AND id = $2", [tokenHash, id]);
        });
      },

      async addScheduleItem(id, request) {
        const body = parse(addItemSchema, request);
        return mutate(id, body.expectedVersion, async (client, schedule) => {
          checkSection(schedule, body.sectionId);
          const item = { id: newId(), sectionId: body.sectionId, color: body.color, note: body.note };
          await client.query(
            `INSERT INTO schedule_items (id, schedule_id, section_id, color, note, position)
             SELECT $1, $2, $3, $4, $5, COALESCE(MAX(position), -1) + 1
             FROM schedule_items WHERE schedule_id = $2`,
            [item.id, schedule.id, item.sectionId, item.color, item.note],
          );
          schedule.items.push(item);
        });
      },

      async updateScheduleItem(id, itemId, request) {
        const body = parse(updateItemSchema, request);
        return mutate(id, body.expectedVersion, async (client, schedule) => {
          const item = findItem(schedule, itemId);
          if (body.sectionId !== undefined) {
            checkSection(schedule, body.sectionId, itemId);
            item.sectionId = body.sectionId;
          }
          if (body.color !== undefined) item.color = body.color;
          if (body.note !== undefined) item.note = body.note;
          await client.query(
            "UPDATE schedule_items SET section_id = $3, color = $4, note = $5 WHERE schedule_id = $1 AND id = $2",
            [schedule.id, item.id, item.sectionId, item.color, item.note],
          );
        });
      },

      async deleteScheduleItem(id, itemId, query) {
        const q = parse(deleteSchema, query, "BAD_REQUEST");
        return mutate(id, q.expectedVersion, async (client, schedule) => {
          const item = findItem(schedule, itemId);
          await client.query("DELETE FROM schedule_items WHERE schedule_id = $1 AND id = $2", [schedule.id, item.id]);
          schedule.items = schedule.items.filter(other => other.id !== item.id);
        });
      },
    };
    return { expiresAt, api };
  }

  return {
    get(token, nowMs) {
      return withClient(async client => {
        const tokenHash = hashToken(token);
        const { rows: [row] } = await client.query(
          "SELECT expires_at FROM anonymous_sessions WHERE token_hash = $1 AND expires_at > $2",
          [tokenHash, iso(nowMs)],
        );
        if (!row) return undefined;
        const value = row.expires_at;
        const expiresAt = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
        if (!Number.isFinite(expiresAt)) fail("STORAGE_CORRUPTED", "会话过期时间无效。");
        return expiresAt > nowMs ? makeSession(tokenHash, expiresAt) : undefined;
      });
    },

    create(token, expiresAt, nowMs) {
      return withClient(async client => {
        const tokenHash = hashToken(token);
        await client.query(
          "INSERT INTO anonymous_sessions (token_hash, created_at, expires_at) VALUES ($1, $2, $3)",
          [tokenHash, iso(nowMs), iso(expiresAt)],
        );
        return makeSession(tokenHash, expiresAt);
      });
    },

    pruneExpired(nowMs) {
      return withClient(async client => {
        await client.query("DELETE FROM anonymous_sessions WHERE expires_at <= $1", [iso(nowMs)]);
      });
    },
  };
}
