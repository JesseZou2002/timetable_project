import { errors } from "playwright";
import { calendarSubjectUrl, normalizeCourseCode, plainText } from "../../src/services/calendar-parser.ts";
import { readResults } from "./dom.mjs";
import { sectionKey } from "./parse.mjs";

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const MENU = { name: "Search Results, Options Expanded", exact: true };
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class SubjectExportError extends Error {}

async function closeSubjectMenu(input) {
  await input.dispatchEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
}

async function searchSubjects(input, label) {
  await closeSubjectMenu(input);
  await input.fill(label);
  // This Workday prompt still uses the legacy keyCode/which fields.
  await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
  await input.dispatchEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
}

/** Read virtualized choices, rather than assuming every option is in the DOM. */
export function readSubjectOptions(element) {
  return [...element.querySelectorAll('[role="menuitemradio"]')].map(node => ({
    label: node.getAttribute("aria-label"),
    id: node.id,
    position: Number(node.getAttribute("aria-posinset")),
    total: Number(node.getAttribute("aria-setsize")),
    bottom: node.offsetTop + node.offsetHeight,
  }));
}

export async function discoverSubjects(frame, campus) {
  const input = frame.getByRole("group", { name: "Course Subject", exact: true }).last().getByRole("textbox");
  await searchSubjects(input, campus === "UBC-V" ? "Vancouver" : "Okanagan");
  const menu = frame.getByRole("menu", MENU);
  await menu.getByRole("menuitemradio").first().waitFor({ state: "attached", timeout: 30000 });
  const found = new Map(); let total = null; let stalled = 0;
  await menu.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  for (let batch = 0; batch < 1500; batch++) {
    const choices = await menu.evaluate(readSubjectOptions);
    const before = found.size;
    for (const choice of choices) {
      if (!choice.id || !choice.label || !choice.position || !choice.total || (total !== null && total !== choice.total)) {
        throw new SubjectExportError("Course Subject 选项结构或总数发生变化。");
      }
      total = choice.total; found.set(choice.position, choice);
    }
    if (total !== null && found.size === total) {
      const subjects = [...found.values()].sort((a, b) => a.position - b.position).map(({ label, id }) => ({ label, id }));
      if (new Set(subjects.map(item => item.id)).size !== total) throw new SubjectExportError("Course Subject 标识重复，无法安全分组。");
      await closeSubjectMenu(input);
      return subjects;
    }
    stalled = found.size === before ? stalled + 1 : 0;
    if (stalled >= 10) break;
    const next = Math.max(0, ...choices.map(item => item.bottom)) - 1;
    // Dispatch explicitly: background tabs may defer native scroll events.
    await menu.evaluate((el, top) => { el.scrollTop = top; el.dispatchEvent(new Event("scroll")); }, next);
    await pause(150);
  }
  throw new SubjectExportError(`Course Subject 枚举不完整：${found.size}/${total ?? "未知"}，已停止。`);
}

export async function resolveSubjectDisplayName(code, fetchFn = fetch) {
  const subject = normalizeCourseCode(code);
  const response = await fetchFn(calendarSubjectUrl(subject), { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new SubjectExportError(`无法读取 UBC Academic Calendar 学科：${subject}（HTTP ${response.status}）`);
  }

  const heading = new RegExp(`^${subject}\\s*:\\s*(.+)$`, "i");
  const html = await response.text();
  for (const [, contents] of html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/gi)) {
    const match = heading.exec(plainText(contents));
    if (match) return match[1];
  }
  throw new SubjectExportError(`未在 UBC Academic Calendar 中找到学科名称：${subject}`);
}

function subjectLabelPatterns(code, displayName, city) {
  const codePattern = `\\b${escape(code)}\\b`;
  if (!displayName) return [codePattern];
  const name = escape(displayName);
  const campus = `\\(${city}\\)`;
  return [`^${name}\\s+${campus}$`, `^${name}$`, `^${name}(?![\\p{L}\\p{N}_]).*${campus}`, codePattern];
}

export async function findRequestedSubjects(frame, campus, requestedCodes, { fetchFn = fetch } = {}) {
  const input = frame.getByRole("group", { name: "Course Subject", exact: true }).last().getByRole("textbox");
  const menu = frame.getByRole("menu", MENU);
  const empty = menu.getByText(/^(?:0 item\(s\)|no (?:items|options|results)(?: to display| available| found)?\.?)$/i);
  const city = campus === "UBC-V" ? "Vancouver" : "Okanagan";
  const found = [];
  for (const code of requestedCodes) {
    const displayName = await resolveSubjectDisplayName(code, fetchFn).catch(() => null);
    const description = displayName ? `${code}（${displayName}）` : code;
    const patterns = subjectLabelPatterns(code, displayName, city);
    const options = menu.getByRole("menuitemradio", { name: new RegExp(patterns.join("|"), "iu") }).filter({ visible: true });
    try {
      // Search the bare name so the prompt can show options with either label format.
      await searchSubjects(input, displayName ?? code);
      await options.or(empty).first().waitFor({ state: "visible", timeout: 30000 });
      const choices = await options.evaluateAll(nodes => nodes.map(node => ({
        label: node.getAttribute("aria-label"), id: node.id,
      })).filter(({ label }) => label));
      // Resolve higher priority labels first, regardless of Workday's result order.
      const matches = patterns.map(pattern => {
        const labelPattern = new RegExp(pattern, "iu");
        return choices.filter(({ label }) => labelPattern.test(label.trim()));
      }).find(group => group.length);
      if (!matches) throw new SubjectExportError(`未在 Course Subject 中找到学科：${description}`);
      if (matches.length !== 1) throw new SubjectExportError(`Course Subject 中有多个选项匹配学科：${description}`);
      if (!matches[0].id) throw new SubjectExportError(`无法读取 Course Subject 学科选项：${description}`);
      found.push(matches[0]);
    } catch (error) {
      if (error instanceof errors.TimeoutError) throw new SubjectExportError(`未在 Course Subject 中找到学科：${description}`);
      throw error;
    } finally {
      await closeSubjectMenu(input);
    }
  }
  return found;
}

async function changeFilter(result, action) {
  const previous = await result.locator.elementHandle();
  try {
    await previous.evaluate(el => {
      const state = { changed: false, lastChange: 0 };
      state.observer = new MutationObserver(() => { state.changed = true; state.lastChange = Date.now(); });
      state.observer.observe(el, { childList: true, subtree: true, characterData: true });
      el.__courseExportChange = state;
    });
    await action();
    // Workday can retain the root element while replacing its cards. Observe
    // result content itself, not only the URL (which changes before cards load).
    const updateDeadline = Date.now() + 60000;
    let updated = false;
    while (Date.now() < updateDeadline) {
      updated = await previous.evaluate(el => !el.isConnected ||
        (el.__courseExportChange.changed && Date.now() - el.__courseExportChange.lastChange >= 1500));
      if (updated) break;
      await pause(200);
    }
    if (!updated) throw new SubjectExportError("等待学科筛选结果更新超时。");
    await result.locator.waitFor({ state: "visible", timeout: 60000 });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const snapshot = await result.locator.evaluate(readResults);
      if (snapshot.total === 0 || (snapshot.total !== null && snapshot.rows.length)) return;
      await pause(300);
    }
    throw new SubjectExportError("学科筛选结果加载超时。");
  } finally {
    await previous?.evaluate(el => { el.__courseExportChange?.observer.disconnect(); delete el.__courseExportChange; }).catch(() => {});
    await previous?.dispose();
  }
}

export async function selectSubject(result, subject) {
  const clear = result.frame.getByRole("button", { name: "Clear All", exact: true });
  if (await clear.isEnabled()) await changeFilter(result, () => clear.dispatchEvent("click"));
  const input = result.frame.getByRole("group", { name: "Course Subject", exact: true }).last().getByRole("textbox");
  await changeFilter(result, async () => {
    await searchSubjects(input, subject.label);
    const menu = result.frame.getByRole("menu", MENU);
    // Several historical subjects have the same label. Select their actual ID.
    const option = menu.locator(`[id=${JSON.stringify(subject.id)}]`);
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (await menu.count()) {
        if (await option.count()) {
          await option.locator('[data-automation-id="promptLeafNode"]').dispatchEvent("click");
          return;
        }
        const choices = await menu.evaluate(readSubjectOptions);
        const next = Math.max(0, ...choices.map(item => item.bottom)) - 1;
        await menu.evaluate((el, top) => { el.scrollTop = top; el.dispatchEvent(new Event("scroll")); }, next);
      } else {
        // A unique search match is selected automatically by Workday on Enter.
        if (await result.locator.evaluate(el => el.__courseExportChange?.changed === true)) return;
      }
      await pause(150);
    }
    throw new SubjectExportError(`无法选择 Course Subject：${subject.label}`);
  });
}

/** Merge by Workday reference; totals of individual groups must also agree. */
export async function collectSubjects(subjects, expectedTotal, options, fetchSubject, checkpoint = async () => {}) {
  const unique = new Map(); const partitions = [];
  const isSubset = expectedTotal === null;
  let reason = "subject-count-mismatch";
  for (const subject of subjects) {
    const captured = await fetchSubject(subject, async rows => {
      for (const row of rows) unique.set(sectionKey(row), row);
      await checkpoint([...unique.values()], expectedTotal, "in-progress", partitions);
    }, Math.max(1, options.limit - unique.size));
    for (const row of captured.rows) unique.set(sectionKey(row), row);
    partitions.push({ subject: subject.label ?? subject, subjectReference: subject.id ?? null, expectedSectionCount: captured.expectedTotal, capturedSectionCount: captured.rows.length, stopReason: captured.reason });
    if (!isSubset && unique.size > expectedTotal) { reason = "count-mismatch"; break; }
    if (captured.reason !== "complete" || captured.rows.length !== captured.expectedTotal) {
      reason = !isSubset && captured.reason === "requested-limit" ? "requested-limit" : "subject-incomplete";
      break;
    }
    if (isSubset ? partitions.length === subjects.length : unique.size === expectedTotal) {
      reason = "complete";
      break;
    }
    if (unique.size >= options.limit) { reason = "requested-limit"; break; }
    await checkpoint([...unique.values()], expectedTotal, "in-progress", partitions);
  }
  const rows = [...unique.values()];
  if (isSubset && reason === "complete") expectedTotal = rows.length;
  await checkpoint(rows, expectedTotal, reason, partitions);
  return { rows, expectedTotal, reason, partitions };
}
