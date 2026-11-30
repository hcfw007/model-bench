export interface TokenRecord {
  readonly digest: string;
  readonly userId: string;
  readonly expiresAt: number;
}

export interface TokenStore {
  find(digest: string): Promise<TokenRecord | null>;
  /** Atomic compare-and-delete; true for exactly one caller. */
  consume(digest: string): Promise<boolean>;
}

export interface Clock {
  now(): number;
}
