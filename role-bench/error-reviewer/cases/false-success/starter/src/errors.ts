export type CheckoutErrorCode = 'out_of_stock' | 'payment_failed';

export class CheckoutError extends Error {
  override readonly name = 'CheckoutError';
  readonly code: CheckoutErrorCode;

  constructor(code: CheckoutErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}
