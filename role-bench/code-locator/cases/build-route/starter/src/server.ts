import type { Handler } from './http/types.ts';
import { handleRefund } from '@handlers/refund';
import { handlePayout } from '@handlers/payout';
import { handleChargeback } from '@handlers/chargeback';
import { handleRefundStatus } from './handlers/shared/refund-status.ts';

interface Route {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handler: Handler;
}

export const routes: readonly Route[] = [
  { method: 'POST', path: '/refunds', handler: handleRefund },
  { method: 'GET', path: '/refunds/:id', handler: handleRefundStatus },
  { method: 'POST', path: '/payouts', handler: handlePayout },
  { method: 'POST', path: '/chargebacks', handler: handleChargeback },
];
