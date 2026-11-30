export type Currency = 'CNY' | 'USD';

export interface Order {
  readonly id: string;
  readonly amountMinor: number;
  readonly currency: Currency;
}

/**
 * Wire shape of the `order.paid` message on the queue.
 * Every producer version writes a subset of these keys; consumers receive the JSON object as-is.
 */
export interface PaidEvent {
  readonly type: 'order.paid';
  readonly orderId: string;
  readonly schema?: number;
  readonly amountCents?: number;
  readonly amount?: { readonly minor: number; readonly currency: Currency };
}

export interface ChargeGateway {
  charge(orderId: string, amountMinor: number, currency: Currency): Promise<void>;
}

export class MalformedEventError extends Error {
  override readonly name = 'MalformedEventError';
}

export class UnsupportedCurrencyError extends Error {
  override readonly name = 'UnsupportedCurrencyError';
}
