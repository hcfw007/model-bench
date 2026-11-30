import type { CreateTicketInput, Priority, TicketEntity } from './types.ts';

const SEVERITY_BY_PRIORITY: Readonly<Record<Priority, number>> = { P1: 1, P2: 2, P3: 3 };

export function severityFromPriority(priority: Priority): number {
  return SEVERITY_BY_PRIORITY[priority];
}

export function buildTicketEntity(input: CreateTicketInput): TicketEntity {
  return { title: input.title.trim(), severity: severityFromPriority(input.priority) };
}

/** Display label used by the list page; not used on writes. */
export function priorityLabel(priority: Priority): string {
  return `Priority ${priority.slice(1)}`;
}
