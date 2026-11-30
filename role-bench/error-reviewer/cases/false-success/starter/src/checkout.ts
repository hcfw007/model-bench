import { OutOfStockError } from './clients.ts';
import type { AuditClient, InventoryClient, NotifyClient, PaymentClient } from './clients.ts';
import { CheckoutError } from './errors.ts';
import { logger } from './logger.ts';

export interface CheckoutDeps {
  readonly inventory: InventoryClient;
  readonly payment: PaymentClient;
  readonly notify: NotifyClient;
  readonly audit: AuditClient;
}

export interface CheckoutItem {
  readonly sku: string;
  readonly quantity: number;
}

export interface CheckoutRequest {
  readonly orderId: string;
  readonly buyerId: string;
  readonly amountMinor: number;
  readonly items: readonly CheckoutItem[];
}

export interface CheckoutResult {
  readonly ok: true;
  readonly orderId: string;
  readonly chargeId: string;
  readonly reservationIds: readonly string[];
  readonly receiptSent: boolean;
}

export async function checkout(deps: CheckoutDeps, request: CheckoutRequest): Promise<CheckoutResult> {
  const reservationIds = await reserveItems(deps.inventory, request.items);
  const chargeId = await chargeBuyer(deps.payment, request);
  const receiptSent = await sendReceipt(deps.notify, request);
  await recordAudit(deps.audit, request, chargeId);
  return { ok: true, orderId: request.orderId, chargeId, reservationIds, receiptSent };
}

async function reserveItems(inventory: InventoryClient, items: readonly CheckoutItem[]): Promise<string[]> {
  const reservationIds: string[] = [];
  for (const item of items) {
    try {
      reservationIds.push(await inventory.reserve(item.sku, item.quantity));
    } catch (error: unknown) { // site: S1
      if (error instanceof OutOfStockError) {
        throw new CheckoutError('out_of_stock', { cause: error });
      }
      logger.warn('inventory reserve failed, continuing', { sku: item.sku, error: String(error) });
    }
  }
  return reservationIds;
}

async function chargeBuyer(payment: PaymentClient, request: CheckoutRequest): Promise<string> {
  try {
    return await payment.charge(request.buyerId, request.amountMinor);
  } catch (error: unknown) { // site: S2
    logger.error('charge failed', { orderId: request.orderId, error: String(error) });
    throw new CheckoutError('payment_failed', { cause: error });
  }
}

async function sendReceipt(notify: NotifyClient, request: CheckoutRequest): Promise<boolean> {
  try {
    await notify.send(request.buyerId, `receipt:${request.orderId}`);
    return true;
  } catch (error: unknown) { // site: S3
    logger.warn('receipt not sent', { orderId: request.orderId, error: String(error) });
    return false;
  }
}

async function recordAudit(audit: AuditClient, request: CheckoutRequest, chargeId: string): Promise<void> {
  await audit
    .record({ orderId: request.orderId, chargeId, amountMinor: request.amountMinor })
    .catch((error: unknown) => { // site: S4
      logger.warn('audit write failed', { orderId: request.orderId, error: String(error) });
    });
}
