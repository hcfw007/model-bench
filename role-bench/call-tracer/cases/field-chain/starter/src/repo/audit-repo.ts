import type { SqlClient } from '../db/client.ts';
import type { AuditSink } from '../service/types.ts';

export class AuditRepository implements AuditSink {
  constructor(private readonly db: SqlClient) {}

  async record(action: string, payload: Readonly<Record<string, unknown>>): Promise<void> {
    await this.db.execute('INSERT INTO audit_log (action, payload) VALUES ($1, $2)', [action, JSON.stringify(payload)]);
  }
}
