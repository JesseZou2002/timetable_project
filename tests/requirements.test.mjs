import assert from "node:assert/strict";
import test from "node:test";
import { sampleCatalog } from "../dist/data/sample-catalog.js";
import {
  createMemoryRequirementsStore, createPostgresRequirementsStore, importWorkdayExport, upsertCourseRequirements,
} from "../dist/db/index.js";
import { createHttpApp } from "../dist/http/app.js";
import { calendarSubjectUrl, normalizeCourseCode, parseCalendarSubjectHtml } from "../dist/services/calendar-parser.js";

const updatedAt = "2026-12-10T21:24:32.000Z";
const course = code => ({ type: "course", code });
const and = (...items) => ({ type: "and", items });
const or = (...items) => ({ type: "or", items });

const vancouver = [
  '<h3 class="text-lg">CPSC_V 319 Heading without a paragraph</h3>',
  '<h3 class="text-lg extra">CPSC_V&nbsp;320 (3) <strong>Algorithms &amp; Design</strong></h3>',
  "<!-- description -->",
  "<p class='mt-0'>Caf&eacute; topics&#58; lists &#x26; trees.<br />",
  "Prerequisite: All of CPSC 210, 221 and either (a) both of MATH 200 and 221 or (b) STAT 200.",
  "Corequisite: CPSC 310. Credit will be granted for only one of CPSC 320, 420, or CPEN 420.",
  "Credit Exclusion: CPSC 420 or MATH 303A.</p>",
  '<h3 class="text-lg">CPSC_V 321 (3) Placeholder</h3><p class="mt-0"></p>',
  '<h3 class="text-lg">MATH_V 200 Wrong subject</h3><p class="mt-0">Ignored.</p>',
  '<h3 class="text-lg">CPSC_V 322 Wrong paragraph class</h3><p class="note">Ignored.</p>',
  '<h3 class="other">CPSC_V 323 Wrong heading class</h3><p class="mt-0">Ignored.</p>',
].join("\n");

const [requirement, emptyRequirement] = parseCalendarSubjectHtml(vancouver, "cpsc_v", { updatedAt });
const relatedPrerequisite = {
  ...emptyRequirement, code: "CPSC_V 210", number: "210", prerequisites: ["CPSC_V 110"],
};
const relatedExclusion = { ...emptyRequirement, code: "CPEN_V 420", subject: "CPEN_V", number: "420" };

test("calendar URLs and course codes normalize subject and campus", () => {
  assert.equal(calendarSubjectUrl(" cpsc_v "), "https://vancouver.calendar.ubc.ca/course-descriptions/subject/cpscv");
  assert.equal(calendarSubjectUrl("COSC_O"), "https://okanagan.calendar.ubc.ca/course-descriptions/subject/cosco");
  assert.throws(() => calendarSubjectUrl("CPSC"), /campus suffix/);
  assert.equal(normalizeCourseCode("  cpsc_v\t 320  "), "CPSC_V 320");
});

test("the Vancouver parser decodes markup and extracts nested requirements and credit exclusions", () => {
  assert.deepEqual(parseCalendarSubjectHtml(vancouver, " CPSC_V ", { updatedAt }), [requirement, emptyRequirement]);
  assert.deepEqual(requirement, {
    code: "CPSC_V 320", subject: "CPSC_V", number: "320", title: "Algorithms & Design", credits: "3",
    description: "Café topics: lists & trees. Prerequisite: All of CPSC 210, 221 and either (a) both of MATH 200 and 221 or (b) STAT 200. Corequisite: CPSC 310. Credit will be granted for only one of CPSC 320, 420, or CPEN 420. Credit Exclusion: CPSC 420 or MATH 303A.",
    prereqText: "All of CPSC 210, 221 and either (a) both of MATH 200 and 221 or (b) STAT 200.",
    prereqExpr: and(course("CPSC_V 210"), course("CPSC_V 221"),
      or(and(course("MATH_V 200"), course("MATH_V 221")), course("STAT_V 200"))),
    prerequisites: ["CPSC_V 210", "CPSC_V 221", "MATH_V 200", "MATH_V 221", "STAT_V 200"],
    exclusionText: "Credit will be granted for only one of CPSC 320, 420, or CPEN 420. Credit Exclusion: CPSC 420 or MATH 303A.",
    exclusions: ["CPSC_V 420", "CPEN_V 420", "MATH_V 303A"], updatedAt,
  });
  assert.equal(emptyRequirement.description, null);
  assert.equal(emptyRequirement.prereqText, null);
  assert.equal(emptyRequirement.prereqExpr, null);
  assert.deepEqual(emptyRequirement.prerequisites, []);
  assert.equal(emptyRequirement.exclusionText, null);
  assert.deepEqual(emptyRequirement.exclusions, []);
});

test("the Okanagan parser resolves abbreviations, campus hints, and high-school and self references", () => {
  const html = '<h3 class="text-lg">COSC_O 321 Data &ndash; Structures</h3><p class="mt-0">' +
    "Prerequisites: At least one of PREC 12, COSC 121, 123, and COSC_O 321. " +
    "One of MATH 200 or MATH_O 221. Not open to students with credit for COSC 300 or 301.</p>";
  const [record] = parseCalendarSubjectHtml(html, "COSC_O", { updatedAt, knownCodes: new Set(["MATH_V 200"]) });
  assert.equal(record.credits, null);
  assert.equal(record.title, "Data – Structures");
  assert.equal(record.prereqText, "At least one of PREC 12, COSC 121, 123, and COSC_O 321. One of MATH 200 or MATH_O 221.");
  assert.deepEqual(record.prereqExpr, and(
    or(course("COSC_O 121"), course("COSC_O 123")), or(course("MATH_V 200"), course("MATH_O 221")),
  ));
  assert.deepEqual(record.prerequisites, ["COSC_O 121", "COSC_O 123", "MATH_V 200", "MATH_O 221"]);
  assert.deepEqual(record.exclusions, ["COSC_O 300", "COSC_O 301"]);
});

function recordingDb(run = () => ({ rows: [] })) {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(statement, values) {
          const sql = statement.trim().replace(/\s+/g, " ");
          calls.push({ sql, values });
          return run(sql, values);
        },
        release() { calls.push({ sql: "RELEASE" }); },
      };
    },
  };
}

test("requirements upserts commit JSONB and backfill only records with descriptions", async () => {
  const db = recordingDb(sql => ({ rows: [], rowCount: sql.startsWith("UPDATE courses") ? 2 : 0 }));
  const result = await upsertCourseRequirements(db, [requirement, emptyRequirement]);
  assert.deepEqual(result, { upserted: 2, descriptionsBackfilled: 2 });
  assert.deepEqual(db.calls.map(call => call.sql.split(" ", 3).join(" ")), [
    "BEGIN", "INSERT INTO course_requirements", "UPDATE courses SET", "INSERT INTO course_requirements", "COMMIT", "RELEASE",
  ]);
  assert.match(db.calls[1].sql, /ON CONFLICT \(code\) DO UPDATE/);
  assert.deepEqual(db.calls[1].values.slice(5), [
    requirement.description, requirement.prereqText, JSON.stringify(requirement.prereqExpr),
    JSON.stringify(requirement.prerequisites), requirement.exclusionText, JSON.stringify(requirement.exclusions), updatedAt,
  ]);
  assert.deepEqual(db.calls[2], {
    sql: "UPDATE courses SET description = $1 WHERE code = $2",
    values: [requirement.description, requirement.code],
  });
  assert.equal(db.calls[3].values[7], null);
});

test("a backfill failure rolls back requirements upserts and releases the client", async () => {
  const db = recordingDb(sql => {
    if (sql.startsWith("UPDATE courses")) throw new Error("backfill failed");
    return { rows: [] };
  });
  await assert.rejects(upsertCourseRequirements(db, [requirement]), /backfill failed/);
  assert.deepEqual(db.calls.slice(-2).map(call => call.sql), ["ROLLBACK", "RELEASE"]);
  assert.ok(!db.calls.some(call => call.sql === "COMMIT"));
});

test("a Workday import supplies the incoming description and preserves an existing one on null", async () => {
  const catalog = structuredClone(sampleCatalog);
  const [existing, replacement] = catalog.courses;
  replacement.description = "New source description";
  const descriptions = new Map(catalog.courses.map(record => [record.id, "Synced calendar description"]));
  const db = recordingDb((sql, values) => {
    if (sql.startsWith("INSERT INTO courses")) {
      assert.match(sql, /description = COALESCE\(EXCLUDED\.description, courses\.description\)/);
      descriptions.set(values[0], values[5] ?? descriptions.get(values[0]));
    }
    return { rows: [] };
  });
  await importWorkdayExport(db, {
    complete: true, catalog, selection: { campus: "UBC-V" }, expectedSectionCount: catalog.sections.length,
  }, { sourceFile: "workday.json" });
  assert.equal(descriptions.get(existing.id), "Synced calendar description");
  assert.equal(descriptions.get(replacement.id), "New source description");
});

test("the PostgreSQL store normalizes lookups, deduplicates codes, and reads either JSONB form", async () => {
  const { prereqText, prereqExpr, exclusionText, updatedAt, ...columns } = requirement;
  const row = {
    ...columns, prereq_text: prereqText, prereq_expr: prereqExpr, exclusion_text: exclusionText, updated_at: updatedAt,
  };
  const calls = [];
  const store = createPostgresRequirementsStore({
    async query(sql, values) {
      calls.push({ sql, values });
      if (values[0] === "CPSC_V 999") return { rows: [] };
      if (!Array.isArray(values[0])) return { rows: [row] };
      return {
        rows: [{
          ...row, prereq_expr: JSON.stringify(prereqExpr),
          prerequisites: JSON.stringify(row.prerequisites), exclusions: JSON.stringify(row.exclusions),
        }],
      };
    },
  });
  assert.deepEqual(await store.getByCode("cpsc_v   320"), requirement);
  assert.equal(await store.getByCode("CPSC_V 999"), undefined);
  assert.deepEqual(await store.getByCodes(["cpsc_v 320", " CPSC_V  320 "]), [requirement]);
  assert.deepEqual(await store.getByCodes([]), []);
  assert.equal(calls.length, 3);
  assert.match(calls[0].sql, /WHERE code = \$1$/);
  assert.deepEqual(calls[0].values, ["CPSC_V 320"]);
  assert.match(calls[2].sql, /WHERE code = ANY\(\$1::text\[\]\)$/);
  assert.deepEqual(calls[2].values, [["CPSC_V 320"]]);
});

const origin = "http://127.0.0.1:3000";
const app = createHttpApp({
  catalog: sampleCatalog, origin,
  requirementsStore: createMemoryRequirementsStore([requirement, relatedPrerequisite, relatedExclusion]),
});
const route = origin + "/api/v1/requirements/";

test("the public requirements endpoint decodes and normalizes codes and returns only stored direct records", async () => {
  const response = await app(new Request(route + "cpsc_v%20%20320"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    data: { requirement, related: { "CPSC_V 210": relatedPrerequisite, "CPEN_V 420": relatedExclusion } },
  });
});

test("requirements returns COURSE_NOT_FOUND for missing records and an unconfigured store", async () => {
  const unconfigured = createHttpApp({ catalog: sampleCatalog, origin });
  for (const response of [
    await app(new Request(route + "CPSC_V%20999")), await unconfigured(new Request(route + "CPSC_V%20320")),
  ]) {
    assert.equal(response.status, 404);
    const { error } = await response.json();
    assert.equal(error.code, "COURSE_NOT_FOUND");
    assert.equal(error.message, "未找到该课程的先修要求数据。");
  }
});

test("requirements rejects non-GET methods, unexpected query parameters, and invalid encoding", async () => {
  const url = route + "CPSC_V%20320";
  const post = await app(new Request(url, { method: "POST" }));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("Allow"), "GET");
  assert.equal((await app(new Request(url + "?include=all"))).status, 400);
  assert.equal((await app(new Request(route + "%AA"))).status, 400);
});
