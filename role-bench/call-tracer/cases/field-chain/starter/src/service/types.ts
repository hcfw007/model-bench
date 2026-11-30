export type Priority = 'P1' | 'P2' | 'P3';

export interface CreateTicketInput {
  readonly title: string;
  readonly priority: Priority;
}

export interface TicketEntity {
  readonly title: string;
  readonly severity: number;
}

export interface TicketStore {
  insert(entity: TicketEntity): Promise<number>;
  updateSeverity(id: number, severity: number): Promise<void>;
}

export interface AuditSink {
  record(action: string, payload: Readonly<Record<string, unknown>>): Promise<void>;
}
