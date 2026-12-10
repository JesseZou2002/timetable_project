export interface QueryExecutor {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

export interface TransactionClient extends QueryExecutor {
  release(error?: Error | boolean): void;
}

export interface TransactionalDb {
  connect(): Promise<TransactionClient>;
}

export async function inTransaction<T>(
  db: TransactionalDb,
  begin: string,
  run: (client: QueryExecutor) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  let discardClient = false;
  try {
    await client.query(begin);
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
}
