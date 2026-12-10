import { loadEnvFile } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createDbPool, ensureSchema, upsertCourseRequirements } from "../../dist/db/index.js";
import { calendarSubjectUrl, parseCalendarSubjectHtml } from "../../dist/services/calendar-parser.js";

function requestedSubjects(args) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { subjects: { type: "string", multiple: true } } }));
  } catch {
    throw new Error("Usage: npm run sync:requirements -- [--subjects CPSC_V,MATH_V] [--subjects COSC_O]");
  }
  if (values.subjects === undefined) return undefined;
  const subjects = [...new Set(values.subjects.flatMap(value => value.split(",").map(subject => subject.trim().toUpperCase())))];
  for (const subject of subjects) calendarSubjectUrl(subject);
  return subjects;
}

function databaseUrl() {
  if (process.env.DATABASE_URL === undefined) {
    try {
      loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("Could not load the project .env file.");
    }
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("Set DATABASE_URL in the environment or copy .env.example to .env.");
  }
  return process.env.DATABASE_URL;
}

async function main() {
  const requested = requestedSubjects(process.argv.slice(2));
  const connectionString = databaseUrl();
  let db;
  try {
    db = createDbPool(connectionString);
    await ensureSchema(db);
    const subjects = requested ?? (await db.query("SELECT DISTINCT subject FROM courses ORDER BY subject"))
      .rows.map(row => row.subject);
    if (subjects.length === 0) {
      console.log("No subjects in the course catalog. Import Workday data or pass --subjects CPSC_V,MATH_V.");
      return;
    }

    const updatedAt = new Date().toISOString();
    let upserted = 0;
    let descriptionsBackfilled = 0;
    let failed = 0;
    for (const [index, subject] of subjects.entries()) {
      if (index > 0) await delay(200);
      if (typeof subject !== "string" || !/^[A-Z][A-Z0-9]*_[VO]$/.test(subject)) {
        console.error("Skipping a catalog subject without a valid campus suffix.");
        failed++;
        continue;
      }
      let html;
      try {
        const response = await fetch(calendarSubjectUrl(subject), { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) {
          await response.body?.cancel();
          console.error(`${subject}: calendar returned HTTP ${response.status}.`);
          failed++;
          continue;
        }
        html = await response.text();
      } catch {
        console.error(`${subject}: could not download the calendar page.`);
        failed++;
        continue;
      }

      try {
        const records = parseCalendarSubjectHtml(html, subject, { updatedAt });
        if (records.length === 0) {
          console.error(`${subject}: no course entries found on the calendar page.`);
          failed++;
          continue;
        }
        const summary = await upsertCourseRequirements(db, records);
        upserted += summary.upserted;
        descriptionsBackfilled += summary.descriptionsBackfilled;
        console.log(`${subject}: ${summary.upserted} requirements synced, ${summary.descriptionsBackfilled} descriptions backfilled.`);
      } catch {
        console.error(`${subject}: could not parse or store the course requirements.`);
        failed++;
      }
    }
    console.log(`Total: ${subjects.length - failed}/${subjects.length} subjects synced, ${upserted} requirements synced, ${descriptionsBackfilled} descriptions backfilled.`);
    if (failed > 0) process.exitCode = 1;
  } catch {
    throw new Error("Could not initialize or read the PostgreSQL course catalog. Check the database connection and schema.");
  } finally {
    try {
      await db?.end();
    } catch {
      console.error("Could not close the PostgreSQL connection pool.");
      process.exitCode = 1;
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
