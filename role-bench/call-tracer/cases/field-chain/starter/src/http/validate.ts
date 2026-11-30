import type { CreateTicketInput, Priority } from '../service/types.ts';

const PRIORITIES: readonly Priority[] = ['P1', 'P2', 'P3'];

function isPriority(value: unknown): value is Priority {
  return typeof value === 'string' && (PRIORITIES as readonly string[]).includes(value);
}

/** Public API calls the field `urgency`; internally it is `priority`. */
export function parseCreateTicketBody(body: unknown): CreateTicketInput {
  if (typeof body !== 'object' || body === null) throw new TypeError('body must be an object');
  const { title, urgency } = body as { title?: unknown; urgency?: unknown };
  if (typeof title !== 'string' || title.trim() === '') throw new TypeError('title is required');
  if (!isPriority(urgency)) throw new TypeError('urgency must be P1, P2 or P3');
  return { title, priority: urgency };
}
