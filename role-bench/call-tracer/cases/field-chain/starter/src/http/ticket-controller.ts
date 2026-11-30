import type { TicketService } from '../service/ticket-service.ts';
import { parseCreateTicketBody } from './validate.ts';

export interface HttpResponse {
  readonly status: number;
  readonly body: unknown;
}

export class TicketController {
  constructor(private readonly service: TicketService) {}

  /** POST /tickets */
  async createTicket(body: unknown): Promise<HttpResponse> {
    const input = parseCreateTicketBody(body);
    const id = await this.service.create(input);
    return { status: 201, body: { id } };
  }
}
