import type { OutboxEntry, Transport } from './transport.ts';

export interface DrainReport {
  readonly delivered: readonly string[];
  readonly dead: readonly string[];
}

export class OutboxDrainer {
  private readonly pending: OutboxEntry[] = [];
  private readonly deliveredIds = new Set<string>();
  private readonly transport: Transport;

  constructor(transport: Transport) {
    this.transport = transport;
  }

  enqueue(entry: OutboxEntry): boolean {
    if (entry.id.length === 0) throw new RangeError('id must not be empty');
    if (this.deliveredIds.has(entry.id)) return false;
    if (this.pending.some((queued) => queued.id === entry.id)) return false;
    this.pending.push(entry);
    return true;
  }

  async drain(): Promise<DrainReport> {
    const delivered: string[] = [];
    while (this.pending.length > 0) {
      const entry = this.pending[0]!;
      await this.transport.deliver(entry);
      this.pending.shift();
      this.deliveredIds.add(entry.id);
      delivered.push(entry.id);
    }
    return { delivered, dead: [] };
  }

  pendingIds(): string[] {
    return this.pending.map((entry) => entry.id);
  }

  deadIds(): string[] {
    return [];
  }

  isDelivered(id: string): boolean {
    return this.deliveredIds.has(id);
  }
}
