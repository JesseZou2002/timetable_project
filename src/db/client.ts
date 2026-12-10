import { Pool } from "pg";
import type { QueryExecutor, TransactionalDb } from "./query.js";
import { SCHEMA_SQL } from "./schema.js";

interface DbPool extends QueryExecutor, TransactionalDb {
  end(): Promise<void>;
}

export function createDbPool(connectionString: string): DbPool {
  return new Pool({ connectionString });
}

export async function ensureSchema(db: QueryExecutor): Promise<void> {
  await db.query(SCHEMA_SQL);
}
