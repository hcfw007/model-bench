import { PgClient } from './db/client.ts';
import { AuditRepository } from './repo/audit-repo.ts';
import { TicketRepository } from './repo/ticket-repo.ts';
import { TicketService } from './service/ticket-service.ts';
import { TicketController } from './http/ticket-controller.ts';

const db = new PgClient();
const service = new TicketService(new TicketRepository(db), new AuditRepository(db));

export const controller = new TicketController(service);
export const routes = [
  { method: 'POST', path: '/tickets', handler: (body: unknown) => controller.createTicket(body) },
] as const;
