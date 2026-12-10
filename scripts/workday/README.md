# Workday 课程导出脚本

中文 | [English](./README.en.md)

## 大查询停在 2000 条时

若文件显示 `stopReason: "no-new-results"`、`capturedSectionCount: 2000`，而预计数量更大，表示滚动后连续三批没有新增卡片；不是课程解析的 `issues` 使脚本停止。该现象疑似单次大查询的加载上限，单纯提高 `--max-batches` 无法解决。

未指定 `--subjects` 时，脚本对超过 1500 条、且未指定 `--limit` 的查询，自动按 Course Subject 分组采集：先完整枚举所选校区的学科选项，再逐组查询，按 Workday Section reference 合并去重，并与最初未筛选的总数核对。仅指定 `--limit` 时使用普通滚动，方便快速检查。

输出增加 `partitions`，记录每组的 `subject`、`expectedSectionCount`、`capturedSectionCount` 和 `stopReason`。某组不完整时停止并保留检查点，原因是 `subject-incomplete`；所有学科处理后总数仍不一致则为 `subject-count-mismatch`。只有分组采集成功且合并数量与原始总数一致，才会标记采集完整。单个学科本身过大或页面加载失败时，仍可能无法完整导出；请检查对应分组。

学科名称可能重复，脚本使用选项标识区分，输出同时保留 `subjectReference`。当前共享页面已验证枚举全部 374 个 Vancouver 学科选项、切换到 299 条计算机学科结果，以及识别无开课学科的 `0 item(s)`。完整 7604 条的重新导出仍需本地运行验证。

重新运行会生成新文件，已有导出不会被覆盖。目前检查点用于保留数据，不支持从旧文件自动续传。`TIME_UNSPECIFIED`、`MEETING_REVIEW_REQUIRED` 等提示仍需在导入前复核。

使用 Playwright 在本机可见浏览器中登录 UBC Workday，按校区、学期和课程层级通过课程列表 UI 分批读取并导出 JSON。入口为 [export.mjs](./export.mjs)，不是网站后台的自动同步服务，也不提供 Workday 登录状态给其他网页。

## 运行

先执行项目依赖安装 `npm ci`。Windows 默认使用已安装的 Microsoft Edge；如果没有 Edge，可改用 `--browser chrome`，或者先执行 `npx playwright install chromium`，再使用 `--browser chromium`。

在 PowerShell 中运行：

```powershell
npm.cmd run export:workday -- --campus UBC-V
```

`--term` 默认为 `auto`。完成一次登录和 MFA 后，脚本会逐级打开 `Start Date within` 的分类和 Academic Year 菜单。在 `Current Periods` 中，脚本导出所选校区当前 Academic Year 内的全部可勾选学期和 Session。在 `Future Periods` 中，脚本按页面顺序只取前两个 Academic Year（UBC-O 和 UBC-V 各一个），再按校区筛选，每个匹配的 Academic Year 只导出第一个可勾选学期。两个分类中重复的校区与学期组合只导出一次。

自动模式支持 `--campus UBC-V`、`--campus UBC-O` 和 `--campus all`。使用 `all` 可在同一次登录中导出两个校区。脚本按校区与学期组合依次导出，每个组合独立保存为 `<campus>-<termSlug>-<timestamp>.json`。单个导出失败或不完整时，脚本会继续处理其余组合，最后汇总状态、采集数量和输出路径。任一导出失败时退出码为 1。只有不完整的导出且无错误时，退出码为 2。

默认 `--login manual`：在打开的 UBC 页面自行登录及完成 MFA，脚本检测登录成功后继续。不会要求你把凭据发给别人。

若希望脚本填写用户名和密码：

```powershell
npm.cmd run export:workday -- --term "2026-27 Winter Term 1" --campus UBC-V --login cwl
```

`--login cwl` 会先读取脚本同目录的 `credentials.local.json`，直接使用其中预先填写的字符串：

```json
{
  "username": "你的CWL用户名",
  "password": "你的CWL密码"
}
```

这个本地文件已经创建并加入 Git 忽略，填写后不会再询问已配置的字段。文件缺失或某个字段为空时，只询问缺少的字段，密码输入不可见。重新克隆项目后可复制 [credentials.example.json](./credentials.example.json) 为 `credentials.local.json` 再填写。JSON 字符串中的双引号和反斜杠分别需要写成 `\"` 和 `\\`；密码不会自动去除首尾空格。此文件以明文保存，不要提交或分享；运行错误不会打印其内容。

只有当前页面的 origin 精确为 `https://authentication.ubc.ca` 时才会自动填写并提交。MFA、验证码或额外确认仍由你在浏览器完成。脚本不自动批准 MFA、不重试密码、不打印凭据，也不写浏览器 Cookie、登录状态、截图或完整页面 HTML。每次运行创建新的临时浏览器上下文，结束后关闭。默认的 `--login manual` 不读取本地凭据文件。

如果自动填写失败，会提示具体步骤（填写用户名、填写密码、点击 Login），不输出可能含凭据的原始 Playwright 错误。浏览器将保留，你可以直接在官方页面手动完成登录和 MFA，脚本会在最多 10 分钟内等待并自动继续。该提示本身不意味着 UBC 拒绝了密码；实际账号错误以官方页面提示为准。

使用 `--term "<学期名称>"` 可单独导出一个学期。填写 Workday 显示的完整学期名称，校区后缀由必填的 `--campus UBC-V` 或 `--campus UBC-O` 提供。脚本会搜索完整名称，例如 `2026-27 Winter Term 1 (UBC-V)`，并从所选选项读取日期范围，找不到唯一选项时停止。只有显式指定单个学期时才可使用 `--output`。

默认 `--level all` 只选择 Undergraduate 和 Graduate。可用 `--level Undergraduate`、`--level Graduate` 或 `--level "Academic Level Not Applicable"` 单独指定层级。脚本会确认每个指定层级的选择。导出的完整性以你的账号在本次筛选条件下可见的结果为准。

使用 `--subjects` 可直接在 Course Subject 中搜索并导出指定学科：

```powershell
npm.cmd run export:workday -- --campus UBC-V --subjects "CPSC_V,MATH_V,STAT_V"
```

学科代码以逗号分隔，脚本会去除首尾空格、转为大写并去重。选择单个校区时，代码须使用对应的 `_V` 或 `_O` 后缀。自动模式使用 `--campus all` 时，每个学期只处理所属校区的指定学科，并跳过没有指定学科的校区。所有指定学科均采集完整时，导出以合并去重后的班次数量作为完整性校验的总数。

建议先进行一批数据的检查：

```powershell
npm.cmd run export:workday -- --term "2026-27 Winter Term 1" --campus UBC-V --limit 50
```

`--limit` 按页面加载批次停止，可能超过指定数，不承诺精确截断；结果不足总数时退出码为 2，并标记不完整。默认不限制数量，最多处理 1000 批；可使用 `--max-batches` 调整。

## 输出

默认写入项目下 `data/workday-exports/<campus>-<termSlug>-<timestamp>.json`。例如，`2026-27 Winter Term 1` 在文件名中写为 `2026-27-Winter-Term-1`。该目录已加入 Git 忽略。

默认路径按校区和学期各保留两份导出。脚本先原子写入新文件，只有 `complete: true` 时才清理同组时间戳最早的多余文件及其检查点。其他校区、其他学期和不含学期的旧版文件名不参与清理。使用 `--output` 指定路径时，脚本拒绝覆盖已有输出，且不会扫描该目录或清理其他导出。

学科筛选导出的默认文件名为 `<campus>-<termSlug>-<timestamp>-subjects.json`，保存时保留所有已有导出。如果要将完整的学科筛选导出导入数据库，可通过 `import:workday -- --file <路径>` 指定文件。导入会替换该校区和学期已有的班次数据。

JSON 包含：

- `selection`：实际选择的校区、学期、课程层级和日期范围。学科筛选导出还包含 `subjects`。
- `expectedSectionCount`、`capturedSectionCount`：页面显示的总数与去重后的采集数量。
- `complete`：数量一致且所有记录均转换为 Section。它不代表其他学期、校区和层级，也不表示补齐了教师等详情字段。
- `captureComplete`：原始记录数量是否与页面总数一致。
- `catalog`：对应现有数据模型的 `terms`、`courses`、`sections`。
- `rawSections`：原始课程卡片内容，包含开课状态、人数和原始时间文字，方便复核和后续扩展。
- `issues`：未知时间、无法解析、同一课程的不同专题名称或可变学分等情况。

每 5 批及退出前保存 `文件名.json.partial.json` 检查点。完整导出写入后会自动删除本次检查点，自定义输出路径也适用。导出不完整或运行失败时保留已写入的检查点，也不会触发清理。数据写入临时文件后再重命名。网络中断、页面结构变化、总数变化或数量不足都不会被报告为完整导出，常规错误退出码为 1。

未知时间标为 TBA，不能据此认定异步。Discussion 暂映射为 TUTORIAL，原始格式保留在 `rawSections.summary`。教师、假期停课、组件配对规则、先修关系尚未从详情采集；不支持的时间安排保留原文并给出提示。课程名称或学分随 Section 变化时保留原始记录、标记问题，可变学分的 Course.credits 使用 null。现阶段所有 Workday 直达链接使用 null，不拼接或保存带 reloadToken 的入口地址。

这一步只生成导出文件，不会替换应用的测试目录、修改数据库或执行正式选课。请先检查 `complete` 与 `issues`，再决定导入哪些数据。

## 验证范围

DOM 选择器、50 → 100 条分批加载已在共享的已登录 Workday 页面中检查。单元测试覆盖解析、模型兼容性、数量核对及参数校验。脚本独立启动浏览器后的 CWL/MFA 登录和完整目录采集，需要在你本机实际运行验证；UBC 页面变更后可能需要更新选择器。

参考：[Playwright Locators](https://playwright.dev/docs/locators)、[认证状态文件的敏感性](https://playwright.dev/docs/auth)。
