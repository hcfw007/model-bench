import type { ChangeClient } from './change-client.ts';
import { logger } from './logger.ts';

export type SyncStatus = 'ok' | 'partial' | 'failed';

export interface TenantFailure {
  readonly tenantId: string;
  readonly reason: string;
}

export interface SyncSummary {
  readonly status: SyncStatus;
  readonly applied: number;
  readonly synced: readonly string[];
  readonly failed: readonly TenantFailure[];
}

interface TenantResult {
  readonly tenantId: string;
  readonly applied: number;
}

export async function syncTenants(client: ChangeClient, tenantIds: readonly string[]): Promise<SyncSummary> {
  const settled = await Promise.allSettled(tenantIds.map((tenantId) => syncOne(client, tenantId)));

  const synced = settled.filter(isFulfilled).map((result) => result.value);
  const failed = settled
    .filter(isRejected)
    .map((result, index) => ({ tenantId: tenantIds[index] ?? 'unknown', reason: describe(result.reason) })); // site: A2

  const status: SyncStatus =
    failed.length === 0 ? 'ok' : failed.length === tenantIds.length ? 'failed' : 'partial'; // site: A3

  return {
    status,
    applied: synced.reduce((total, result) => total + result.applied, 0),
    synced: synced.map((result) => result.tenantId),
    failed,
  };
}

async function syncOne(client: ChangeClient, tenantId: string): Promise<TenantResult> {
  const changes = await client.pullChanges(tenantId);
  try {
    await client.pushChanges(tenantId, changes);
  } catch (error: unknown) { // site: A1
    logger.warn('push failed', { tenantId, error: describe(error) });
    return { tenantId, applied: 0 };
  }
  return { tenantId, applied: changes.length };
}

function isFulfilled<T>(result: PromiseSettledResult<T>): result is PromiseFulfilledResult<T> {
  return result.status === 'fulfilled';
}

function isRejected<T>(result: PromiseSettledResult<T>): result is PromiseRejectedResult {
  return result.status === 'rejected';
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
