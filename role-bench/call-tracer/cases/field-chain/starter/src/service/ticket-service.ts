import { buildTicketEntity, severityFromPriority } from './mappers.ts';
import type { AuditSink, CreateTicketInput, Priority, TicketStore } from './types.ts';

export class TicketService {
  constructor(
    private readonly store: TicketStore,
    private readonly audit: AuditSink,
  ) {}

  async create(input: CreateTicketInput): Promise<number> {
    const entity = buildTicketEntity(input);
    await this.audit.record('ticket.created', { title: entity.title, priority: input.priority });
    return this.store.insert(entity);
  }

  async changePriority(id: number, priority: Priority): Promise<void> {
    await this.store.updateSeverity(id, severityFromPriority(priority));
  }
}
