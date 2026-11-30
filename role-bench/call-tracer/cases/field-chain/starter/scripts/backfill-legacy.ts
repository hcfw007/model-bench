import { PgClient } from '../src/db/client.ts';
import { AuditRepository } from '../src/repo/audit-repo.ts';
import { LegacyTicketRepository } from '../src/repo/legacy-ticket-repo.ts';
import { TicketService } from '../src/service/ticket-service.ts';

const db = new PgClient();
const service = new TicketService(new LegacyTicketRepository(db), new AuditRepository(db));

await service.create({ title: 'imported', priority: 'P3' });
