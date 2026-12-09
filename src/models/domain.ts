/** 不透明 ID；不能由 ID 推导课程代码或 Workday URL。 */
export type EntityId = string;
/** YYYY-MM-DD；格式及真实日期需在运行时校验。 */
export type LocalDate = string;
/** 当地 24 小时钟点 HH:mm。 */
export type LocalTime = string;
/** UTC RFC 3339 时间戳。 */
export type UtcTimestamp = string;
/** IANA 时区名称，例如 America/Vancouver。 */
export type TimeZone = string;
/** #RRGGBB；格式需在运行时校验。 */
export type HexColor = string;

export type DayOfWeek = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type DataSource = "sample" | "manual" | "official";
export type SectionComponent =
  | "LECTURE"
  | "LAB"
  | "TUTORIAL"
  | "SEMINAR"
  | "OTHER";
export type DeliveryMode = "IN_PERSON" | "ONLINE" | "HYBRID" | "UNKNOWN";
export type TimeStatus = "SCHEDULED" | "TBA" | "ASYNCHRONOUS";
export type WorkdayLinkStatus = "VERIFIED" | "UNVERIFIED" | "UNAVAILABLE";
export type ScheduleWarningCode = "TIME_TBA" | "COMPONENT_RULES_UNVERIFIED";

/** 学期：确定目录查询、课表日期范围和当地时区。 */
export interface Term {
  id: EntityId;
  name: string;
  campus: string;
  startDate: LocalDate;
  endDate: LocalDate;
  timezone: TimeZone;
  dataSource: DataSource;
  dataUpdatedAt: UtcTimestamp;
}

/** 课程本身，不包含某学期某班的教师或上课时间。 */
export interface Course {
  id: EntityId;
  code: string;
  subject: string;
  /** 字符串以保留课程编号中的字母和前导零。 */
  number: string;
  title: string;
  description: string | null;
  credits: number | null;
}

/** 每周重复的一条上课安排；时间区间为 [startTime, endTime)。 */
export interface Meeting {
  id: EntityId;
  dayOfWeek: DayOfWeek;
  startTime: LocalTime;
  endTime: LocalTime;
  startDate: LocalDate;
  endDate: LocalDate;
  excludedDates: LocalDate[];
  location: string | null;
}

/** 特定学期的具体班次；目录信息不能通过个人课表编辑请求改写。 */
export interface Section {
  id: EntityId;
  courseId: EntityId;
  termId: EntityId;
  /** 如 001，不能转换为数字。 */
  code: string;
  component: SectionComponent;
  instructors: string[];
  deliveryMode: DeliveryMode;
  timeStatus: TimeStatus;
  /** SCHEDULED 至少一项；TBA、ASYNCHRONOUS 为空，需运行时校验。 */
  meetings: Meeting[];
  workdayUrl: string | null;
  workdayLinkStatus: WorkdayLinkStatus;
  workdayVerifiedAt: UtcTimestamp | null;
  dataSource: DataSource;
  dataUpdatedAt: UtcTimestamp;
}

/** 用户加入课表的一项；颜色、备注属于个人方案。 */
export interface ScheduleItem {
  id: EntityId;
  sectionId: EntityId;
  color: HexColor;
  /** 最多 500 字符，空字符串表示无备注。 */
  note: string;
}

/** 计算结果：不同课表项的两个 Meeting 在这些日期发生重叠。 */
export interface Conflict {
  itemIds: [EntityId, EntityId];
  meetingIds: [EntityId, EntityId];
  dayOfWeek: DayOfWeek;
  overlapStartTime: LocalTime;
  overlapEndTime: LocalTime;
  dates: LocalDate[];
}

export interface ScheduleWarning {
  code: ScheduleWarningCode;
  sectionIds: EntityId[];
  message: string;
}

/** 完整课表方案；冲突与提示由程序计算，不能由写入请求提供。 */
export interface Schedule {
  id: EntityId;
  name: string;
  termId: EntityId;
  /** 创建为 1，每次成功修改递增。 */
  version: number;
  items: ScheduleItem[];
  conflicts: Conflict[];
  warnings: ScheduleWarning[];
  createdAt: UtcTimestamp;
  updatedAt: UtcTimestamp;
}

interface WorkdayLinkInfo {
  sectionId: EntityId;
  url: string;
  courseCode: string;
  sectionCode: string;
  termName: string;
  message: string;
}

/** 保持 mode 与 reason 成对；URL 是否可信仍需运行时校验。 */
export type WorkdayLink = WorkdayLinkInfo &
  (
    | { mode: "SECTION"; reason: "VERIFIED_SECTION_LINK" }
    | { mode: "HOME"; reason: "NO_VERIFIED_SECTION_LINK" }
  );

/** localStorage 中的完整 JSON 结构。 */
export interface ScheduleStorage {
  schemaVersion: 1;
  schedules: Schedule[];
}
