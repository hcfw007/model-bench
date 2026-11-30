export class OutOfStockError extends Error {
  override readonly name = 'OutOfStockError';
}

export interface InventoryClient {
  /** Resolves with a reservation id. Rejects with OutOfStockError, timeouts or transport errors. */
  reserve(sku: string, quantity: number): Promise<string>;
}

export interface PaymentClient {
  /** Resolves with a charge id. */
  charge(buyerId: string, amountMinor: number): Promise<string>;
}

export interface NotifyClient {
  send(buyerId: string, message: string): Promise<void>;
}

export interface AuditEntry {
  readonly orderId: string;
  readonly chargeId: string;
  readonly amountMinor: number;
}

export interface AuditClient {
  record(entry: AuditEntry): Promise<void>;
}
