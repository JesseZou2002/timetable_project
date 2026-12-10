import type {
  Course,
  EntityId,
  HexColor,
  Schedule,
  Section,
  SectionComponent,
  Term,
  WorkdayLink,
} from "./domain.js";

/** 解析后的参数；原始 URL 查询字符串应先转换、校验。 */
export interface PaginationQuery {
  /** 默认 1，最小 1。 */
  page?: number;
  /** 默认 20，范围 1–100。 */
  pageSize?: number;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
}

export interface ApiResponse<T> {
  data: T;
}

export interface ApiListResponse<T> {
  data: T[];
  meta: PaginationMeta;
}

export interface ListTermsQuery extends PaginationQuery {
  campus?: string;
}

export interface ListCoursesQuery extends PaginationQuery {
  termId: EntityId;
  /** 去首尾空白后最多 100 字符。 */
  q?: string;
  subject?: string;
}

export interface ListSectionsQuery extends PaginationQuery {
  termId: EntityId;
  component?: SectionComponent;
}

export interface ListSchedulesQuery extends PaginationQuery {
  termId?: EntityId;
}

export interface CreateScheduleRequest {
  /** 去首尾空白后 1–80 字符。 */
  name: string;
  termId: EntityId;
}

export interface VersionedMutation {
  /** 正整数，必须与当前课表 version 相等。 */
  expectedVersion: number;
}

export interface UpdateScheduleRequest extends VersionedMutation {
  name: string;
}

export interface AddScheduleItemRequest extends VersionedMutation {
  sectionId: EntityId;
  /** 缺省时使用 #2563EB。 */
  color?: HexColor;
  /** 缺省为空字符串，最多 500 字符。 */
  note?: string;
}

/** PATCH 至少提供一个业务字段；不允许只有 expectedVersion。 */
type AtLeastOne<T> = {
  [K in keyof T]: Required<Pick<T, K>> & Partial<Omit<T, K>>;
}[keyof T];

export type UpdateScheduleItemRequest = VersionedMutation &
  AtLeastOne<{
    sectionId: EntityId;
    color: HexColor;
    note: string;
  }>;

/** DELETE 的查询参数，非请求体。 */
export type DeleteScheduleQuery = VersionedMutation;
export type DeleteScheduleItemQuery = VersionedMutation;

export type HttpErrorCode =
  | "BAD_REQUEST"
  | "SESSION_REQUIRED"
  | "ORIGIN_NOT_ALLOWED"
  | "TERM_NOT_FOUND"
  | "COURSE_NOT_FOUND"
  | "SECTION_NOT_FOUND"
  | "SCHEDULE_NOT_FOUND"
  | "ITEM_NOT_FOUND"
  | "SECTION_ALREADY_ADDED"
  | "SCHEDULE_ITEM_NOT_FOUND"
  | "DUPLICATE_SECTION"
  | "VERSION_CONFLICT"
  | "VALIDATION_ERROR"
  | "TERM_MISMATCH"
  | "CATALOG_UNAVAILABLE"
  | StorageErrorCode
  | "INTERNAL_ERROR";

export type StorageErrorCode = "STORAGE_UNAVAILABLE" | "STORAGE_CORRUPTED";
export type ErrorCode = HttpErrorCode;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** 本地 service 的错误及 HTTP 错误体共用结构。 */
export interface ApiError<C extends ErrorCode = ErrorCode> {
  code: C;
  message: string;
  details: Record<string, JsonValue>;
}

export interface ApiErrorResponse {
  error: ApiError<HttpErrorCode>;
}

/**
 * API.md 的 14 个操作契约；这里只声明类型，没有实现请求或持久化。
 * HTTP 适配器负责状态码、会话、Origin、Location 等传输层规则。
 * 失败时拒绝 Promise；来自网络/存储的 unknown 数据必须先运行时校验。
 */
export interface TimetableApi {
  listTerms(query?: ListTermsQuery): Promise<ApiListResponse<Term>>;
  listCourses(query: ListCoursesQuery): Promise<ApiListResponse<Course>>;
  getCourse(courseId: EntityId): Promise<ApiResponse<Course>>;
  listSections(
    courseId: EntityId,
    query: ListSectionsQuery,
  ): Promise<ApiListResponse<Section>>;
  getSection(sectionId: EntityId): Promise<ApiResponse<Section>>;
  getWorkdayLink(sectionId: EntityId): Promise<ApiResponse<WorkdayLink>>;
  listSchedules(query?: ListSchedulesQuery): Promise<ApiListResponse<Schedule>>;
  createSchedule(request: CreateScheduleRequest): Promise<ApiResponse<Schedule>>;
  getSchedule(scheduleId: EntityId): Promise<ApiResponse<Schedule>>;
  updateSchedule(
    scheduleId: EntityId,
    request: UpdateScheduleRequest,
  ): Promise<ApiResponse<Schedule>>;
  /** 对应 HTTP 204，无响应体。 */
  deleteSchedule(scheduleId: EntityId, query: DeleteScheduleQuery): Promise<void>;
  addScheduleItem(
    scheduleId: EntityId,
    request: AddScheduleItemRequest,
  ): Promise<ApiResponse<Schedule>>;
  updateScheduleItem(
    scheduleId: EntityId,
    itemId: EntityId,
    request: UpdateScheduleItemRequest,
  ): Promise<ApiResponse<Schedule>>;
  deleteScheduleItem(
    scheduleId: EntityId,
    itemId: EntityId,
    query: DeleteScheduleItemQuery,
  ): Promise<ApiResponse<Schedule>>;
}
