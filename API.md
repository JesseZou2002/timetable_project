# Timetable Planner API 设计文档

中文 | [English](./API.en.md)

版本：0.1.0（设计草案）  
日期：2026-11-07  
需求来源：[分享会话](https://chatgpt.com/share/6aef9b54-a914-83e8-8252-816b452d4780)

## 1. 需求与范围

初期目标：**“点击 timetable 中编辑好的课之后跳转到 Workday 手动选课。”**

核心流程：选择学期 → 搜索课程 → 选择 Section → 编辑并保存课表 → 点击课程 → 打开 Workday → 用户手动选课。

本版定义课程查询、Section 查询、课表增删改查、冲突提示及 Workday 跳转信息。多个课表方案、冲突检测、本地持久化是便于实现这一流程的设计建议，并非你已单独确认的需求。暂不包含自动注册课程、同步 Workday Saved Schedule、自动排课、课程推荐或 CWL 登录代理。

**本文是接口契约；已实现对应 service 和本地开发用 HTTP API，启动及调用方式见 [README](./README.md)。** 所有课程、Section、日期和 ID 示例均为虚构测试数据，不代表真实开课或可注册状态。尚未确认课程数据来源及稳定的 Section 直达链接。

## 2. 实现方式

建议前端采用 React + TypeScript + Next.js。为保持第一版简单，将课程和课表操作封装为异步 service；课程目录先读取测试 JSON，课表先保存在 localStorage。本文同时定义后续可采用的 HTTP 映射，接入 Next.js Route Handlers 时可保持相同的数据模型。

| 模块 | 第一版本地实现 | 后续 HTTP 实现 |
| --- | --- | --- |
| 课程目录 | 只读测试 JSON，按学期查询 | `/api/v1/terms`、`/courses`、`/sections` |
| 课表保存 | localStorage，通过 service 访问 | `/api/v1/schedules` |
| 冲突检查 | 前端纯函数 | 写入课表时服务端复核 |
| Workday 跳转 | 由受信课程目录解析目标链接 | 返回跳转信息的只读接口 |

本地 service 的参数和返回数据与下文相同；没有 HTTP 状态码时，抛出包含同样 `code`、`message`、`details` 的业务错误。本地版本不需要启动后端，也不需要数据库。

### 保存边界

- localStorage key：`ubc-timetable:v1`，值为 `{ schemaVersion: 1, schedules: Schedule[] }`。
- 本地数据仅属于当前浏览器和站点；刷新后保留，清理浏览器数据后丢失，不支持跨设备同步。
- 写入前校验结构；存储损坏时报 `STORAGE_CORRUPTED`，保留原值供恢复；存储不可用或空间不足时报 `STORAGE_UNAVAILABLE`，不得提示保存成功。
- **若启用 HTTP 课表持久化，必须先实现用户或匿名会话隔离。** 建议以服务端生成的随机匿名会话配合 HttpOnly、SameSite=Lax Cookie 标识所有者，生产环境启用 Secure；写请求校验 Origin。禁止接受请求中的 `ownerId`，禁止仅凭课表 ID 访问他人的数据。无会话返回 401，非本人的资源统一返回 404。
- HTTP 实现使用匿名会话隔离课表。先同源调用 `POST /api/v1/sessions`，新会话返回 201，已有会话返回 200，响应为 `{ data: { expiresAt: string } }`。令牌通过 HttpOnly Cookie 下发，默认自创建起有效 30 天，HTTPS 来源设置 Secure。设置 `DATABASE_URL` 时，PostgreSQL 中的会话和课表可在服务重启后继续访问。未设置时，服务器在内存中保存会话和课表。完整约定见 [README](./README.md#匿名会话约定)。

## 3. 通用约定

- HTTP Base URL：`/api/v1`，请求和响应使用 `application/json`（204 无响应体）。
- ID 为不透明字符串，客户端不得从 ID 推导学期、课程或 Workday URL。
- 时间戳使用 UTC RFC 3339，例如 `2026-11-07T21:00:00Z`；上课日期和钟点按学期的 IANA 时区解释。UBC Vancouver 示例为 `America/Vancouver`，不能写死 UTC 偏移。
- 星期采用 ISO 8601：1 为周一，7 为周日；时间采用 24 小时制 `HH:mm`。
- 列表采用 `page`（默认 1，最小 1）、`pageSize`（默认 20，范围 1–100）。排序固定为各接口指定字段升序，再按 ID 升序。
- JSON 对象拒绝未知写入字段，避免拼写错误被静默忽略；缺少必填字段、字段类型错误或语义校验失败返回 422，JSON 语法错误及无效查询参数返回 400。
- 成功单对象响应：`{ "data": object }`；列表响应：`{ "data": [], "meta": { "page": 1, "pageSize": 20, "total": 0 } }`。空列表正常返回 200。
- 更新采用原子操作；失败不修改已有课表。课表的每次成功写入均增加 `version` 并更新 `updatedAt`。

错误格式：

```json
{
  "error": {
    "code": "TERM_MISMATCH",
    "message": "所选 Section 与课表不属于同一学期。",
    "details": { "sectionId": "sec_demo_101", "field": "sectionId" }
  }
}
```

## 4. 数据模型

下列 TypeScript 定义是接口数据形状说明。对应的代码定义见 [领域模型](./src/models/domain.ts)，请求、响应、错误及 service 契约见 [API 类型](./src/models/api.ts)，可通过 [统一导出入口](./src/models/index.ts) 引入。[service 实现](./src/services/timetable.ts) 和 [运行时校验](./src/services/validation.ts) 已按此契约实现。所有字段必填，除非使用 `?`；可空字段明确写为 `null`。

```ts
type Term = {
  id: string;
  name: string;
  campus: string;
  startDate: string; // YYYY-MM-DD，含当天
  endDate: string;   // YYYY-MM-DD，含当天
  timezone: string; // IANA 时区
  dataSource: "sample" | "manual" | "official";
  dataUpdatedAt: string;
};

type Course = {
  id: string;
  code: string;       // 如 CPSC 320，展示值而非主键
  subject: string;    // 如 CPSC
  number: string;     // 如 320
  title: string;
  description: string | null;
  credits: number | null;
};

type Meeting = {
  id: string;
  dayOfWeek: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  startTime: string;
  endTime: string;
  startDate: string;
  endDate: string;
  excludedDates: string[]; // 该循环内的停课日期，YYYY-MM-DD
  location: string | null;
};

type Section = {
  id: string;
  courseId: string;
  termId: string;
  code: string; // 保留 001 等前导零
  component: "LECTURE" | "LAB" | "TUTORIAL" | "SEMINAR" | "OTHER";
  instructors: string[];
  deliveryMode: "IN_PERSON" | "ONLINE" | "HYBRID" | "UNKNOWN";
  timeStatus: "SCHEDULED" | "TBA" | "ASYNCHRONOUS";
  meetings: Meeting[];
  workdayUrl: string | null;
  workdayLinkStatus: "VERIFIED" | "UNVERIFIED" | "UNAVAILABLE";
  workdayVerifiedAt: string | null;
  dataSource: "sample" | "manual" | "official";
  dataUpdatedAt: string;
};


// 单一 Schedule 里加入的课程
type ScheduleItem = {
  id: string;
  sectionId: string;
  color: string; // #RRGGBB
  note: string;  // 最多 500 字符
};

type Conflict = {
  itemIds: [string, string];
  meetingIds: [string, string];
  dayOfWeek: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  overlapStartTime: string;
  overlapEndTime: string;
  dates: string[]; // 排除停课日后，实际发生该重叠的日期，升序
};

// 每个学生可以创建多个timetable方案
type Schedule = {
  id: string;
  name: string;
  termId: string;
  version: number; // 创建时为 1
  items: ScheduleItem[];
  conflicts: Conflict[]; // 计算字段，不接受客户端写入
  warnings: Array<{
    code: "TIME_TBA" | "COMPONENT_RULES_UNVERIFIED";
    sectionIds: string[];
    message: string;
  }>;
  createdAt: string;
  updatedAt: string;
};

type WorkdayLink = {
  sectionId: string;
  url: string;
  mode: "SECTION" | "HOME";
  reason: "VERIFIED_SECTION_LINK" | "NO_VERIFIED_SECTION_LINK";
  courseCode: string;
  sectionCode: string;
  termName: string;
  message: string;
};
```

Section 属于某个学期；Course 是课程本身。Lecture、Lab、Tutorial 分别是独立 Section，通过各自的课表项加入。第一版不假定知道学校的组件配对规则，也不保证满足先修课、学分或注册资格。

`SCHEDULED` 必须有至少一个 Meeting；`TBA`、`ASYNCHRONOUS` 的 `meetings` 为空。每条 Meeting 表示每周同一星期、同一钟点的循环；多日课程分别建 Meeting。日期必须在学期范围内，开始日期不晚于结束日期，`startTime < endTime`。本版不支持跨午夜和隔周循环，此类数据不能悄悄转换为每周循环。

## 5. 接口清单

所有路径均相对于 `/api/v1`。目录读取无需会话；HTTP 课表接口必须遵守前述所有者隔离。所有接口均可能返回通用 400/422；以下列出主要业务错误。

| 方法 | 路径 | 用途 | 成功状态 |
| --- | --- | --- | --- |
| GET | `/terms` | 查询可用学期 | 200 |
| GET | `/courses` | 在学期内搜索课程 | 200 |
| GET | `/courses/{courseId}` | 课程详情 | 200 |
| GET | `/courses/{courseId}/sections` | 查询开课 Section | 200 |
| GET | `/requirements/{code}` | 查询先修要求和学分互斥 | 200 |
| GET | `/sections/{sectionId}` | Section 详情 | 200 |
| GET | `/sections/{sectionId}/workday-link` | 获取可打开的 Workday 链接 | 200 |
| GET | `/schedules` | 查询当前所有者的课表 | 200 |
| POST | `/schedules` | 创建课表 | 201 |
| GET | `/schedules/{scheduleId}` | 获取课表 | 200 |
| PATCH | `/schedules/{scheduleId}` | 重命名课表 | 200 |
| DELETE | `/schedules/{scheduleId}` | 删除课表 | 204 |
| POST | `/schedules/{scheduleId}/items` | 添加 Section | 200 |
| PATCH | `/schedules/{scheduleId}/items/{itemId}` | 更换 Section、编辑颜色或备注 | 200 |
| DELETE | `/schedules/{scheduleId}/items/{itemId}` | 移除 Section | 200 |

### 5.1 学期与课程查询

**GET `/terms`**：支持可选 `campus` 精确筛选和分页，按 `startDate`、ID 排序。返回 Term 列表。

**GET `/courses`**：必填 `termId`；可选 `q`、`subject` 和分页。`q` 去除首尾空白后，大小写不敏感地子串匹配课程代码或标题，长度最多 100；`subject` 大小写不敏感地精确匹配。各条件取交集；仅返回该学期具有 Section 的课程，按 `code`、ID 排序。不存在的学期返回 404。

示例：`GET /api/v1/courses?termId=term_demo&q=CPSC%20320&page=1&pageSize=20`

```json
{
  "data": [{
    "id": "course_demo_320",
    "code": "CPSC 320",
    "subject": "CPSC",
    "number": "320",
    "title": "示例课程（测试数据）",
    "description": null,
    "credits": 3
  }],
  "meta": { "page": 1, "pageSize": 20, "total": 1 }
}
```

**GET `/courses/{courseId}`**：返回 `{ data: Course }`；不存在返回 404。

**GET `/courses/{courseId}/sections`**：必填 `termId`；可选 `component`（使用模型中的枚举）和分页；按 `component`、`code`、ID 排序，返回 Section 列表。课程或学期不存在返回 404；课程存在但该学期不开课返回空列表。

**GET `/requirements/{code}`**：接受含校区后缀的课程代码，例如 `GET /api/v1/requirements/CPSC_V%20320`。无需会话，查询参数返回 400，其他方法返回 405（`Allow: GET`）。数据由 `npm run sync:requirements` 从 UBC Academic Calendar 写入 PostgreSQL。课程要求查无记录或未配置 PostgreSQL 时返回 404（`COURSE_NOT_FOUND`）。

成功时返回 `{ data: { requirement, related } }`，类型见 [CourseRequirementDetail](./src/models/requirements.ts)。`requirement` 包含课程简介、先修原文（`prereqText`）、递归表达式（`prereqExpr`，节点类型为 `course`、`and` 或 `or`）、先修代码（`prerequisites`）、学分互斥原文及代码（`exclusionText`、`exclusions`），以及 UTC 同步时间（`updatedAt`）。`related` 以课程代码为键，只包含已同步的直接先修或学分互斥课程。

**GET `/sections/{sectionId}`**：返回 `{ data: Section }`；不存在返回 404。Section 的教师、时间、地点和链接均来自目录，客户端不能通过课表编辑请求改写。

### 5.2 创建、查询和重命名课表

**POST `/schedules`**

```json
{ "name": "Plan A", "termId": "term_demo" }
```

`name` 去除首尾空白后为 1–80 字符；`termId` 必须存在。返回 201 和完整 Schedule，HTTP 实现同时返回 `Location: /api/v1/schedules/{id}`。

```json
{
  "data": {
    "id": "schedule_demo",
    "name": "Plan A",
    "termId": "term_demo",
    "version": 1,
    "items": [],
    "conflicts": [],
    "warnings": [],
    "createdAt": "2026-11-07T21:00:00Z",
    "updatedAt": "2026-11-07T21:00:00Z"
  }
}
```

**GET `/schedules`**：可选 `termId` 和分页，按 `createdAt`、ID 排序，返回当前所有者的 Schedule 列表。空课表列表返回 200。提供不存在的学期返回 404。

**GET `/schedules/{scheduleId}`**：返回完整 Schedule；不存在或不属于当前所有者返回 404。

**PATCH `/schedules/{scheduleId}`**：请求 `{ "name": "Plan B", "expectedVersion": 1 }`，返回更新后的完整 Schedule。只支持修改名称；更换学期应创建新课表，避免混入不同学期的 Section。

**DELETE `/schedules/{scheduleId}?expectedVersion=2`**：成功返回 204，无响应体；同时删除其所有课表项。不删除课程目录中的课程及 Section。

### 5.3 添加课程 Section

**POST `/schedules/{scheduleId}/items`**

```json
{
  "sectionId": "sec_demo_101",
  "color": "#2563EB",
  "note": "首选 Lecture",
  "expectedVersion": 1
}
```

`sectionId`、`expectedVersion` 必填；`color` 默认 `#2563EB`，`note` 默认空字符串。返回更新后的完整 Schedule（200）；其中新生成的 ScheduleItem 含独立 ID。

规则：

- Section 必须存在，并且 `section.termId === schedule.termId`。
- 同一课表内不能重复添加同一 `sectionId`，重复返回 409。PostgreSQL 返回 `DUPLICATE_SECTION`，内存及浏览器存储返回 `SECTION_ALREADY_ADDED`。
- 允许同一课程的不同 Section 共存，方便比较方案；冲突会标出，不代表正式选课组合有效。
- 时间重叠作为提示保存，不阻止添加；响应重新计算 `conflicts` 和 `warnings`。
- Section 为 `TBA` 时返回 `TIME_TBA` 提示；有任意课表项时返回 `COMPONENT_RULES_UNVERIFIED` 提示，明确组件组合尚未核验。

### 5.4 编辑与删除课表项

**PATCH `/schedules/{scheduleId}/items/{itemId}`**

```json
{
  "sectionId": "sec_demo_102",
  "color": "#16A34A",
  "note": "改为下午的 Section",
  "expectedVersion": 2
}
```

`expectedVersion` 必填，其他字段可选，但至少提供一个业务字段。缺省字段保持原值；不接受 `null`；用 `note: ""` 清空备注。更换 Section 时应用与添加相同的存在性、学期及重复检查。成功返回更新后的完整 Schedule，失败保留原项。

“编辑课程时间”在本版指更换具有不同时间的 Section；目录中的官方上课时间不能靠拖动卡片修改。如果未来需要自定义个人事件，应另建事件模型，避免与真实 Section 混淆。

**DELETE `/schedules/{scheduleId}/items/{itemId}?expectedVersion=3`**：成功返回更新后的完整 Schedule（200），冲突与提示重新计算。课表项不存在或不属于指定课表返回 404。

### 5.5 并发修改

所有修改及删除现有课表的操作必须携带正整数 `expectedVersion`，与存储中的 `version` 做原子比较；不一致返回 409 `VERSION_CONFLICT`，`details.currentVersion` 给出当前版本。客户端重新读取后由用户重试，禁止静默覆盖。

本地实现的 version 适用于单页面顺序操作；localStorage 没有跨标签页的原子比较写入能力。第一版限定单标签页编辑，监听 `storage` 事件后使旧视图失效。后续若要求多标签页可靠写入，应使用 IndexedDB 事务或服务端事务。

## 6. 冲突检测规则

对课表中不同项的 Meeting 两两比较：

1. 星期相同。
2. 日期范围存在交集，并在交集中实际存在该星期的日期。
3. 从实际日期中排除任一 Meeting 的 `excludedDates`；没有剩余日期则无冲突。
4. 钟点区间按半开区间 `[startTime, endTime)` 比较：`max(startA, startB) < min(endA, endB)` 才冲突。因此 10:00–11:00 与 11:00–12:00 不冲突。

每对相冲突的 Meeting 返回一条 Conflict，列出实际重叠日期；去除对称重复。`TBA` 不参与时间检测，必须提示时间未知；异步课不产生上课时间冲突。`conflicts: []` 只代表已知时间没有重叠，不能说明注册资格或组件组合有效。

## 7. Workday 跳转

**GET `/sections/{sectionId}/workday-link`**：返回 `{ data: WorkdayLink }`，Section 不存在返回 404。该接口只读取课程目录，**不调用 Workday API，不提交选课，也不以 302 自动重定向**。

无已验证直达链接时的完整响应：

```json
{
  "data": {
    "sectionId": "sec_demo_101",
    "url": "https://myworkday.ubc.ca",
    "mode": "HOME",
    "reason": "NO_VERIFIED_SECTION_LINK",
    "courseCode": "CPSC 320",
    "sectionCode": "101",
    "termName": "示例学期",
    "message": "打开 Workday 后，请按学期、课程代码和 Section 手动搜索并选课。"
  }
}
```

解析规则：

- 仅当目录中的 `workdayLinkStatus === "VERIFIED"`、`workdayVerifiedAt` 非空且 URL 通过校验时，返回原始已验证链接，`mode: "SECTION"`、`reason: "VERIFIED_SECTION_LINK"`。
- 其余情况统一返回上例首页和搜索提示，包括缺失、未验证或校验失败的 URL。没有直达链接是正常降级，返回 200。
- URL 必须使用 HTTPS；使用 URL 解析器检查精确 hostname。初始允许主机仅 `myworkday.ubc.ca`；拒绝用户名/密码、非默认端口及形似 `myworkday.ubc.ca.evil.example` 的主机。实际直达链接若使用其他 Workday 主机，须先确认其归属并显式配置，不能开放整个任意域名。
- 链接由受信目录维护者人工核验；不得根据课程代码拼接，不接收客户端任意目标 URL，不保留带会话凭证或临时令牌的链接。核验包含重新登录后能否定位同一学期、同一 Section。
- 已记录的核验不保证链接永远有效；客户端同时提供“打开 Workday 首页”和可复制的课程信息。已失效链接应在目录中撤销 VERIFIED 状态。
- 第一版没有链接写入或核验管理接口；测试数据的 `workdayUrl` 使用 `null`，不能把虚构直达链接标为 VERIFIED。

前端交互约定：点击课程显示详情并提供“Open in Workday”链接。提前解析目标 URL，再使用 `<a target="_blank" rel="noopener noreferrer">` 打开，避免异步请求完成后调用 `window.open` 被拦截。若希望卡片本身直接跳转，应为编辑操作提供独立入口。

Workday 的登录与注册由用户在其页面完成；本项目不读取 CWL 密码、Workday Cookie 或选课结果。跳转后不得自动显示“选课成功”。

### 7.1 本站账号状态补充接口

`GET /api/v1/auth/status` 返回 `{ data: AuthStatus }`，无需匿名会话，不接受查询参数，响应不可缓存。类型见 [身份模型](./src/models/auth.ts)。当前值为 `authenticated: false`、`user: null`、`cwlLoginAvailable: false`、`workdayLoginUrl: "https://myworkday.ubc.ca"`。

此接口只报告本站已验证的身份；Workday 外链打开成功不构成身份验证。当前未接入 UBC SSO，不能回传 CWL 用户名，尚无正式登录回调。详情及官方接入说明见 [README](./README.md#workday-登录与-cwl-身份)。

## 8. 错误码

| HTTP 状态 | code | 含义 |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | JSON 语法错误或无效查询参数 |
| 401 | `SESSION_REQUIRED` | HTTP 课表接口缺少有效会话 |
| 403 | `ORIGIN_NOT_ALLOWED` | HTTP 写请求来源校验失败 |
| 404 | `TERM_NOT_FOUND` | 学期不存在 |
| 404 | `COURSE_NOT_FOUND` | 课程不存在 |
| 404 | `SECTION_NOT_FOUND` | Section 不存在 |
| 404 | `SCHEDULE_NOT_FOUND` | 课表不存在或无权访问 |
| 404 | `SCHEDULE_ITEM_NOT_FOUND` / `ITEM_NOT_FOUND` | 指定课表内不存在该课表项。后者用于内存及浏览器存储 |
| 409 | `DUPLICATE_SECTION` / `SECTION_ALREADY_ADDED` | 同一 Section 已在课表中。后者用于内存及浏览器存储 |
| 409 | `VERSION_CONFLICT` | 修改基于旧版本 |
| 422 | `VALIDATION_ERROR` | 必填字段、枚举、颜色、长度或时间等不合法 |
| 422 | `TERM_MISMATCH` | Section 与课表学期不同 |
| 503 | `CATALOG_UNAVAILABLE` | 目录加载失败；不能伪装成空列表 |
| 500 | `INTERNAL_ERROR` | 未预期错误，不向客户端返回内部堆栈 |
| 500（PostgreSQL）或本地错误 | `STORAGE_UNAVAILABLE` | 存储无法访问或写入失败 |
| 500（PostgreSQL）或本地错误 | `STORAGE_CORRUPTED` | 已保存数据无效或引用了当前目录中缺失或不匹配的记录 |

## 9. 验收场景

- 按学期搜索课程，选中 Lecture/Lab/Tutorial，添加后能显示对应的全部每周上课时段。
- 重复添加相同 Section 返回冲突错误；跨学期添加被拒绝，原课表保持不变。
- 更换 Section、编辑备注或颜色、删除课程后保存；刷新仍可恢复多个课表方案。
- 重叠课程可保存并显示冲突；首尾相接、不同日期范围和仅在停课日相交不误报。
- TBA 显示未知时间提示；未知组件配对规则不会被描述为已验证。
- 无直达链接时打开 Workday 首页，并显示学期、课程代码及 Section；已验证且通过 URL 校验时打开原始链接。
- 无效外部 URL 不被打开；页面不要求 CWL 密码，也不声称已完成注册。
- 存储失败时显示失败；旧版本更新返回版本冲突；HTTP 实现中无法访问另一会话的课表。

## 10. 实现前仍需确认

1. 真实课程目录的稳定数据来源、更新周期和可用字段。分享会话提到的 [UBC Course Search](https://courses.students.ubc.ca/course-search) 仅为研究起点，尚未在本项目验证为可调用 API。
2. 至少一个真实 Section 直达 URL 能否在重新登录后保持有效；确认前全部使用首页降级。
