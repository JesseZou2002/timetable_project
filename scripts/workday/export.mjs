// 读取命令行参数，打开浏览器，登录 Workday，采集课程 Section 数据，保存为 JSON 文件。
// 脚本会自动读取本地配置的 CWL 凭据（credentials.local.json），缺省字段在终端输入，仍需手动 MFA。

import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { access, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, errors } from "playwright";
import { readResults, advanceResults } from "./dom.mjs";
import { makeReport, sectionKey } from "./parse.mjs";
import { CwlLoginError, submitCwlLogin } from "./login.mjs";
import { CredentialsConfigError, readLocalCredentials, resolveCredentials } from "./credentials.mjs";
import { SubjectExportError, collectSubjects, discoverSubjects, findRequestedSubjects, selectSubject } from "./subjects.mjs";
import { pruneOldExports, removeIfPresent, slugifyTerm } from "./retention.mjs";
import { PeriodDiscoveryError, discoverCurrentAndFutureTerms } from "./periods.mjs";

const ROOT = '[data-automation-id="faceted_search_result"]';
const WORKDAY_ORIGIN = "https://wd10.myworkday.com";
const WORKDAY_HOME = `${WORKDAY_ORIGIN}/ubc/d/pex/home.htmld`;
const CWL_ORIGIN = "https://authentication.ubc.ca";
const DEFAULT_LEVELS = ["Undergraduate", "Graduate"];
const PROMPT_POPUP = ':is([role="menu"], [role="listbox"])';
const PROMPT_CHIP = ':is([data-automation-id="selectedItems"], [data-automation-id="selectedItem"], [data-automation-id^="selectedItem_"])';
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const promptName = label => new RegExp(`^${escape(label)}(?:,|\\s+\\(|\\s+\\d{4}-\\d{2}-\\d{2}|$)`);

export class ExportError extends Error {}

export function defaultOutputPath(campus, term, now = Date.now(), subjects) {
  const suffix = subjects?.length ? "-subjects" : "";
  return resolve(`data/workday-exports/${campus}-${slugifyTerm(term)}-${now}${suffix}.json`);
}

export function academicLevels(level) {
  return level === "all" ? [...DEFAULT_LEVELS] : [level];
}

export function optionsFromArgs(args) {
  const { values } = parseArgs({ args, strict: true, options: {
    term: { type: "string", default: "auto" }, campus: { type: "string" }, level: { type: "string", default: "all" },
    login: { type: "string", default: "manual" }, browser: { type: "string", default: process.platform === "win32" ? "msedge" : "chromium" },
    output: { type: "string" }, subjects: { type: "string" }, limit: { type: "string" }, "max-batches": { type: "string", default: "1000" },
    help: { type: "boolean", default: false },
  } });
  if (values.help) return { help: true };
  if (!["UBC-V", "UBC-O", "all"].includes(values.campus)) throw new ExportError("请指定 --campus UBC-V、UBC-O 或 all。");
  const term = values.term.trim();
  if (!term) throw new ExportError("--term 不能为空。");
  if (/\(UBC-[VO]\)/.test(term)) throw new ExportError("--term 只填学期名称；校区通过 --campus 指定。");
  const autoTerms = term.toLowerCase() === "auto";
  if (!autoTerms && values.campus === "all") {
    throw new ExportError("显式指定单个 --term 时，--campus 必须是 UBC-V 或 UBC-O。");
  }
  if (autoTerms && values.output !== undefined) {
    throw new ExportError("自动多学期模式下不支持 --output；请省略 --output 使用默认按学期命名路径，或显式指定单个 --term。");
  }
  if (!["all", ...DEFAULT_LEVELS, "Academic Level Not Applicable"].includes(values.level)) throw new ExportError("--level 必须是 all、Undergraduate、Graduate 或 Academic Level Not Applicable。");
  if (!["manual", "cwl"].includes(values.login)) throw new ExportError("--login 必须是 manual 或 cwl。");
  if (!["msedge", "chrome", "chromium"].includes(values.browser)) throw new ExportError("--browser 必须是 msedge、chrome 或 chromium。");
  const subjects = values.subjects === undefined ? undefined : [...new Set(values.subjects.split(",").map(code => code.trim().toUpperCase()))];
  for (const code of subjects ?? []) {
    if (!/^[A-Z][A-Z0-9]+_[VO]$/.test(code)) throw new ExportError("--subjects 必须是逗号分隔的有效学科代码，例如 CPSC_V,MATH_V,STAT_V。");
    if (values.campus !== "all" && !code.endsWith(`_${values.campus.at(-1)}`)) {
      throw new ExportError(`--subjects 中的 ${code} 与 --campus ${values.campus} 不匹配。`);
    }
  }
  const positive = (value, label) => {
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new ExportError(`${label} 必须是正整数。`);
    return Number(value);
  };
  return { ...values, subjects, autoTerms, term: autoTerms ? undefined : term, maxBatches: positive(values["max-batches"], "--max-batches"),
    limit: values.limit === undefined ? Infinity : positive(values.limit, "--limit"),
    usesDefaultOutput: values.output === undefined,
    output: autoTerms ? undefined : values.output === undefined ? defaultOutputPath(values.campus, term, undefined, subjects) : resolve(values.output),
  };
}

async function hiddenPassword() {
  if (!process.stdin.isTTY) throw new ExportError("隐藏密码输入需要交互式终端；也可使用 --login manual 在浏览器登录。");
  const silent = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const readline = createInterface({ input: process.stdin, output: silent, terminal: true });
  process.stdout.write("CWL 密码（输入不可见，不会保存）: ");
  try { return await readline.question(""); }
  finally { readline.close(); process.stdout.write("\n"); }
}

export async function locatorInWorkday(page, factory, timeout = 30000, stage = "Workday 页面") {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (page.isClosed()) throw new ExportError("浏览器窗口已关闭。");
    for (const frame of page.frames()) {
      if (!frame.url().startsWith(`${WORKDAY_ORIGIN}/ubc/`)) continue;
      const candidate = factory(frame);
      if (await candidate.first().isVisible().catch(() => false)) return { frame, locator: candidate.first() };
    }
    await pause(400);
  }
  throw new ExportError(`等待【${stage}】超时。请确认登录、MFA 和网络连接正常。`);
}

async function login(page, options) {
  await page.goto(WORKDAY_HOME, { waitUntil: "domcontentloaded", timeout: 60000 });
  if (options.login === "cwl") {
    let credentials;
    try {
      await page.locator('input[name="j_username"]:visible').waitFor({ timeout: 60000 });
      if (new URL(page.url()).origin !== CWL_ORIGIN) throw new ExportError("当前不是 UBC 官方 CWL 登录页面，已停止自动填写。");
      credentials = await resolveCredentials(await readLocalCredentials(), {
        async username() {
          const terminal = createInterface({ input: process.stdin, output: process.stdout });
          try { return await terminal.question("CWL 用户名（仅本次登录使用）: "); }
          finally { terminal.close(); }
        },
        password: hiddenPassword,
      });
      if (new URL(page.url()).origin !== CWL_ORIGIN) throw new ExportError("登录页面已改变，已停止自动填写。");
      await submitCwlLogin(page, credentials.username, credentials.password);
    } catch (error) {
      // Keep the browser and continue with the same login/MFA wait. Do not
      // discard the user's session merely because an automation step failed.
      const safeMessage = error instanceof ExportError || error instanceof CwlLoginError || error instanceof CredentialsConfigError
        ? error.message : "CWL 自动登录在准备登录表单或读取终端输入时未完成。";
      console.error(safeMessage);
      if (page.isClosed()) throw new ExportError("浏览器窗口已关闭，请重新运行脚本。");
      console.log("已保留浏览器。请在官方页面手动完成登录，成功后脚本会自动继续，无需重新运行。");
    } finally {
      if (credentials) { credentials.username = ""; credentials.password = ""; }
    }
  }
  console.log("请在浏览器完成登录及 MFA；脚本会等待最多 10 分钟，不会自动批准 MFA。");
  await locatorInWorkday(page, frame => frame.getByRole("button", { name: /^Profile / }), 10 * 60 * 1000,
    "登录与 MFA 完成（Workday 首页 Profile）");
}

async function findCourseSectionsEntry(page) {
  // Avoid gateway.htmld reloadToken and the mixed-content home redirect observed in the shared browser.
  await page.goto(WORKDAY_HOME, { waitUntil: "domcontentloaded", timeout: 60000 });
  return locatorInWorkday(page, frame => frame.getByRole("button", { name: "Find Course Sections", exact: true }), 60000,
    "Find Course Sections 按钮");
}

function selectedPromptOption(scope, name) {
  return scope.getByRole("option", { name })
    .and(scope.locator(`:not(${PROMPT_POPUP} *), ${PROMPT_CHIP}, ${PROMPT_CHIP} *`));
}

export async function selectPrompt(frame, field, label, dialog = frame) {
  const input = dialog.getByRole("textbox", { name: field, exact: true });
  const name = promptName(label);
  const selected = selectedPromptOption(dialog, name);
  const dropdown = frame.locator(`${PROMPT_POPUP} :not(${PROMPT_CHIP}, ${PROMPT_CHIP} *)`);
  // A single dropdown row can expose both a checkbox and a surrounding option.
  const choices = ["menuitemcheckbox", "checkbox", "option"]
    .map(role => frame.getByRole(role, { name }).and(dropdown));
  await input.fill(label);
  await input.press("Enter");
  const deadline = Date.now() + 20000;
  let clicked = false;
  while (Date.now() < deadline) {
    if (await selected.count()) break;
    if (!clicked) {
      for (const choice of choices) {
        const count = await choice.count();
        if (!count) continue;
        if (count === 1 && await choice.isVisible()) {
          clicked = true;
          if (await choice.getAttribute("aria-checked") !== "true") {
            await choice.click({ timeout: Math.max(1, deadline - Date.now()) });
          }
        }
        break;
      }
    }
    await pause(300);
  }
  await input.press("Escape");
  const count = await selected.count();
  if (count !== 1) throw new ExportError(`无法唯一选择 ${field}：${label}（当前匹配 ${count} 项）。请核对完整名称。`);
  return await selected.innerText();
}

async function openForm(page, entry) {
  await entry.locator.click();
  return locatorInWorkday(page, frame => frame.getByRole("dialog", { name: "Find Course Sections", exact: true }), 30000,
    "Find Course Sections 弹窗");
}

export async function submitForm(form) {
  const ok = form.locator.getByRole("button", { name: "OK", exact: true });
  const validationError = form.locator.getByText(/^(?:\d+\s+)?Errors?\s*:/i).filter({ visible: true }).first();
  const timeout = 8000;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!await form.locator.isVisible()) return;
    try {
      await ok.click({ timeout: 5000 });
    } catch (error) {
      // A previous click can finish navigating while the retry is locating OK.
      if (!await form.locator.isVisible().catch(() => false)) return;
      throw error;
    }

    try {
      const closed = await Promise.race([
        form.locator.waitFor({ state: "hidden", timeout }).then(() => true),
        validationError.waitFor({ state: "visible", timeout }).then(() => false),
      ]);
      if (closed) return;
    } catch (error) {
      if (!await form.locator.isVisible().catch(() => false)) return;
      if (!(error instanceof errors.TimeoutError)) throw error;
      if (!await validationError.isVisible()) continue;
    }
    throw new ExportError("Workday 的 Find Course Sections 弹窗显示验证错误（Errors:）。请检查学期和课程层级选择。");
  }
  if (await form.locator.isVisible()) throw new ExportError("点击 OK 3 次后，Find Course Sections 弹窗仍未关闭。");
}

export async function waitForCourseResults(locator) {
  const link = locator.getByRole("link").first();
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await link.isVisible()) return;
    const snapshot = await locator.evaluate(readResults, undefined, { timeout: 5000 });
    if (snapshot.total === 0) return;
    await pause(250);
  }
}

async function openResults(page, entry, options) {
  let step = "打开弹窗";
  try {
    const form = await openForm(page, entry);
    step = "选择学期";
    const label = `${options.term} (${options.campus})`;
    const selectedText = await selectPrompt(form.frame, "Start Date within", label, form.locator);

    step = "读取学期日期";
    const selectedOption = selectedPromptOption(form.locator, promptName(label));
    const fullLabel = `${selectedText} ${await selectedOption.getAttribute("aria-label") ?? ""} ${await selectedOption.getAttribute("title") ?? ""}`;
    const dates = /(\d{4}-\d{2}-\d{2})\s*-\s*(\d{4}-\d{2}-\d{2})/.exec(fullLabel);
    if (!dates) throw new ExportError("学期选项没有可识别的起止日期，已停止，避免错误归属课程。");

    step = "选择课程层级";
    const levels = academicLevels(options.level);
    for (const level of levels) await selectPrompt(form.frame, "Academic Level", level, form.locator);
    step = "提交弹窗";
    await submitForm(form);

    step = "等待结果列表";
    const result = await locatorInWorkday(page, frame => frame.locator(ROOT), 120000, "课程搜索结果列表");
    await waitForCourseResults(result.locator);

    step = "校验结果页条件";
    const text = await result.frame.getByRole("main").last().innerText();
    if (!text.includes(label) || !levels.every(level => text.includes(level))) throw new ExportError("结果页的学期或课程层级与指定条件不一致。");
    return { ...result, bounds: { startDate: dates[1], endDate: dates[2] } };
  } catch (error) {
    throw safeExportError(error, step);
  }
}

async function assertNewFile(file) {
  try { await access(file); } catch (error) { if (error.code === "ENOENT") return; throw error; }
  throw new ExportError("输出文件已存在，请使用新的 --output 路径，避免覆盖已有导出。");
}

async function save(file, report) {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

export async function saveFinalReport(options, report) {
  await save(options.output, report);
  if (report.complete !== true) return;

  await removeIfPresent(`${options.output}.partial.json`);
  if (options.usesDefaultOutput === true && !options.subjects?.length) {
    const removed = await pruneOldExports({
      dir: dirname(options.output), campus: options.campus, term: options.term, keep: 2, keepFile: options.output,
    });
    if (removed.length) console.log(`已删除 ${removed.length} 个较早的导出文件。`);
  }
}

export async function collect(result, options, onCheckpoint = async () => {}) {
  const unique = new Map(); let expected = null; let reason = "max-batches"; let stalled = 0;
  for (let batch = 0; batch < options.maxBatches; batch++) {
    const snapshot = await result.locator.evaluate(readResults);
    if (snapshot.total === null) throw new ExportError("无法识别结果总数，不能确认完整性。");
    if (expected !== null && snapshot.total !== expected) throw new ExportError("采集过程中结果总数改变，请重新运行以获取一致的目录。");
    expected = snapshot.total;
    const before = unique.size;
    for (const row of snapshot.rows) {
      if (!row.heading || !row.summary) throw new ExportError("课程列表结构已变化，已停止解析。");
      unique.set(sectionKey(row), row);
    }
    if (unique.size !== before) console.log(`已采集 ${unique.size}/${expected} 个 Section`);
    if (batch % 5 === 0) await onCheckpoint([...unique.values()], expected, "in-progress");
    if (unique.size === expected) { reason = "complete"; break; }
    if (unique.size > expected) { reason = "count-mismatch"; break; }
    if (unique.size >= options.limit) { reason = "requested-limit"; break; }
    stalled = unique.size === before ? stalled + 1 : 0;
    if (stalled >= 3) { reason = "no-new-results"; break; }
    await result.locator.evaluate(advanceResults);
    // Poll for newly loaded or virtualized cards; do not fire requests in parallel.
    const signature = JSON.stringify(snapshot.rows.map(sectionKey));
    const deadline = Date.now() + 10000;
    await pause(1200);
    while (Date.now() < deadline) {
      const current = await result.locator.evaluate(readResults);
      if (JSON.stringify(current.rows.map(sectionKey)) !== signature) break;
      const next = result.frame.getByRole("button", { name: /^(Next Page|Load More|Show More Results)$/i });
      if (await next.count() === 1 && await next.isVisible() && await next.isEnabled()) { await next.click(); break; }
      await pause(500);
    }
  }
  const rows = [...unique.values()];
  await onCheckpoint(rows, expected, reason);
  return { rows, expectedTotal: expected, reason };
}

async function prepareOutput(options) {
  await mkdir(dirname(options.output), { recursive: true });
  await assertNewFile(options.output);
  await assertNewFile(`${options.output}.partial.json`);
}

export function safeExportError(error, step = "运行 Workday 导出") {
  if (error instanceof ExportError) return error;
  if (error instanceof SubjectExportError || error instanceof PeriodDiscoveryError) return new ExportError(error.message);
  const safeNames = ["Error", "TimeoutError", "TargetClosedError", "AbortError", "TypeError", "RangeError", "ReferenceError", "SyntaxError"];
  const name = safeNames.includes(error?.name) ? error.name : "未知错误";
  return new ExportError(`采集未完成（步骤：${step}，错误类型：${name}）。请检查网络、浏览器登录状态或页面结构。`);
}

async function exportTerm(page, entry, options) {
  const partialPath = `${options.output}.partial.json`;
  let lastReport;
  let step = "打开结果页";
  try {
    const result = await openResults(page, entry, options);
    step = "采集课程列表";
    const checkpoint = async (rows, total, reason, partitions) => {
      lastReport = makeReport(rows, options, total, reason, result.bounds);
      if (partitions) lastReport.partitions = [...partitions];
      if (reason !== "complete") { lastReport.complete = false; lastReport.captureComplete = false; }
      await save(partialPath, lastReport);
    };
    const fetchSubject = async (subject, saveGroup, limit) => {
      console.log(`采集学科：${subject.label}`);
      await selectSubject(result, subject);
      return collect(result, { ...options, limit }, saveGroup);
    };
    let subjects;
    let expectedTotal = null;
    // Large unfiltered queries may stop loading at 2000 cards. Split before
    // reaching that boundary, while preserving the original global count.
    if (options.subjects?.length) {
      console.log(`按指定学科采集：${options.subjects.join("、")}`);
      subjects = await findRequestedSubjects(result.frame, options.campus, options.subjects);
    } else {
      const initial = await result.locator.evaluate(readResults);
      if (initial.total > 1500 && options.limit === Infinity) {
        console.log(`查询共 ${initial.total} 个 Section，将按 Course Subject 分组采集。`);
        await checkpoint(initial.rows, initial.total, "discovering-subjects", []);
        subjects = await discoverSubjects(result.frame, options.campus);
        expectedTotal = initial.total;
        console.log(`已识别 ${subjects.length} 个学科选项。`);
      }
    }
    const captured = subjects
      ? await collectSubjects(subjects, expectedTotal, options, fetchSubject, checkpoint)
      : await collect(result, options, checkpoint);
    const report = makeReport(captured.rows, options, captured.expectedTotal, captured.reason, result.bounds);
    if (captured.partitions) report.partitions = captured.partitions;
    if (captured.reason !== "complete") { report.complete = false; report.captureComplete = false; }
    step = "保存导出文件";
    await saveFinalReport(options, report);
    console.log(`导出完成：${options.output}\n班次 ${report.capturedSectionCount}/${report.expectedSectionCount}，课程 ${report.catalog.courses.length}。\n完整性：${report.complete ? "完整（限本次查询范围）" : "不完整，请检查 stopReason 和 issues"}`);
    return { report };
  } catch (error) {
    let checkpointPath;
    if (lastReport) {
      try {
        await save(partialPath, { ...lastReport, complete: false, captureComplete: false, stopReason: "interrupted-or-error" });
        checkpointPath = partialPath;
        console.error(`已保留不完整采集：${checkpointPath}`);
      } catch {
        console.error(`无法更新检查点：${partialPath}`);
      }
    }
    return { error: safeExportError(error, step), report: lastReport, checkpointPath };
  }
}

async function exportCurrentAndFutureTerms(page, entry, options) {
  const form = await openForm(page, entry);
  const discovered = await discoverCurrentAndFutureTerms(form, options.campus);
  const targets = discovered.map(target => ({
    ...target,
    subjects: options.subjects?.filter(code => code.endsWith(`_${target.campus.at(-1)}`)),
  })).filter(target => target.subjects === undefined || target.subjects.length);
  const missing = options.subjects?.filter(code => !targets.some(target => target.subjects.includes(code)));
  if (missing?.length) throw new ExportError(`未找到包含以下学科所属校区的学期：${missing.join("、")}`);
  console.log(`已发现 ${targets.length} 个校区与学期组合（Current + Future）：${targets.map(({ campus, term }) => `${term} (${campus})`).join("、")}`);

  const summary = [];
  for (const { campus, term, subjects } of targets) {
    if (page.isClosed()) break;
    const termOptions = { ...options, campus, term, subjects, usesDefaultOutput: true, output: defaultOutputPath(campus, term, undefined, subjects) };
    const label = `${term} (${campus})`;
    console.log(`开始导出：${label}`);
    let outcome;
    try {
      const termEntry = await findCourseSectionsEntry(page);
      await prepareOutput(termOptions);
      outcome = await exportTerm(page, termEntry, termOptions);
    } catch (error) {
      outcome = { error: safeExportError(error) };
    }
    const { error, report, checkpointPath } = outcome;
    const status = error ? "失败" : report.complete ? "完整" : "不完整";
    if (error) console.error(`${label}：${error.message}`);
    else if (!report.complete) console.error(`${label}：${report.stopReason}，${report.issues.length} 项解析提示。`);
    const file = error ? checkpointPath ?? `计划路径 ${termOptions.output}` : termOptions.output;
    summary.push({ label, status, captured: report?.capturedSectionCount ?? 0, expected: report?.expectedSectionCount ?? "未知", file });
  }

  const skipped = targets.length - summary.length;
  if (skipped) console.error(`浏览器窗口已关闭，剩余 ${skipped} 个导出已跳过。`);
  console.log("学期导出汇总");
  for (const { label, status, captured, expected, file } of summary) {
    console.log(`- ${label} | ${status} | ${captured}/${expected} | ${file}`);
  }
  if (skipped || summary.some(item => item.status === "失败")) process.exitCode = 1;
  else if (summary.some(item => item.status === "不完整")) process.exitCode = 2;
}

export async function main(args = process.argv.slice(2)) {
  let options;
  try { options = optionsFromArgs(args); } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError("参数无效。使用 --help 查看选项；用户名和密码不能作为命令行参数传入。");
  }
  if (options.help) {
    console.log(`用法：npm run export:workday -- --campus UBC-V\n\n--campus UBC-V|UBC-O|all（必填，all 仅用于 --term auto）\n--term auto|"<学期名称>"（默认 auto，导出当前及未来学期）\n--level all|Undergraduate|Graduate|"Academic Level Not Applicable"（默认 all，只选择 ${DEFAULT_LEVELS.join(" 和 ")}）\n--subjects CPSC_V,MATH_V,STAT_V（可选，只导出指定学科；后缀须匹配校区，all 按校区分配）\n--login manual|cwl（默认 manual；cwl 优先读取本地配置，缺省字段在终端输入，仍需手动 MFA）\n--browser msedge|chrome|chromium（Windows 默认 msedge）\n--output <JSON 路径>（仅显式指定单个 --term 时可用，默认写入 data/workday-exports/）\n--limit <数量>（按加载批次停止，只用于测试；不足总数会标记不完整）\n--max-batches <数量>（默认 1000）`);
    return;
  }
  if (!options.autoTerms) await prepareOutput(options);
  let browser;
  try {
    try {
      browser = await chromium.launch({ headless: false, ...(options.browser === "chromium" ? {} : { channel: options.browser }) });
    } catch { throw new ExportError("无法启动浏览器。可选择 --browser msedge/chrome，或先执行 npx playwright install chromium。"); }
    const context = await browser.newContext({ locale: "en-US", viewport: { width: 1440, height: 1000 }, acceptDownloads: false });
    const page = await context.newPage();
    await login(page, options);
    const entry = await findCourseSectionsEntry(page);
    if (options.autoTerms) await exportCurrentAndFutureTerms(page, entry, options);
    else {
      const { error, report } = await exportTerm(page, entry, options);
      if (error) throw error;
      if (!report.complete) process.exitCode = 2;
    }
  } catch (error) {
    throw safeExportError(error);
  } finally { await browser?.close().catch(() => {}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error instanceof ExportError ? error.message : "导出失败。"); process.exitCode = 1; });
}
