export interface PaidEvent {
  readonly orderId: string;
}

export type Listener = (event: PaidEvent) => void;

interface Subscription {
  readonly listener: Listener;
  readonly once: boolean;
}

/** Synchronous bus. emit() invokes listeners in subscription order; a once-listener is dropped before it runs. */
export class EventBus {
  private readonly subscriptions = new Map<string, Subscription[]>();

  on(name: string, listener: Listener): void {
    this.add(name, { listener, once: false });
  }

  once(name: string, listener: Listener): void {
    this.add(name, { listener, once: true });
  }

  off(name: string, listener: Listener): void {
    const current = this.subscriptions.get(name) ?? [];
    this.subscriptions.set(name, current.filter((sub) => sub.listener !== listener));
  }

  emit(name: string, event: PaidEvent): void {
    const snapshot = [...(this.subscriptions.get(name) ?? [])];
    this.subscriptions.set(name, snapshot.filter((sub) => !sub.once));
    for (const sub of snapshot) sub.listener(event);
  }

  private add(name: string, subscription: Subscription): void {
    this.subscriptions.set(name, [...(this.subscriptions.get(name) ?? []), subscription]);
  }
}
