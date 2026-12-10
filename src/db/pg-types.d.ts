declare module "pg" {
  export class Pool {
    constructor(options: { connectionString: string });
    query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
    connect(): Promise<import("./query.js").TransactionClient>;
    end(): Promise<void>;
  }
}
