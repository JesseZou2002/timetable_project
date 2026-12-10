declare module "pg" {
  export class Pool {
    constructor(options: { connectionString: string });
    query: import("./query.js").QueryExecutor["query"];
    connect(): Promise<import("./query.js").TransactionClient>;
    end(): Promise<void>;
  }
}
