# Timetable Planner

[English](./README.md) | 中文

基于 [API 要求](./API.zh.md) 和 [数据模型](./src/models/domain.ts) 实现的 TypeScript API。包含 14 个操作的 [service](./src/services/timetable.ts)、[HTTP 路由](./src/http/app.ts)、[运行时校验](./src/services/validation.ts)、冲突检测和 Workday 链接解析。

[React 前端](./web/App.tsx) 使用 TypeScript、Tailwind CSS 和自定义周日历，支持课程搜索、添加和移除 Section、多个方案、逐周浏览、重叠课程并排展示、冲突提示、时间待定课程和 Workday 外链。页面通过同源 HTTP API 保存课表，刷新后可恢复同一会话的数据。

点击页眉的 `EN | 中文` 可即时切换界面语言，刷新后仍会保留所选语言。首次访问默认显示英文，中英文界面文案集中在 [`web/locales/messages.json`](./web/locales/messages.json)。

左侧每门课程按 Lecture、Lab、Tutorial 等类型分组，可分别折叠或展开。点击加号选中，再点击勾选按钮即可取消并移出课表。前端同一门课程每种类型只选一个 Section，选择同类型的新班次会替换旧班次，其他类型和其他课程保持选中；底层 API 仍保留多选能力以支持方案比较。旧课表若已有同类型的多个 Section，在主动选择新的 Section 时清理其余同类型选项。

未设置 `DATABASE_URL` 时，课程目录使用 [虚构测试数据](./src/data/sample-catalog.ts)。设置后，服务从 PostgreSQL 加载已导入的 Workday 课程。

## 课程数据获取

实际 UBC 课程通过本地 Playwright 脚本 `scripts/workday/export.mjs` 获取。在本机浏览器完成 CWL 登录与 MFA 后，脚本从 Workday 采集所选校区（`UBC-V`、`UBC-O` 或 `all`）的课程。默认自动发现 `Current Periods` 的全部学期和每个校区 `Future Periods` 的第一个学期，采集 Undergraduate 和 Graduate 课程。未设置采集上限时，超过 1500 个 Section 的查询会自动按学科分组，并在合并去重后核对总数。

JSON 默认保存到 `data/workday-exports/`，供后续导入。完整导出后，每个校区和学期最多保留两份。不完整的导出保留检查点和现有备份。

运行命令和参数详见 [scripts/workday/README.zh.md](./scripts/workday/README.zh.md)。

### PostgreSQL 课程目录

在项目根目录启动本地数据库。Compose 将 PostgreSQL 绑定到 `127.0.0.1:5432`，并用命名卷保存课程数据。

```sh
docker compose up -d
```

在 PowerShell 中复制配置并初始化数据库。导入命令会读取项目根目录的 `.env`，也可以在当前终端设置 `$env:DATABASE_URL = 'postgres://timetable:timetable@127.0.0.1:5432/timetable'`。若修改 Compose 的用户名、密码或数据库名，请同步更新连接地址。

```powershell
Copy-Item .env.example .env
npm.cmd run db:init
npm.cmd run import:workday
npm.cmd run sync:requirements
node --env-file=.env dist/server.js
```

默认从 `data/workday-exports/` 选择每个校区和学期时间戳最新的主 JSON，跳过未完成的导出。用 `npm.cmd run import:workday -- --dir "path/to/exports"` 指定目录，或用 `npm.cmd run import:workday -- --file "path/to/export.json"` 指定文件。`--allow-incomplete` 可导入部分或测试数据。每次导入都会替换该学期原有的班次。

若已在终端设置 `DATABASE_URL`，也可用 `npm.cmd start` 启动。服务启动时加载 PostgreSQL 课程目录，重新导入后重启即可看到更新。

### UBC Academic Calendar 先修要求

`npm run sync:requirements` 从 UBC Academic Calendar 同步课程先修要求和学分互斥，并补齐 PostgreSQL 课程目录中的课程简介。再次导入缺少简介的 Workday 数据时会保留已同步的简介。服务重启后，课程目录接口会显示更新的简介。

默认同步 Workday 课程目录中的所有学科。可用 `npm run sync:requirements -- --subjects CPSC_V,MATH_V --subjects COSC_O` 指定学科，学科代码需包含校区后缀。某个学科同步失败时，其余学科仍会继续，命令最终以非零状态退出。

公开接口 `GET /api/v1/requirements/CPSC_V%20320` 返回该课程的要求，以及已同步的直接先修和学分互斥课程。详见 [API 契约](./API.zh.md#51-学期与课程查询)。

## Workday 登录与 CWL 身份

右上角提供“登录 Workday”入口，在新标签页打开 `https://myworkday.ubc.ca`，以及默认用户头像和本站账号状态。UBC 官方说明学生可在该入口使用 CWL 登录：[Workday 登录说明](https://workday.students.ubc.ca/navigating-workday/)。已有 Workday 会话时，该入口可能直接进入 Workday 首页。

**打开 Workday 与登录本站是两个独立过程。** 浏览器不会让本站读取 Workday 的 Cookie、登录页面或用户名。当前未注册 UBC 身份提供方，头像旁显示“访客”；点击外链、返回窗口或创建匿名课表会话均不会变成“CWL 已登录”。本站不接收 CWL 密码，也不接受 URL、客户端 Cookie 或本地输入的用户名作为已验证身份。

- `GET /api/v1/auth/status`：无需会话，不接受查询参数；返回 `{ data: { authenticated: false, user: null, cwlLoginAvailable: false, workdayLoginUrl: "https://myworkday.ubc.ca" } }`，并设置 `Cache-Control: no-store`。
- [身份模型](./src/models/auth.ts) 为正式接入保留已验证状态；前端只有收到服务器的 `authenticated: true` 与 `user.cwlUsername` 才显示 CWL 用户名。**当前没有生成该状态的登录回调，真实身份登录尚未实现。**
- [账号组件](./web/AccountMenu.tsx) 在页面初始化及重新获得焦点时读取本站状态；请求失败时清除旧用户名，登录外链仍可使用。
- 完成用户名识别，需要先与 UBC IT 确认服务接入资格、认证协议、回调地址及允许回传的身份属性。不能假定 UBC 一定会释放 CWL 用户名。参考 [CWL 集成申请入口](https://it.ubc.ca/cwl) 和 [Shibboleth 接入说明](https://it.ubc.ca/services/accounts-passwords/shibboleth/shibboleth-faqs)。正式接入还需实现票据或签名校验、请求关联校验、会话更新和退出登录，目前均未配置。

## 启动和验证

需要支持全局 Fetch API、crypto.randomUUID 及原生 TypeScript 类型擦除的 Node.js，建议 Node.js 22.18 或更高版本。

```sh
npm ci
npm run build
npm start
```

启动后打开 **http://127.0.0.1:3000/** 查看课程表。API 地址仍为 `http://127.0.0.1:3000/api/v1`。已有服务器进程需要按 Ctrl+C 停止，再重新构建和启动，才会加载新增的首页服务。

Windows PowerShell 若阻止 npm 脚本，使用 `npm.cmd`。可设置 `PORT` 和 `APP_ORIGIN`；`APP_ORIGIN` 为浏览器实际访问的来源，例如 `http://localhost:3000`，必须与写请求的 Origin 一致。服务仅监听本机地址；部署时需要另行配置入口及持久存储。

修改前端时，可在后端保持运行的同时，另开终端执行 `npm run dev`，然后打开 `http://127.0.0.1:5173/`。Vite 提供热更新，并将 API 请求代理到默认的 3000 端口；若修改后端端口或来源，也需要调整 [Vite 代理配置](./vite.config.ts)。生产方式使用 `npm run build` 一次生成后端和 `web-dist/` 前端文件，再由 `npm start` 同源提供服务。

```sh
npm run typecheck
npm test
```

测试会先编译和构建前端，再使用 Node.js 内置测试工具验证全部 API 操作、会话隔离、日期冲突规则、错误码、持久化失败、日历日期与重叠布局、静态文件服务。

## HTTP 调用

公开目录接口无需登录：

```js
const root = "http://127.0.0.1:3000/api/v1";
const courses = await fetch(`${root}/courses?termId=term_demo&q=CPSC`)
  .then(response => response.json());
```

浏览器应与 API 同源。创建匿名会话后，浏览器自动携带 HttpOnly Cookie；写请求的 Origin 也由浏览器自动设置。以下代码在同源浏览器页面执行：

```js
const root = "/api/v1";
async function request(path, method = "GET", body) {
  const response = await fetch(`${root}${path}`, {
    method,
    credentials: "same-origin",
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw result.error;
  return result;
}

await request("/sessions", "POST");
const { data: schedule } = await request("/schedules", "POST", {
  name: "Plan A",
  termId: "term_demo",
});
const { data: updated } = await request(`/schedules/${schedule.id}/items`, "POST", {
  sectionId: "sec_demo_101",
  expectedVersion: schedule.version,
});
const { data: link } = await request("/sections/sec_demo_101/workday-link");
console.log(updated, link.url); // 将 url 绑定到 Open in Workday 链接
```

命令行或其他非浏览器调用需显式携带 `Origin: http://127.0.0.1:3000`（或配置的来源），并保存、发送会话 Cookie。此服务器不配置跨域 CORS。

### 匿名会话约定

- `POST /api/v1/sessions`：不要求请求体；新建时返回 201，已有有效会话时返回 200。
- 响应为 `{ data: { expiresAt: "UTC 时间戳" } }`。不在 JSON 中暴露会话令牌。
- 新会话设置 `timetable_session` Cookie，属性为 `HttpOnly`、`SameSite=Lax`、`Path=/api/v1` 和 `Max-Age=2592000`。HTTPS 来源增加 `Secure`。
- 会话自创建起固定有效 30 天，到期后需要创建新会话。
- 所有 HTTP 课表操作都要求有效会话，否则返回 401；其他会话的课表 ID 返回 404。
- 设置 `DATABASE_URL` 后，匿名会话、课表和课表项分别保存在 PostgreSQL 的 `anonymous_sessions`、`schedules` 和 `schedule_items` 表中。服务器重启后，原 Cookie 在有效期内仍可访问课表。数据库仅保存令牌的 SHA-256 哈希，清理过期会话时会一并删除其课表。
- 未设置 `DATABASE_URL` 时，会话和课表保存在服务器内存中，重启后丢失。

## 浏览器本地 service

若暂时不需要 HTTP，可以直接使用同一套操作，将浏览器 localStorage 注入 service：

```ts
import { createTimetableApi } from "./src/services/index.js";
import { sampleCatalog } from "./src/data/sample-catalog.js";

// 在浏览器客户端初始化，避免服务端渲染期间访问 window。
const api = createTimetableApi({ catalog: sampleCatalog, storage: window.localStorage });
const { data: schedule } = await api.createSchedule({ name: "Plan A", termId: "term_demo" });
await api.addScheduleItem(schedule.id, { sectionId: "sec_demo_101", expectedVersion: 1 });
```

此方式保存到 `ubc-timetable:v1`，刷新后保留。浏览器本地课表和 HTTP 课表分别保存。本地 service 抛出的 `TimetableError` 提供 `code`、`message`、`details`。

localStorage 不支持跨标签页原子写入；本版限定单标签页编辑。前端应监听 `storage` 事件，在该 key 变化后重新读取并使旧编辑视图失效。服务每次操作也会重新读取存储，检查 `expectedVersion`；此检查无法替代跨标签页事务。

## 实现边界

- 输入经 Zod 校验，拒绝未知写入字段及无效日期、钟点、颜色、版本、空 PATCH 等。
- 写入失败不修改已存课表；数据损坏时保留原值并返回显式错误。
- 时间重叠会保存并提示；不会阻止比较不同方案，也不保证满足学校的组件配对或注册资格。
- HTTP 请求体上限为 64 KiB；不支持的方法返回 405，未知路径返回 404。
- Workday 仅返回可供前端打开的链接，不代理登录、不自动注册、不读取注册结果。真实数据源、真实直达链接仍需单独核验。
