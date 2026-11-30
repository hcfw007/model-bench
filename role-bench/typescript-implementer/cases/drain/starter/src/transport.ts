export interface OutboxEntry {
  readonly id: string;
  readonly target: string;
  readonly payload: string;
}

/** The target has been removed for good; delivering again can never succeed. */
export class TargetGoneError extends Error {
  readonly target: string;

  constructor(target: string) {
    super(`target gone: ${target}`);
    this.name = 'TargetGoneError';
    this.target = target;
  }
}

/** The target is offline for now and may come back later. */
export class TargetUnavailableError extends Error {
  readonly target: string;

  constructor(target: string) {
    super(`target unavailable: ${target}`);
    this.name = 'TargetUnavailableError';
    this.target = target;
  }
}

export interface Transport {
  deliver(entry: OutboxEntry): Promise<void>;
}
