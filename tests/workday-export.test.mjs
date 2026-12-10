import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { errors } from "playwright";
import { makeReport, normalizeRows, parseMeeting, parseTime, resultCount } from "../scripts/workday/parse.mjs";
import { academicLevels, collect, defaultOutputPath, ExportError, locatorInWorkday, optionsFromArgs, safeExportError, saveFinalReport, selectPrompt, submitForm, waitForCourseResults } from "../scripts/workday/export.mjs";
import { advanceResults, readResults } from "../scripts/workday/dom.mjs";
import { selectLatestExports } from "../scripts/workday/import.mjs";
import { catalogSchema } from "../dist/services/validation.js";

const options = { term: "2026-27 Winter Term 1", campus: "UBC-V", level: "Undergraduate", startDate: "2026-09-08", endDate: "2026-12-07", timestamp: "2026-11-07T00:00:00Z" };
const row = {
  heading: "ACAM_V 300-001 - Dis/Orienting Asian Canada", reference: "test-reference-1",
  summary: "Lecture | Closed | Multi-access Learning | 3 Credits | Enrolled/Capacity: 50/50",
  meetingTexts: ["UBCV | Example Building | Floor: 1 | Room: 158 | Tue Thu | 9:30 a.m. - 11:00 a.m. | 2026-09-08 - 2026-12-03"],
  detailsText: "Synthetic course card for tests",
};

test("Workday clock parsing handles midnight, noon and invalid times", () => {
  assert.equal(parseTime("12:00 a.m."), "00:00");
  assert.equal(parseTime("12:30 p.m."), "12:30");
  assert.equal(parseTime("9:30 a.m."), "09:30");
  assert.equal(parseTime("5 p.m."), "17:00");
  assert.throws(() => parseTime("25:00 p.m."));
  assert.equal(resultCount("Search Results\n5,539 Results\nExpand All"), 5539);
  assert.equal(resultCount("No count here"), null);
});

test("export normalizes visible course fields to the existing catalog schema", () => {
  const { catalog, issues } = normalizeRows([row], options);
  assert.equal(catalogSchema.safeParse(catalog).success, true);
  assert.equal(catalog.courses[0].code, "ACAM_V 300");
  assert.equal(catalog.sections[0].code, "001");
  assert.equal(catalog.sections[0].deliveryMode, "HYBRID");
  assert.deepEqual(catalog.sections[0].meetings.map(m => m.dayOfWeek), [2, 4]);
  assert.equal(catalog.sections[0].meetings[0].startTime, "09:30");
  assert.equal(catalog.sections[0].workdayUrl, null);
  assert.deepEqual(catalog.sections[0].instructors, []);
  assert.equal(issues.length, 0);
});

test("missing and unsupported meeting times are explicit, never invented as asynchronous", () => {
  const absent = normalizeRows([{ ...row, meetingTexts: [] }], options);
  assert.equal(absent.catalog.sections[0].timeStatus, "TBA");
  const invalid = normalizeRows([{ ...row, meetingTexts: [row.meetingTexts[0].replace("Tue Thu", "Alternate Tue")] }], options);
  assert.equal(invalid.catalog.sections[0].timeStatus, "TBA");
  assert.ok(invalid.issues.some(i => i.code === "MEETING_REVIEW_REQUIRED"));
  assert.throws(() => parseMeeting(row.meetingTexts[0].replace("2026-09-08", "2026-02-30"), "s", 0, options));
  assert.throws(() => parseMeeting(row.meetingTexts[0].replace("2026-12-03", "2027-01-01"), "s", 0, options));
});

test("section codes, multiple sections, campus mismatches and variable course credits are preserved", () => {
  const alternative = { ...row, reference: "test-reference-2", heading: "ACAM_V 300-D_001 - Other Topic", summary: "Discussion | Open | Online Learning | 6 Credits", meetingTexts: [] };
  const { catalog, issues } = normalizeRows([row, alternative], options);
  assert.equal(catalog.courses.length, 1);
  assert.equal(catalog.courses[0].credits, null);
  assert.equal(catalog.sections.length, 2);
  assert.equal(catalog.sections[1].code, "D_001");
  assert.ok(issues.some(i => i.code === "COURSE_VARIATION"));
  const wrongCampus = makeReport([row], { ...options, campus: "UBC-O" }, 1, "complete", options);
  assert.equal(wrongCampus.complete, false);
  assert.equal(wrongCampus.issues[0].code, "UNPARSED_SECTION");
});

test("report never calls a partial capture or failed normalization complete", () => {
  assert.equal(makeReport([row], options, 5539, "requested-limit", options).complete, false);
  assert.equal(makeReport([row], options, 1, "complete", options).complete, true);
  assert.equal(makeReport([row], options, 1, "subject-incomplete", options).complete, false);
  const bad = makeReport([{ ...row, heading: "Unexpected format" }], options, 1, "complete", options);
  assert.equal(bad.captureComplete, true);
  assert.equal(bad.complete, false);
  assert.equal(bad.rawSections.length, 1);
});

test("CLI validates requested scope and never accepts password arguments", () => {
  const parsed = optionsFromArgs(["--term", options.term, "--campus", "UBC-V", "--login", "cwl"]);
  assert.equal(parsed.term, options.term);
  assert.equal(parsed.login, "cwl");
  assert.throws(() => optionsFromArgs(["--term", options.term, "--campus", "all"]));
  assert.throws(() => optionsFromArgs(["--term", options.term, "--campus", "UBC-V", "--limit", "0"]));
  assert.throws(() => optionsFromArgs(["--password", "not-a-real-secret"]));
  assert.equal(optionsFromArgs(["--help"]).help, true);
});

test("CLI defaults to automatic term discovery and reserves --output for explicit terms", () => {
  const campusArgs = ["--campus", "UBC-V"];
  for (const termArgs of [[], ["--term", "auto"], ["--term", "  AUTO  "]]) {
    const parsed = optionsFromArgs([...campusArgs, ...termArgs]);
    assert.equal(parsed.autoTerms, true);
    assert.equal(parsed.term, undefined);
    assert.equal(parsed.output, undefined);
    assert.throws(() => optionsFromArgs([...campusArgs, ...termArgs, "--output", "one.json"]),
      { constructor: ExportError, message: /--output/ });
  }
  assert.throws(() => optionsFromArgs([]), ExportError);
  assert.throws(() => optionsFromArgs([...campusArgs, "--term", "  "]), ExportError);
  assert.throws(() => optionsFromArgs([...campusArgs, "--term", `${options.term} (UBC-V)`]), ExportError);
});

test("CLI normalizes and deduplicates requested subjects and checks campus suffixes", () => {
  const args = ["--campus", "UBC-V"];
  assert.equal(optionsFromArgs(args).subjects, undefined);
  assert.deepEqual(optionsFromArgs([...args, "--subjects", " cpsc_v , MATH_V,CPSC_V , a2_v "]).subjects,
    ["CPSC_V", "MATH_V", "A2_V"]);
  assert.deepEqual(optionsFromArgs(["--campus", "UBC-O", "--subjects", "COSC_O"]).subjects, ["COSC_O"]);
  assert.deepEqual(optionsFromArgs(["--campus", "all", "--subjects", "CPSC_V,COSC_O"]).subjects, ["CPSC_V", "COSC_O"]);
  for (const invalid of ["", " ", "CPSC_V,", "CPSC_V,,MATH_V", "CPSC", "CPSC_X", "A_V", "9ABC_V"]) {
    assert.throws(() => optionsFromArgs([...args, "--subjects", invalid]), { constructor: ExportError, message: /--subjects/ });
  }
  for (const [campus, code] of [["UBC-V", "COSC_O"], ["UBC-O", "CPSC_V"]]) {
    assert.throws(() => optionsFromArgs(["--campus", campus, "--subjects", code]),
      { constructor: ExportError, message: /与 --campus/ });
  }
});

test("complete subset exports preserve full-term backups and remove their own checkpoint", async t => {
  const parsed = optionsFromArgs(["--campus", options.campus, "--term", options.term, "--subjects", "ACAM_V"]);
  assert.match(basename(parsed.output), /^UBC-V-2026-27-Winter-Term-1-\d+-subjects\.json$/);
  const dir = await mkdtemp(join(tmpdir(), "workday-subject-export-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fullTermNames = [1, 2, 3].map(now => basename(defaultOutputPath(options.campus, options.term, now)));
  const fullTermCheckpoint = `${fullTermNames[0]}.partial.json`;
  const subsetName = basename(parsed.output);
  const output = join(dir, subsetName);
  const oldFiles = [...fullTermNames, fullTermCheckpoint];
  await Promise.all([...oldFiles, `${subsetName}.partial.json`].map(name => writeFile(join(dir, name), "{}")));

  const report = makeReport([row], parsed, 1, "complete", options);
  assert.equal(report.complete, true);
  assert.deepEqual(report.selection.subjects, ["ACAM_V"]);
  assert.equal(Object.hasOwn(makeReport([row], options, 1, "complete", options).selection, "subjects"), false);

  await saveFinalReport({ ...parsed, output }, report);
  assert.deepEqual((await readdir(dir)).sort(), [...oldFiles, subsetName].sort());
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), report);
  assert.deepEqual(await selectLatestExports(dir), [join(dir, fullTermNames.at(-1))]);
});

test("the all-campus scope is available only in automatic term mode", () => {
  const args = ["--campus", "all"];
  for (const termArgs of [[], ["--term", "auto"]]) {
    const parsed = optionsFromArgs([...args, ...termArgs]);
    assert.equal(parsed.campus, "all");
    assert.equal(parsed.autoTerms, true);
    assert.equal(parsed.output, undefined);
  }
  assert.throws(() => optionsFromArgs([...args, "--term", options.term]),
    { constructor: ExportError, message: /--campus 必须是 UBC-V 或 UBC-O/ });
});

test("explicit terms preserve default filenames and custom output paths", () => {
  const args = ["--campus", "UBC-V", "--term", ` ${options.term} `];
  const parsed = optionsFromArgs(args);
  assert.equal(parsed.autoTerms, false);
  assert.equal(parsed.term, options.term);
  assert.equal(parsed.usesDefaultOutput, true);
  assert.match(basename(parsed.output), /^UBC-V-2026-27-Winter-Term-1-\d+\.json$/);
  assert.equal(defaultOutputPath("UBC-V", options.term, 123), resolve("data/workday-exports/UBC-V-2026-27-Winter-Term-1-123.json"));

  const custom = optionsFromArgs([...args, "--output", "custom.json"]);
  assert.equal(custom.usesDefaultOutput, false);
  assert.equal(custom.output, resolve("custom.json"));
});

test("the default and explicit all level select Undergraduate and Graduate", () => {
  const args = ["--campus", "UBC-V"];
  for (const levelArgs of [[], ["--level", "all"]]) {
    const { level } = optionsFromArgs([...args, ...levelArgs]);
    assert.deepEqual(academicLevels(level), ["Undergraduate", "Graduate"]);
  }
  const { level } = optionsFromArgs([...args, "--level", "Academic Level Not Applicable"]);
  assert.deepEqual(academicLevels(level), ["Academic Level Not Applicable"]);
});

function mockSelection(selectedCount, { label = "Undergraduate", displayedName = label, choiceRoles = ["menuitemcheckbox"] } = {}) {
  const events = [];
  let clicks = 0;
  let popupOpen = false;
  const textbox = {
    fill: async value => events.push(value),
    press: async key => { popupOpen = key === "Enter"; events.push(key); },
  };
  const pill = {
    count: async () => {
      const count = selectedCount(clicks);
      events.push(count);
      return count;
    },
    innerText: async () => displayedName,
  };
  const roleLocator = roles => ({
    roles,
    or(other) { return roleLocator([...roles, ...other.roles]); },
    and(selector) {
      if (selector.startsWith(":not(")) {
        assert.match(selector, /role="menu".*role="listbox".*selectedItem/);
        assert.deepEqual(roles, ["option"]);
        return pill;
      }
      assert.match(selector, /role="menu".*role="listbox".*:not\(/);
      const matches = roles.filter(role => choiceRoles.includes(role));
      return {
        count: async () => popupOpen ? matches.length : 0,
        isVisible: async () => popupOpen && matches.length > 0,
        getAttribute: async () => "false",
        click: async () => {
          assert.equal(popupOpen, true);
          assert.equal(matches.length, 1);
          clicks++;
          events.push(choiceRoles.length > 1 ? `click ${matches[0]}` : "click");
        },
      };
    },
    // A frame-wide option locator sees the dropdown option while it is open.
    async count() {
      const count = await pill.count();
      return count + (popupOpen ? roles.filter(role => choiceRoles.includes(role)).length : 0);
    },
  });
  const frame = {
    locator: selector => selector,
    getByRole(role, { name }) {
      if (role === "textbox") return textbox;
      assert.match(displayedName, name);
      return roleLocator([role]);
    },
  };
  return { frame, events };
}

test("prompt selection waits for the pill to render after one checkbox click", async () => {
  let pollsAfterClick = 0;
  const label = "2026-27 Winter Term 2 (UBC-V)";
  const displayedName = `${label} 2027-01-11 - 2027-04-14`;
  const { frame, events } = mockSelection(clicks => clicks && ++pollsAfterClick >= 3 ? 1 : 0, { label, displayedName });
  assert.equal(await selectPrompt(frame, "Start Date within", label), displayedName);
  assert.deepEqual(events, [label, "Enter", 0, "click", 0, 0, 1, "Escape", 1]);
});

test("prompt selection clicks a popup option and waits for a separate pill", async () => {
  let pollsAfterClick = 0;
  const { frame, events } = mockSelection(clicks => clicks && ++pollsAfterClick >= 2 ? 1 : 0,
    { choiceRoles: ["option"] });
  assert.equal(await selectPrompt(frame, "Academic Level", "Undergraduate"), "Undergraduate");
  assert.deepEqual(events, ["Undergraduate", "Enter", 0, "click", 0, 1, "Escape", 1]);
});

test("prompt selection prefers the checkbox nested in a matching popup option", async () => {
  const { frame, events } = mockSelection(clicks => clicks, { choiceRoles: ["option", "checkbox"] });
  assert.equal(await selectPrompt(frame, "Academic Level", "Undergraduate"), "Undergraduate");
  assert.deepEqual(events, ["Undergraduate", "Enter", 0, "click checkbox", 1, "Escape", 1]);
});

test("prompt selection reports a missing or ambiguous pill count", async t => {
  const ambiguous = mockSelection(() => 2);
  await assert.rejects(selectPrompt(ambiguous.frame, "Academic Level", "Undergraduate"),
    { constructor: ExportError, message: /当前匹配 2 项/ });
  assert.deepEqual(ambiguous.events, ["Undergraduate", "Enter", 2, "Escape", 2]);

  let now = 0;
  t.mock.method(Date, "now", () => { now += 15000; return now; });
  const missing = mockSelection(() => 0);
  await assert.rejects(selectPrompt(missing.frame, "Academic Level", "Undergraduate"),
    { constructor: ExportError, message: /当前匹配 0 项/ });
  assert.deepEqual(missing.events, ["Undergraduate", "Enter", 0, "click", "Escape", 0]);
});

test("Workday locator timeouts identify the stage", async () => {
  const page = { isClosed: () => false, frames: () => [] };
  await assert.rejects(locatorInWorkday(page, () => {}, 0, "Find Course Sections 弹窗"),
    { constructor: ExportError, message: "等待【Find Course Sections 弹窗】超时。请确认登录、MFA 和网络连接正常。" });
});

test("unexpected export errors report a known step and error type without raw details", () => {
  const rawMessage = "Browser log https://example.invalid/?reloadToken=sensitive with user private-credential";
  const timeout = safeExportError(new errors.TimeoutError(rawMessage), "选择课程层级");
  assert.ok(timeout instanceof ExportError);
  assert.match(timeout.message, /步骤：选择课程层级，错误类型：TimeoutError/);
  assert.doesNotMatch(timeout.message, /example\.invalid|reloadToken|private-credential/);

  const custom = safeExportError(Object.assign(new Error(rawMessage), { name: "PrivateCredentialError" }), "保存导出文件");
  assert.match(custom.message, /步骤：保存导出文件，错误类型：未知错误/);
  assert.doesNotMatch(custom.message, /PrivateCredentialError|private-credential/);
});

test("zero-result pages finish as soon as the result count renders", async () => {
  let reads = 0;
  const locator = {
    getByRole(role) {
      assert.equal(role, "link");
      return { first: () => ({ isVisible: async () => false }) };
    },
    async evaluate(callback) {
      assert.equal(callback, readResults);
      return { total: ++reads === 2 ? 0 : null, rows: [] };
    },
  };
  await waitForCourseResults(locator);
  assert.equal(reads, 2);
});

function mockSubmission({ closesAfter = Infinity, hasError = false, failsOnClick } = {}) {
  let clicks = 0;
  let waits = 0;
  const locator = {
    getByRole(role, options) {
      assert.equal(role, "button");
      assert.deepEqual(options, { name: "OK", exact: true });
      return {
        async click(options) {
          assert.deepEqual(options, { timeout: 5000 });
          if (++clicks === failsOnClick) throw new errors.TimeoutError("OK is no longer available");
        },
      };
    },
    getByText(text) {
      assert.match("Errors:", text);
      return {
        filter(options) { assert.deepEqual(options, { visible: true }); return this; },
        first() { return this; },
        async isVisible() { return hasError && clicks > 0; },
        async waitFor(options) {
          assert.deepEqual(options, { state: "visible", timeout: 8000 });
          if (!await this.isVisible()) throw new errors.TimeoutError("No validation error");
        },
      };
    },
    async isVisible() { return clicks < closesAfter; },
    async waitFor(options) {
      assert.deepEqual(options, { state: "hidden", timeout: 8000 });
      waits++;
      if (hasError) return new Promise(() => {});
      if (await this.isVisible()) throw new errors.TimeoutError("Dialog is still visible");
    },
  };
  return { form: { locator }, clicks: () => clicks, waits: () => waits };
}

test("form submission retries OK if the first click only moves focus", async () => {
  const mock = mockSubmission({ closesAfter: 2 });
  await submitForm(mock.form);
  assert.equal(mock.clicks(), 2);
  assert.equal(mock.waits(), 2);
});

test("form submission succeeds if navigation closes the dialog during the OK retry", async () => {
  const mock = mockSubmission({ closesAfter: 2, failsOnClick: 2 });
  await submitForm(mock.form);
  assert.equal(mock.clicks(), 2);
  assert.equal(mock.waits(), 1);

  const stillOpen = mockSubmission({ failsOnClick: 2 });
  await assert.rejects(submitForm(stillOpen.form), errors.TimeoutError);
});

test("form submission stops on a visible validation error", async () => {
  const mock = mockSubmission({ hasError: true });
  await assert.rejects(submitForm(mock.form), { constructor: ExportError, message: /Errors:/ });
  assert.equal(mock.clicks(), 1);
  assert.equal(mock.waits(), 1);
});

test("form submission stops after three clicks if the dialog stays open", async () => {
  const mock = mockSubmission();
  await assert.rejects(submitForm(mock.form), { constructor: ExportError, message: /OK 3 次/ });
  assert.equal(mock.clicks(), 3);
});

test("collector detects exact completion and writes an incomplete checkpoint when limited", async () => {
  const checkpoints = [];
  const result = { locator: { evaluate: async () => ({ total: 1, rows: [row] }) } };
  const captured = await collect(result, { maxBatches: 2, limit: Infinity }, async (rows, total, reason) => checkpoints.push({ rows, total, reason }));
  assert.equal(captured.reason, "complete");
  assert.equal(captured.rows.length, 1);
  assert.equal(checkpoints.at(-1).reason, "complete");
  const limited = await collect({ locator: { evaluate: async () => ({ total: 5539, rows: [row] }) } }, { maxBatches: 2, limit: 1 });
  assert.equal(limited.reason, "requested-limit");
  assert.equal(limited.expectedTotal, 5539);
});

test("collector continues past the first batch and deduplicates overlapping batches", async () => {
  let advanced = false;
  const second = { ...row, reference: "test-reference-2", heading: "ACAM_V 310-001 - Asian Canadian Cultural Studies" };
  const result = { locator: { evaluate: async callback => {
    if (callback === advanceResults) { advanced = true; return; }
    return { total: 2, rows: advanced ? [row, second] : [row] };
  } } };
  const captured = await collect(result, { maxBatches: 3, limit: Infinity });
  assert.equal(captured.reason, "complete");
  assert.equal(captured.rows.length, 2);
});
