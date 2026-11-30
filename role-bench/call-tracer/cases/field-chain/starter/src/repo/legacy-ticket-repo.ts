import type { SqlClient } from '../db/client.ts';
import type { TicketEntity, TicketStore } from '../service/types.ts';

/** Writes the old text `priority` column. Only the backfill script constructs this store. */
export class LegacyTicketRepository implements TicketStore {
  constructor(private readonly db: SqlClient) {}

  async insert(entity: TicketEntity): Promise<number> {
    const result = await this.db.execute(
      'INSERT INTO tickets (title, sev_code, priority) VALUES ($1, $2, $3)',
      [entity.title, entity.severity, `P${entity.severity}`],
    );
    return result.insertId;
  }

  async updateSeverity(id: number, severity: number): Promise<void> {
    await this.db.execute('UPDATE tickets SET priority = $2 WHERE id = $1', [id, `P${severity}`]);
  }
}
