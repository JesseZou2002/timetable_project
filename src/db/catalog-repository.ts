import { z } from "zod";
import { catalogSchema } from "../services/validation.js";
import type { Catalog as CatalogData } from "../services/validation.js";
import { inTransaction } from "./query.js";
import type { TransactionalDb } from "./query.js";

const exportSchema = z.object({
  complete: z.boolean(),
  catalog: z.unknown(),
  selection: z.unknown(),
  expectedSectionCount: z.unknown(),
});
const selectionSchema = z.object({ campus: z.string().optional(), term: z.string().optional() });
const expectedSectionCountSchema = z.number().int().min(0).max(2_147_483_647);

export async function importWorkdayExport(
  db: TransactionalDb,
  exportPayload: unknown,
  options: { sourceFile: string; allowIncomplete?: boolean },
) {
  const exported = exportSchema.parse(exportPayload);
  if (!exported.complete && !options.allowIncomplete) {
    throw new Error("Incomplete Workday export. Use --allow-incomplete to import partial or test exports.");
  }
  const catalog = catalogSchema.parse(exported.catalog);
  const meetings = catalog.sections.flatMap(section => section.meetings);
  if (new Set(meetings.map(meeting => meeting.id)).size !== meetings.length) {
    throw new Error("Duplicate meeting ID across sections in Workday export.");
  }
  const selection = selectionSchema.safeParse(exported.selection).data;
  const expectedSections = expectedSectionCountSchema.safeParse(exported.expectedSectionCount).data;

  await inTransaction(db, "BEGIN", async client => {
    // Imports replace term snapshots and prune shared courses, so serialize catalog writers.
    await client.query("LOCK TABLE terms IN SHARE ROW EXCLUSIVE MODE");
    for (const term of catalog.terms) {
      await client.query(`
        INSERT INTO terms (id, name, campus, start_date, end_date, timezone, data_source, data_updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, campus = EXCLUDED.campus,
          start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date, timezone = EXCLUDED.timezone,
          data_source = EXCLUDED.data_source, data_updated_at = EXCLUDED.data_updated_at
      `, [term.id, term.name, term.campus, term.startDate, term.endDate, term.timezone,
        term.dataSource, term.dataUpdatedAt]);
    }
    for (const course of catalog.courses) {
      await client.query(`
        INSERT INTO courses (id, code, subject, number, title, description, credits)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, subject = EXCLUDED.subject,
          number = EXCLUDED.number, title = EXCLUDED.title,
          description = COALESCE(EXCLUDED.description, courses.description),
          credits = EXCLUDED.credits
      `, [course.id, course.code, course.subject, course.number, course.title, course.description, course.credits]);
    }
    for (const term of catalog.terms) {
      await client.query("DELETE FROM sections WHERE term_id = $1", [term.id]);
    }
    for (const section of catalog.sections) {
      await client.query(`
        INSERT INTO sections (id, course_id, term_id, code, component, instructors, delivery_mode,
          time_status, workday_url, workday_link_status, workday_verified_at, data_source, data_updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      `, [section.id, section.courseId, section.termId, section.code, section.component,
        JSON.stringify(section.instructors), section.deliveryMode, section.timeStatus, section.workdayUrl,
        section.workdayLinkStatus, section.workdayVerifiedAt, section.dataSource, section.dataUpdatedAt]);
      for (const meeting of section.meetings) {
        await client.query(`
          INSERT INTO section_meetings (id, section_id, day_of_week, start_time, end_time, start_date,
            end_date, excluded_dates, location)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `, [meeting.id, section.id, meeting.dayOfWeek, meeting.startTime, meeting.endTime,
          meeting.startDate, meeting.endDate, JSON.stringify(meeting.excludedDates), meeting.location]);
      }
    }
    await client.query("DELETE FROM courses WHERE NOT EXISTS (SELECT 1 FROM sections WHERE sections.course_id = courses.id)");
    await client.query(`
      INSERT INTO catalog_imports (source_file, campus, term_name, complete, expected_sections, imported_sections)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [options.sourceFile, selection?.campus ?? null, selection?.term ?? null, exported.complete,
      expectedSections ?? null, catalog.sections.length]);
  });

  return {
    termsImported: catalog.terms.length,
    coursesImported: catalog.courses.length,
    sectionsImported: catalog.sections.length,
    meetingsImported: meetings.length,
    complete: exported.complete,
  };
}

function readJson(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function readCredits(value: unknown): unknown {
  return typeof value === "string" && value.trim() !== "" ? Number(value) : value;
}

export async function loadCatalogFromDb(db: TransactionalDb): Promise<CatalogData> {
  // All four reads must see the same snapshot if a Workday import commits while loading.
  return inTransaction(db, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", async client => {
    const { rows: terms } = await client.query(`
      SELECT id, name, campus, start_date AS "startDate", end_date AS "endDate", timezone,
        data_source AS "dataSource", data_updated_at AS "dataUpdatedAt"
      FROM terms ORDER BY id
    `);
    const { rows: courses } = await client.query(`
      SELECT id, code, subject, number, title, description, credits
      FROM courses ORDER BY id
    `);
    const { rows: sections } = await client.query(`
      SELECT id, course_id AS "courseId", term_id AS "termId", code, component, instructors,
        delivery_mode AS "deliveryMode", time_status AS "timeStatus", workday_url AS "workdayUrl",
        workday_link_status AS "workdayLinkStatus", workday_verified_at AS "workdayVerifiedAt",
        data_source AS "dataSource", data_updated_at AS "dataUpdatedAt"
      FROM sections ORDER BY id
    `);
    const { rows: meetings } = await client.query(`
      SELECT id, section_id AS "sectionId", day_of_week AS "dayOfWeek", start_time AS "startTime",
        end_time AS "endTime", start_date AS "startDate", end_date AS "endDate",
        excluded_dates AS "excludedDates", location
      FROM section_meetings ORDER BY id
    `);

    const meetingsBySection = new Map(sections.map(section => [section.id, [] as typeof meetings]));
    for (const { sectionId, ...meeting } of meetings) {
      const sectionMeetings = meetingsBySection.get(sectionId);
      if (!sectionMeetings) throw new Error("Catalog meeting references a missing section.");
      sectionMeetings.push({ ...meeting, excludedDates: readJson(meeting.excludedDates) });
    }
    return catalogSchema.parse({
      terms,
      courses: courses.map(course => ({ ...course, credits: readCredits(course.credits) })),
      sections: sections.map(section => ({
        ...section,
        instructors: readJson(section.instructors),
        meetings: meetingsBySection.get(section.id),
      })),
    });
  });
}
