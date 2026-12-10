import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { SCHEMA_SQL, importWorkdayExport, loadCatalogFromDb } from "../dist/db/index.js";
import { sampleCatalog } from "../dist/data/sample-catalog.js";
import { optionsFromArgs, selectLatestExports } from "../scripts/workday/import.mjs";

const catalog = structuredClone(sampleCatalog);
catalog.courses.sort((a, b) => a.id.localeCompare(b.id));
catalog.courses[0].credits = null;
catalog.sections = catalog.sections.slice(0, 2);
catalog.sections[0].meetings[0].excludedDates = ["2026-09-14"];
const payload = {
  format: "ubc-workday-export/v1",
  complete: true,
  selection: { campus: "UBC-V", term: "2026-27 Winter Term 1" },
  expectedSectionCount: 2,
  catalog,
};
const options = { sourceFile: "workday.json" };

function fakeDb({ fail, rowsByTable = {} } = {}) {
  const calls = [];
  const committed = [];
  let pending = [];
  let connected = 0;
  let releases = 0;
  return {
    calls,
    committed,
    get connected() { return connected; },
    get releases() { return releases; },
    async connect() {
      connected++;
      return {
        async query(text, values) {
          const sql = text.trim().replace(/\s+/g, " ");
          calls.push({ sql, values });
          if (fail?.test(sql)) throw new Error("Injected query failure");
          const table = / FROM (\w+) ORDER BY id$/.exec(sql)?.[1];
          if (table) return { rows: rowsByTable[table] ?? [] };
          if (sql === "COMMIT") committed.push(...pending);
          else if (sql === "ROLLBACK") pending = [];
          else if (/^(INSERT|DELETE)/.test(sql)) pending.push({ sql, values });
          return { rows: [] };
        },
        release() { releases++; },
      };
    },
  };
}

test("the embedded schema matches the SQL reference", async () => {
  const sql = await readFile(new URL("../src/db/schema.sql", import.meta.url), "utf8");
  assert.equal(SCHEMA_SQL, sql.replaceAll("\r\n", "\n"));
});

test("incomplete exports require explicit opt-in", async () => {
  const db = fakeDb();
  const incomplete = { ...payload, complete: false };
  await assert.rejects(importWorkdayExport(db, incomplete, options), /--allow-incomplete/);
  assert.equal(db.connected, 0);
  const summary = await importWorkdayExport(db, incomplete, { ...options, allowIncomplete: true });
  assert.equal(summary.complete, false);
  assert.equal(db.committed.at(-1).values[3], false);
});

test("invalid export envelopes and catalogs are rejected before connecting", async () => {
  const db = fakeDb();
  for (const invalid of [
    { catalog },
    { ...payload, complete: "true" },
    { complete: true },
    { ...payload, catalog: { ...catalog, terms: [] } },
  ]) {
    await assert.rejects(importWorkdayExport(db, invalid, { ...options, allowIncomplete: true }));
  }
  assert.equal(db.connected, 0);
  assert.deepEqual(db.calls, []);
});

test("catalog imports replace only imported terms and record metadata in one transaction", async () => {
  const db = fakeDb();
  const summary = await importWorkdayExport(db, payload, options);
  assert.deepEqual(summary, {
    termsImported: 1, coursesImported: 2, sectionsImported: 2, meetingsImported: 6, complete: true,
  });
  const statements = db.calls.map(({ sql }) => sql.match(/^(INSERT INTO \w+|DELETE FROM \w+|LOCK TABLE \w+|\w+)/)[0]);
  assert.deepEqual(statements, [
    "BEGIN", "LOCK TABLE terms", "INSERT INTO terms", "INSERT INTO courses", "INSERT INTO courses",
    "DELETE FROM sections", "INSERT INTO sections",
    "INSERT INTO section_meetings", "INSERT INTO section_meetings", "INSERT INTO section_meetings",
    "INSERT INTO sections", "INSERT INTO section_meetings", "INSERT INTO section_meetings",
    "INSERT INTO section_meetings", "DELETE FROM courses", "INSERT INTO catalog_imports", "COMMIT",
  ]);
  for (const { sql } of db.calls.slice(2, 5)) assert.match(sql, /ON CONFLICT \(id\) DO UPDATE/);
  assert.deepEqual(db.calls[5], {
    sql: "DELETE FROM sections WHERE term_id = $1",
    values: [catalog.terms[0].id],
  });
  assert.equal(db.calls[6].values[5], '["Demo Instructor"]');
  assert.equal(db.calls[7].values[7], '["2026-09-14"]');
  assert.match(db.committed.at(-2).sql, /WHERE NOT EXISTS \(SELECT 1 FROM sections WHERE sections.course_id = courses.id\)/);
  assert.deepEqual(db.committed.at(-1).values, ["workday.json", "UBC-V", "2026-27 Winter Term 1", true, 2, 2]);
  assert.equal(db.releases, 1);
});

test("a write failure rolls back the entire import and releases the client", async () => {
  const db = fakeDb({ fail: /^INSERT INTO catalog_imports/ });
  await assert.rejects(importWorkdayExport(db, payload, options), /Injected query failure/);
  assert.equal(db.calls.at(-1).sql, "ROLLBACK");
  assert.deepEqual(db.committed, []);
  assert.equal(db.releases, 1);
});

function catalogRows() {
  return {
    terms: catalog.terms,
    courses: catalog.courses.map(course => ({ ...course, credits: course.credits?.toString() ?? null })),
    sections: catalog.sections.map(({ meetings, ...section }, index) => ({
      ...section, instructors: index === 0 ? JSON.stringify(section.instructors) : section.instructors,
    })),
    section_meetings: catalog.sections.flatMap(section => section.meetings.map((meeting, index) => ({
      ...meeting, sectionId: section.id,
      excludedDates: index === 0 ? JSON.stringify(meeting.excludedDates) : meeting.excludedDates,
    }))),
  };
}

test("database reads reconstruct a validated catalog in deterministic order", async () => {
  const db = fakeDb({ rowsByTable: catalogRows() });
  assert.deepEqual(await loadCatalogFromDb(db), catalog);
  assert.equal(db.calls[0].sql, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.deepEqual(db.calls.slice(1, 5).map(({ sql }) => sql.match(/FROM \w+ ORDER BY id$/)[0]), [
    "FROM terms ORDER BY id", "FROM courses ORDER BY id", "FROM sections ORDER BY id",
    "FROM section_meetings ORDER BY id",
  ]);
  assert.equal(db.calls.at(-1).sql, "COMMIT");
  assert.equal(db.releases, 1);
});

test("catalog load accepts an empty database and rejects corrupt rows", async () => {
  assert.deepEqual(await loadCatalogFromDb(fakeDb()), { terms: [], courses: [], sections: [] });
  const rowsByTable = catalogRows();
  rowsByTable.sections[0].instructors = "{}";
  const db = fakeDb({ rowsByTable });
  await assert.rejects(loadCatalogFromDb(db), /instructors/);
  assert.equal(db.calls.at(-1).sql, "ROLLBACK");
});

test("import CLI parses modes and rejects conflicting options", () => {
  assert.equal(resolve(optionsFromArgs([]).dir), resolve("data/workday-exports"));
  assert.equal(optionsFromArgs(["--init-only"]).initOnly, true);
  const fileOptions = optionsFromArgs(["--file", "path with spaces/export.json", "--allow-incomplete"]);
  assert.equal(fileOptions.file, "path with spaces/export.json");
  assert.equal(fileOptions.allowIncomplete, true);
  assert.equal(optionsFromArgs(["--dir", "exports"]).dir, "exports");
  assert.throws(() => optionsFromArgs(["--file", "one.json", "--dir", "exports"]), /either --file or --dir/);
  assert.throws(() => optionsFromArgs(["--init-only", "--allow-incomplete"]), /cannot be combined/);
});

test("auto discovery picks the newest main JSON per campus and term slug", async t => {
  const dir = await mkdtemp(join(tmpdir(), "workday-import-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = [
    "UBC-V-2026-27-Winter-Term-1-2.json",
    "UBC-V-2026-27-Winter-Term-1-10.json",
    "UBC-V-2026-27-Winter-Term-1-100.json.partial.json",
    "UBC-V-2026-27-Winter-Term-1-101.partial.json",
    "UBC-V-2026-27-Winter-Term-1-102.json.tmp",
    "UBC-V-2026-27-Winter-Term-2-5.json",
    "UBC-O-2026-27-Winter-Term-1-4.json",
    "custom.json",
  ];
  await Promise.all(files.map(name => writeFile(join(dir, name), "{}")));
  await mkdir(join(dir, "UBC-V-2026-27-Winter-Term-1-1000.json"));
  assert.deepEqual((await selectLatestExports(dir)).map(file => basename(file)), [
    "UBC-O-2026-27-Winter-Term-1-4.json",
    "UBC-V-2026-27-Winter-Term-1-10.json",
    "UBC-V-2026-27-Winter-Term-2-5.json",
  ]);
});
