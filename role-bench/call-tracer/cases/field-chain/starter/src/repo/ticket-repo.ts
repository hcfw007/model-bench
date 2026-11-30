import type { SqlClient } from '../db/client.ts';
import type { TicketEntity, TicketStore } from '../service/types.ts';

export class TicketRepository implements TicketStore {
  constructor(private readonly db: SqlClient) {}

  async insert(entity: TicketEntity): Promise<number> {
    const result = await this.db.execute(
      'INSERT INTO tickets (title, sev_code) VALUES ($1, $2)',
      [entity.title, entity.severity],
    );
    return result.insertId;
  }

  async updateSeverity(id: number, severity: number): Promise<void> {
    await this.db.execute('UPDATE tickets SET sev_code = $2 WHERE id = $1', [id, severity]);
  }
}
