import type { ApiListResponse, ApiResponse, AuthStatus, Course, CourseRequirementDetail, Schedule, Section, Term, WorkdayLink } from "../src/models/index.js";

export class RequestError extends Error {
  code: string;
  constructor(message: string, code: string, readonly status?: number) { super(message); this.code = code; }
}

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method, credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => { throw new RequestError("Network request failed", "network"); });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new RequestError(result?.error?.message ?? "", result?.error?.code ?? "INTERNAL_ERROR", response.status);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export async function getCourseRequirement(code: string): Promise<CourseRequirementDetail | null> {
  try {
    return (await request<ApiResponse<CourseRequirementDetail>>(`/requirements/${encodeURIComponent(code)}`)).data;
  } catch (error) {
    if (error instanceof RequestError && error.status === 404) return null;
    throw error;
  }
}

async function all<T>(path: string): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const result = await request<ApiListResponse<T>>(`${path}${path.includes("?") ? "&" : "?"}page=${page}&pageSize=100`);
    rows.push(...result.data);
    if (rows.length >= result.meta.total || !result.data.length) return rows;
  }
}

export const api = {
  authStatus: () => request<ApiResponse<AuthStatus>>("/auth/status"),
  session: () => request<ApiResponse<{ expiresAt: string; storage?: "memory" | "postgres" }>>("/sessions", "POST"),
  terms: () => all<Term>("/terms"),
  courses: (termId: string) => all<Course>(`/courses?termId=${encodeURIComponent(termId)}`),
  sections: (courseId: string, termId: string) => all<Section>(`/courses/${encodeURIComponent(courseId)}/sections?termId=${encodeURIComponent(termId)}`),
  schedules: (termId: string) => all<Schedule>(`/schedules?termId=${encodeURIComponent(termId)}`),
  create: (name: string, termId: string) => request<ApiResponse<Schedule>>("/schedules", "POST", { name, termId }),
  rename: (schedule: Schedule, name: string) => request<ApiResponse<Schedule>>(`/schedules/${schedule.id}`, "PATCH", { name, expectedVersion: schedule.version }),
  delete: (schedule: Schedule) => request<void>(`/schedules/${schedule.id}?expectedVersion=${schedule.version}`, "DELETE"),
  add: (schedule: Schedule, sectionId: string, color: string) => request<ApiResponse<Schedule>>(`/schedules/${schedule.id}/items`, "POST", { sectionId, color, expectedVersion: schedule.version }),
  replace: (schedule: Schedule, itemId: string, sectionId: string) => request<ApiResponse<Schedule>>(`/schedules/${schedule.id}/items/${itemId}`, "PATCH", { sectionId, expectedVersion: schedule.version }),
  remove: (schedule: Schedule, itemId: string) => request<ApiResponse<Schedule>>(`/schedules/${schedule.id}/items/${itemId}?expectedVersion=${schedule.version}`, "DELETE"),
  get: (id: string) => request<ApiResponse<Schedule>>(`/schedules/${id}`),
  link: (sectionId: string) => request<ApiResponse<WorkdayLink>>(`/sections/${encodeURIComponent(sectionId)}/workday-link`),
};
