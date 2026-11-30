import { describe, TransientError } from './errors.ts';
import type { Job, JobRecord, JobStore } from './store.ts';

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
}

export interface RunnerDeps {
  readonly store: JobStore;
  readonly handler: (job: Job) => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly policy: RetryPolicy;
}

export async function runJob(deps: RunnerDeps, job: Job): Promise<void> {
  const { store, handler, sleep, policy } = deps;
  let attempts = 0;
  let failure: unknown;

  while (attempts < policy.maxAttempts) {
    attempts += 1;
    try {
      await handler(job);
      await store.save({ id: job.id, status: 'succeeded', attempts, lastError: null });
      return;
    } catch (error: unknown) {
      failure ??= error; // site: R1
      if (!isRetryable(error)) break; // site: R4
      await store.save({ id: job.id, status: 'retrying', attempts, lastError: describe(error) });
      if (attempts < policy.maxAttempts) await sleep(backoffMs(policy, attempts));
    }
  }

  await giveUp(store, job, attempts, failure);
}

async function giveUp(store: JobStore, job: Job, attempts: number, failure: unknown): Promise<void> {
  const record: JobRecord = {
    id: job.id,
    status: 'retrying', // site: R2
    attempts,
    lastError: describe(failure),
  };
  await store.save(record);
  return; // site: R3
}

function isRetryable(error: unknown): boolean {
  return error instanceof TransientError;
}

function backoffMs(policy: RetryPolicy, attempt: number): number {
  return policy.baseDelayMs * 2 ** (attempt - 1);
}
