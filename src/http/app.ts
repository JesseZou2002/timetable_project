import type {
  AddScheduleItemRequest, CreateScheduleRequest, DeleteScheduleQuery, ListCoursesQuery,
  ListSchedulesQuery, ListSectionsQuery, ListTermsQuery,
  UpdateScheduleItemRequest, UpdateScheduleRequest, AuthStatus, CourseRequirementDetail,
} from "../models/index.js";
import type { RequirementsStore } from "../db/requirements-repository.js";
import type { SessionRecord, SessionStore } from "../db/session-store.js";
import { normalizeCourseCode } from "../services/calendar-parser.js";
import { createTimetableApi } from "../services/timetable.js";
import { createMemoryStorage } from "../services/storage.js";
import { errorStatus, fail, TimetableError } from "../services/errors.js";
import { catalogSchema, parse } from "../services/validation.js";
import { WORKDAY_HOME } from "../services/workday.js";

const SESSION_COOKIE = "timetable_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

export interface HttpAppOptions {
  catalog: unknown;
  /** Canonical external origin; never inferred from an untrusted Host header. */
  origin: string;
  now?: () => number;
  sessionStore?: SessionStore;
  scheduleStorage?: "memory" | "postgres";
  sessionTtlSeconds?: number;
  requirementsStore?: RequirementsStore;
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", ...headers,
  } });
}

function query(url: URL): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(result, key)) fail("BAD_REQUEST", "查询参数不可重复。", { field: key });
    if (["page", "pageSize", "expectedVersion"].includes(key)) {
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) fail("BAD_REQUEST", "查询参数必须为正整数。", { field: key });
      result[key] = Number(value);
    } else result[key] = value;
  }
  return result;
}

async function body(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") fail("BAD_REQUEST", "请求体必须使用 application/json。");
  // Bound streamed bodies too; Content-Length alone is not trustworthy.
  const reader = request.body?.getReader();
  if (!reader) fail("BAD_REQUEST", "缺少 JSON 请求体。");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); fail("BAD_REQUEST", "请求体不能超过 64 KiB。"); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown; }
  catch { return fail("BAD_REQUEST", "请求体不是有效的 UTF-8 JSON。"); }
}

/** Fetch-compatible HTTP handler with isolated anonymous schedules. */
export function createHttpApp(options: HttpAppOptions): (request: Request) => Promise<Response> {
  const catalog = parse(catalogSchema, options.catalog, "CATALOG_UNAVAILABLE");
  const origin = new URL(options.origin).origin;
  const secure = origin.startsWith("https:");
  const now = options.now ?? Date.now;
  const publicApi = createTimetableApi({ catalog, storage: createMemoryStorage() });
  const sessions = new Map<string, SessionRecord>();
  const sessionStore: SessionStore = options.sessionStore ?? {
    async get(token, nowMs) {
      const session = sessions.get(token);
      return session && session.expiresAt > nowMs ? session : undefined;
    },
    async create(token, expiresAt) {
      const session = { api: createTimetableApi({ catalog, storage: createMemoryStorage() }), expiresAt };
      sessions.set(token, session);
      return session;
    },
    async pruneExpired(nowMs) {
      for (const [token, session] of sessions) if (session.expiresAt <= nowMs) sessions.delete(token);
    },
  };
  const sessionTtlSeconds = options.sessionTtlSeconds ?? SESSION_SECONDS;
  if (!Number.isSafeInteger(sessionTtlSeconds) || sessionTtlSeconds <= 0) {
    throw new RangeError("sessionTtlSeconds must be a positive integer");
  }
  let nextPruneAt = -Infinity;

  async function pruneExpired(timestamp: number): Promise<void> {
    if (!sessionStore.pruneExpired || timestamp < nextPruneAt) return;
    nextPruneAt = timestamp + PRUNE_INTERVAL_MS;
    try {
      await sessionStore.pruneExpired(timestamp);
    } catch {
      // Session lookups enforce the cutoff independently of cleanup.
    }
  }

  return async request => {
    try {
      const url = new URL(request.url);
      const timestamp = now();
      const cookie = request.headers.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(`${SESSION_COOKIE}=`));
      const token = cookie?.slice(SESSION_COOKIE.length + 1);
      const method = request.method;
      const path = url.pathname;
      const requirementPath = /^\/api\/v1\/requirements\/([^/]+)$/.exec(path);
      if (requirementPath && method !== "GET") {
        return json({ error: { code: "BAD_REQUEST", message: "方法不支持。", details: {} } }, 405, { Allow: "GET" });
      }
      const write = ["POST", "PATCH", "DELETE", "PUT"].includes(method);
      if (write && request.headers.get("origin") !== origin) fail("ORIGIN_NOT_ALLOWED", "写请求的 Origin 与本站不一致。");

      if (path === "/api/v1/auth/status") {
        if (method !== "GET") return json({ error: { code: "BAD_REQUEST", message: "方法不支持。", details: {} } }, 405, { Allow: "GET" });
        if (url.search) fail("BAD_REQUEST", "账号状态接口不接受查询参数。");
        // No UBC identity provider is registered for this app yet. A Workday
        // redirect, anonymous session, cookie or supplied username is NOT proof
        // of CWL authentication. Only a future verified SSO callback may set it.
        const status: AuthStatus = {
          authenticated: false, user: null, cwlLoginAvailable: false,
          workdayLoginUrl: WORKDAY_HOME,
        };
        return json({ data: status });
      }

      if (path === "/api/v1/sessions") {
        if (method !== "POST") return json({ error: { code: "BAD_REQUEST", message: "方法不支持。", details: {} } }, 405, { Allow: "POST" });
        if (url.search) fail("BAD_REQUEST", "创建会话不接受查询参数。");
        await pruneExpired(timestamp);
        const session = token ? await sessionStore.get(token, timestamp) : undefined;
        if (session) return json({ data: { expiresAt: new Date(session.expiresAt).toISOString(), storage: options.scheduleStorage ?? "memory" } });
        const newToken = globalThis.crypto.randomUUID();
        const created = await sessionStore.create(newToken, timestamp + sessionTtlSeconds * 1000, timestamp);
        return json({ data: { expiresAt: new Date(created.expiresAt).toISOString(), storage: options.scheduleStorage ?? "memory" } }, 201, {
          "Set-Cookie": `${SESSION_COOKIE}=${newToken}; Path=/api/v1; HttpOnly; SameSite=Lax; Max-Age=${sessionTtlSeconds}${secure ? "; Secure" : ""}`,
        });
      }

      const schedulePath = /^\/api\/v1\/schedules(?:\/|$)/.test(path);
      if (schedulePath) await pruneExpired(timestamp);
      const session = schedulePath && token ? await sessionStore.get(token, timestamp) : undefined;
      if (schedulePath && !session) fail("SESSION_REQUIRED", "请先创建匿名会话。");
      const api = schedulePath ? session!.api : publicApi;
      const q = query(url);
      const noQuery = () => { if (Object.keys(q).length) fail("BAD_REQUEST", "此接口不接受查询参数。"); };
      const decoded = (value: string): string => {
        try { return decodeURIComponent(value); } catch { return fail("BAD_REQUEST", "资源 ID 编码无效。"); }
      };
      if (requirementPath) {
        noQuery();
        const code = normalizeCourseCode(decoded(requirementPath[1]!));
        const store = options.requirementsStore;
        const requirement = await store?.getByCode(code);
        if (!store || !requirement) fail("COURSE_NOT_FOUND", "未找到该课程的先修要求数据。");
        const records = await store.getByCodes([...requirement.prerequisites, ...requirement.exclusions]);
        const data: CourseRequirementDetail = {
          requirement,
          related: Object.fromEntries(records.map(record => [record.code, record])),
        };
        return json({ data });
      }
      let match: RegExpExecArray | null;
      let allowed: string | undefined;
      if (path === "/api/v1/terms") {
        allowed = "GET";
        if (method === "GET") return json(await api.listTerms(q as ListTermsQuery));
      } else if (path === "/api/v1/courses") {
        allowed = "GET";
        if (method === "GET") return json(await api.listCourses(q as unknown as ListCoursesQuery));
      } else if ((match = /^\/api\/v1\/courses\/([^/]+)\/sections$/.exec(path))) {
        allowed = "GET";
        if (method === "GET") return json(await api.listSections(decoded(match[1]!), q as unknown as ListSectionsQuery));
      } else if ((match = /^\/api\/v1\/courses\/([^/]+)$/.exec(path))) {
        allowed = "GET";
        if (method === "GET") { noQuery(); return json(await api.getCourse(decoded(match[1]!))); }
      } else if ((match = /^\/api\/v1\/sections\/([^/]+)\/workday-link$/.exec(path))) {
        allowed = "GET";
        if (method === "GET") { noQuery(); return json(await api.getWorkdayLink(decoded(match[1]!))); }
      } else if ((match = /^\/api\/v1\/sections\/([^/]+)$/.exec(path))) {
        allowed = "GET";
        if (method === "GET") { noQuery(); return json(await api.getSection(decoded(match[1]!))); }
      } else if (path === "/api/v1/schedules") {
        allowed = "GET, POST";
        if (method === "GET") return json(await api.listSchedules(q as ListSchedulesQuery));
        if (method === "POST") {
          noQuery();
          const result = await api.createSchedule(await body(request) as CreateScheduleRequest);
          return json(result, 201, { Location: `/api/v1/schedules/${encodeURIComponent(result.data.id)}` });
        }
      } else if ((match = /^\/api\/v1\/schedules\/([^/]+)\/items\/([^/]+)$/.exec(path))) {
        allowed = "PATCH, DELETE";
        const id = decoded(match[1]!); const itemId = decoded(match[2]!);
        if (method === "PATCH") { noQuery(); return json(await api.updateScheduleItem(id, itemId, await body(request) as UpdateScheduleItemRequest)); }
        if (method === "DELETE") return json(await api.deleteScheduleItem(id, itemId, q as unknown as DeleteScheduleQuery));
      } else if ((match = /^\/api\/v1\/schedules\/([^/]+)\/items$/.exec(path))) {
        allowed = "POST";
        if (method === "POST") { noQuery(); return json(await api.addScheduleItem(decoded(match[1]!), await body(request) as AddScheduleItemRequest)); }
      } else if ((match = /^\/api\/v1\/schedules\/([^/]+)$/.exec(path))) {
        allowed = "GET, PATCH, DELETE";
        const id = decoded(match[1]!);
        if (method === "GET") { noQuery(); return json(await api.getSchedule(id)); }
        if (method === "PATCH") { noQuery(); return json(await api.updateSchedule(id, await body(request) as UpdateScheduleRequest)); }
        if (method === "DELETE") { await api.deleteSchedule(id, q as unknown as DeleteScheduleQuery); return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } }); }
      }
      return json({ error: { code: "BAD_REQUEST", message: allowed ? "方法不支持。" : "接口不存在。", details: {} } }, allowed ? 405 : 404, allowed ? { Allow: allowed } : {});
    } catch (error) {
      if (error instanceof TimetableError) {
        const code = !options.sessionStore && error.code.startsWith("STORAGE_") ? "INTERNAL_ERROR" : error.code;
        return json({ error: { code, message: error.message, details: error.details } }, errorStatus(code));
      }
      return json({ error: { code: "INTERNAL_ERROR", message: "服务器处理请求失败。", details: {} } }, 500);
    }
  };
}
