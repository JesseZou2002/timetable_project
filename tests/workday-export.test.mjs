import test from "node:test";
import assert from "node:assert/strict";
import { makeReport, normalizeRows, parseMeeting, parseTime, resultCount } from "../scripts/workday/parse.mjs";
import { collect, optionsFromArgs } from "../scripts/workday/export.mjs";
import { advanceResults } from "../scripts/workday/dom.mjs";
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
