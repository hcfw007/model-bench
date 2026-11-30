import type { EventBus } from '../events/bus.ts';

export interface Plugin {
  readonly name: string;
  register(bus: EventBus): void;
}
