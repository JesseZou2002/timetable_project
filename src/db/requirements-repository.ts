import type { CourseRequirement } from "../models/index.js";
import { normalizeCourseCode } from "../services/calendar-parser.js";
import { inTransaction } from "./query.js";
import type { QueryExecutor, TransactionalDb } from "./query.js";

export interface RequirementsStore {
  getByCode(code: string): Promise<CourseRequirement | undefined>;
  getByCodes(codes: string[]): Promise<CourseRequirement[]>;
}

export async function upsertCourseRequirements(
  db: TransactionalDb,
  records: CourseRequirement[],
): Promise<{ upserted: number; descriptionsBackfilled: number }> {
  return inTransaction(db, "BEGIN", async client => {
    let descriptionsBackfilled = 0;
    // Use a consistent lock order when concurrent syncs cover the same courses.
    for (const record of [...records].sort((a, b) => a.code.localeCompare(b.code))) {
      await client.query(`
        INSERT INTO course_requirements (
          code, subject, number, title, credits, description, prereq_text, prereq_expr,
          prerequisites, exclusion_text, exclusions, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12)
        ON CONFLICT (code) DO UPDATE SET
          subject = EXCLUDED.subject, number = EXCLUDED.number, title = EXCLUDED.title,
          credits = EXCLUDED.credits, description = EXCLUDED.description,
          prereq_text = EXCLUDED.prereq_text, prereq_expr = EXCLUDED.prereq_expr,
          prerequisites = EXCLUDED.prerequisites, exclusion_text = EXCLUDED.exclusion_text,
          exclusions = EXCLUDED.exclusions, updated_at = EXCLUDED.updated_at
      `, [
        record.code, record.subject, record.number, record.title, record.credits, record.description,
        record.prereqText, record.prereqExpr === null ? null : JSON.stringify(record.prereqExpr),
        JSON.stringify(record.prerequisites), record.exclusionText, JSON.stringify(record.exclusions), record.updatedAt,
      ]);
      if (record.description !== null) {
        const result = await client.query(
          "UPDATE courses SET description = $1 WHERE code = $2", [record.description, record.code],
        );
        descriptionsBackfilled += result.rowCount ?? result.rows.length;
      }
    }
    return { upserted: records.length, descriptionsBackfilled };
  });
}

function readJson<T>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

function fromRow(row: Record<string, unknown>): CourseRequirement {
  return {
    code: row.code as string,
    subject: row.subject as string,
    number: row.number as string,
    title: row.title as string,
    credits: row.credits as string | null,
    description: row.description as string | null,
    prereqText: row.prereq_text as string | null,
    prereqExpr: readJson(row.prereq_expr),
    prerequisites: readJson(row.prerequisites),
    exclusionText: row.exclusion_text as string | null,
    exclusions: readJson(row.exclusions),
    updatedAt: row.updated_at as string,
  };
}

export function createPostgresRequirementsStore(db: QueryExecutor): RequirementsStore {
  return {
    async getByCode(code) {
      const { rows } = await db.query("SELECT * FROM course_requirements WHERE code = $1", [normalizeCourseCode(code)]);
      return rows[0] && fromRow(rows[0]);
    },
    async getByCodes(codes) {
      const uniqueCodes = [...new Set(codes.map(normalizeCourseCode))];
      if (uniqueCodes.length === 0) return [];
      const { rows } = await db.query("SELECT * FROM course_requirements WHERE code = ANY($1::text[])", [uniqueCodes]);
      return rows.map(fromRow);
    },
  };
}

export function createMemoryRequirementsStore(records: CourseRequirement[] = []): RequirementsStore {
  const byCode = new Map(records.map(record => [normalizeCourseCode(record.code), record]));
  return {
    async getByCode(code) {
      return byCode.get(normalizeCourseCode(code));
    },
    async getByCodes(codes) {
      return [...new Set(codes.map(normalizeCourseCode))].flatMap(code => {
        const record = byCode.get(code);
        return record ? [record] : [];
      });
    },
  };
}
