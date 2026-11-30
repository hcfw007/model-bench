export type SqlParam = string | number | null;

export interface SqlClient {
  execute(sql: string, params: readonly SqlParam[]): Promise<{ readonly insertId: number }>;
}

export class PgClient implements SqlClient {
  private nextId = 1;

  async execute(sql: string, params: readonly SqlParam[]): Promise<{ readonly insertId: number }> {
    process.stdout.write(`${sql} -- ${JSON.stringify(params)}\n`);
    return { insertId: this.nextId++ };
  }
}
